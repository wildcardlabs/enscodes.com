import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  encodeAbiParameters,
  encodeFunctionData,
  fallback,
  getAddress,
  http,
  isAddress,
  isHex,
  keccak256,
  parseGwei,
  parseUnits,
  zeroAddress,
  type Address,
  type Hex,
  type LocalAccount,
} from 'viem'
import { getPricing, priceOf, type Pricing } from 'ens-budget'
import { devAccount, kmsAccount, kmsSignerFromEnv } from './signer.js'

/**
 * The relayer: it pays the network fee so someone with a claim code can renew names without a
 * wallet. It can't touch the code's money. The vault sends that only to ENS or back to the buyer,
 * and the code's own signature fixes the names, the durations and the most that can be spent.
 *
 * The relayer key signs exactly one kind of transaction, built here and nowhere else: `redeem` on
 * the one configured vault. Nothing a caller sends chooses the target, the function, the value or
 * the gas price. A redemption is dry-run first, so one that would fail costs no gas.
 */

export type RelayConfig = {
  chainId: number
  /** Tried in order: the site's own RPC first, then public ones, so one that is down or rate-limiting can't stop a renewal. */
  rpcUrls: string[]
  vault: Address
  /** Null: relaying is switched off and the site asks for a wallet instead. */
  account: LocalAccount | null
  /** Above this fee per gas (wei) the relayer steps aside, so a gas spike can't drain it. */
  maxFeePerGas: bigint
  /**
   * The most a sponsored redemption may be expected to cost, in millionths of a dollar: its gas at the
   * fee it would pay now, priced in USD. Null: only `maxFeePerGas` applies (testnets, the local fork).
   */
  maxFeeUsd: bigint | null
  /** A Chainlink ETH/USD feed, read for `maxFeeUsd`. */
  ethUsdFeed: Address | null
  /** Pages allowed to call this. Empty: any (the local fork). */
  origins: string[]
  /** The signature schemes whose codes the relayer pays for, by verifier address. */
  schemes: Address[]
}

/** The schemes relayed at launch: ECDSA alone, which the vault checks itself and names by the zero address. */
export const RELAYED_SCHEMES: Address[] = [zeroAddress]

const DEFAULT_RPCS: Record<number, string[]> = {
  1: ['https://ethereum-rpc.publicnode.com', 'https://eth.merkle.io'],
  // publicnode's Sepolia node answers null for older receipts, so it goes last.
  11155111: ['https://sepolia.gateway.tenderly.co', 'https://1rpc.io/sepolia', 'https://ethereum-sepolia-rpc.publicnode.com'],
  31337: ['http://127.0.0.1:8545'],
}
/** The default ceiling on the network fee, in gwei, for each chain. On mainnet it only backs up the dollar cap. */
const DEFAULT_MAX_FEE_GWEI: Record<number, string> = { 1: '3', 11155111: '200', 31337: '1000' }
/** The default dollar cap on what one sponsored redemption costs, for each chain that has one. */
const DEFAULT_MAX_FEE_USD: Record<number, string> = { 1: '0.05' }
/** Chainlink's ETH/USD feed on each chain the relayer prices fees on. */
const ETH_USD_FEEDS: Record<number, Address> = { 1: '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419' }

/** Settings for a deployment, from its environment. Throws on a half-configured signer. */
export function configFromEnv(env: Record<string, string | undefined>): RelayConfig {
  const chainId = Number(env.VITE_CHAIN_ID ?? 31337)
  const vault = env.VITE_VAULT
  const signer = chainId === 31337 ? null : kmsSignerFromEnv(env)
  const account = !vault || !isAddress(vault) ? null : chainId === 31337 ? devAccount() : signer ? kmsAccount(signer) : null
  const usd = env.RELAYER_MAX_FEE_USD || DEFAULT_MAX_FEE_USD[chainId]
  const feed = env.RELAYER_ETH_USD_FEED || ETH_USD_FEEDS[chainId]
  if (usd && !/^\d+(\.\d{1,6})?$/.test(usd)) throw new Error('RELAYER_MAX_FEE_USD is a dollar amount, such as 0.05.')
  if (usd && (!feed || !isAddress(feed))) throw new Error('RELAYER_MAX_FEE_USD needs RELAYER_ETH_USD_FEED, a Chainlink ETH/USD feed, on this chain.')
  return {
    chainId,
    // RPCs named for the relayer come first, then the site's own, then public ones.
    rpcUrls: [...new Set([...list(env.RELAYER_RPC_URL), ...list(env.VITE_RPC_URL), ...(DEFAULT_RPCS[chainId] ?? [])])],
    vault: (vault && isAddress(vault) ? getAddress(vault) : '0x0000000000000000000000000000000000000000') as Address,
    account,
    maxFeePerGas: parseGwei(env.RELAYER_MAX_FEE_GWEI || DEFAULT_MAX_FEE_GWEI[chainId] || '3'),
    maxFeeUsd: usd ? parseUnits(usd, 6) : null,
    ethUsdFeed: usd && feed ? getAddress(feed) : null,
    origins: list(env.RELAYER_ORIGINS),
    schemes: RELAYED_SCHEMES,
  }
}

/** A comma-separated setting as a list. */
const list = (value: string | undefined) => (value ?? '').split(',').map((s) => s.trim()).filter(Boolean)

// ------------------------------------------------------------------------------------ the call

export const redeemAbi = [
  {
    type: 'function',
    name: 'redeem',
    stateMutability: 'nonpayable',
    inputs: [
      {
        name: 'r',
        type: 'tuple',
        components: [
          { name: 'buyer', type: 'address' },
          { name: 'root', type: 'bytes32' },
          { name: 'index', type: 'uint256' },
          {
            name: 'renewals',
            type: 'tuple[]',
            components: [
              { name: 'renewer', type: 'address' },
              { name: 'label', type: 'string' },
              { name: 'duration', type: 'uint64' },
            ],
          },
          { name: 'maxAmount', type: 'uint256' },
          { name: 'relayer', type: 'address' },
          { name: 'deadline', type: 'uint256' },
        ],
      },
      { name: 'verifier', type: 'address' },
      { name: 'key', type: 'bytes' },
      { name: 'signature', type: 'bytes' },
      { name: 'proof', type: 'bytes32[]' },
    ],
    outputs: [],
  },
  ...['BadCodeSignature', 'BadRenewals', 'CodeUsed', 'FrozenVerifier', 'InsufficientBalance', 'NotRenewer', 'Overspent', 'SignatureExpired', 'UnknownCode', 'WrongRelayer'].map(
    (name) => ({ type: 'error', name, inputs: [] }) as const,
  ),
] as const

type RedeemArgs = readonly [
  { buyer: Address; root: Hex; index: bigint; renewals: { renewer: Address; label: string; duration: bigint }[]; maxAmount: bigint; relayer: Address; deadline: bigint },
  /** The code's scheme. */
  Address,
  /** The code's key, as its scheme reads it. */
  Hex,
  /** The key's signature. */
  Hex,
  Hex[],
]

/** Limits on what a request may contain. The vault enforces its own; these keep junk off the RPC. */
const MAX_BODY = 20_000
/** The site renews at most 5 names at once. The vault allows 10, but a relayed call never needs more. */
const MAX_NAMES = 5
const MAX_PROOF = 16
const MAX_LABEL = 255
/** How far ahead a confirmation may be dated. The site signs for 30 minutes. */
const MAX_DEADLINE_AHEAD = 60 * 60
/**
 * How far ahead a confirmation must still be dated. A request that runs out moments after its dry run
 * would fail onchain at the relayer's cost. The site signs 30 minutes ahead from the device clock, so
 * this leaves room for a clock that runs slow.
 */
const MIN_DEADLINE_AHEAD = 10 * 60
/** No redemption needs more gas than this; a request that estimates higher is refused. */
const GAS_CEILING = 3_000_000n
/** The balance below which the relayer reports itself unavailable: one large redemption's worth. */
const FLOOR_GAS = 1_200_000n
/**
 * Roughly what a redemption uses, for saying ahead of time how many names the relayer will cover. On
 * mainnet one name has used up to about 250,000 gas and each further name about 73,000 more. A request
 * is still checked against its own estimate when it is sent.
 */
const GAS_ONE_NAME = 260_000n
const GAS_EACH_MORE = 80_000n
/** An ETH price older than this is not used: Chainlink's feed updates at least hourly. */
const MAX_PRICE_AGE = 2n * 60n * 60n

// ------------------------------------------------------------------------------------ the fee

/** ETH's price in USD from a Chainlink feed: `answer` with `decimals` decimals, as of `updatedAt` (seconds). */
export type EthPrice = { answer: bigint; decimals: number; updatedAt: bigint }

/** What `gas` costs at `perGas` wei, in millionths of a dollar. */
export function costMicroUsd(gas: bigint, perGas: bigint, price: EthPrice): bigint {
  return (gas * perGas * price.answer) / 10n ** BigInt(18 + price.decimals - 6)
}

/**
 * How many names one sponsored redemption may renew right now, from 0 to the site's limit. `perGas`
 * is what a transaction pays per gas (the base fee and the tip) and `maxFeePerGas` the most it may
 * pay, which the gwei ceiling bounds. With a dollar cap, a missing price means none.
 */
export function namesCovered(cfg: Pick<RelayConfig, 'maxFeePerGas' | 'maxFeeUsd'>, fee: { perGas: bigint; maxFeePerGas: bigint }, price: EthPrice | null): number {
  if (fee.maxFeePerGas > cfg.maxFeePerGas) return 0
  if (cfg.maxFeeUsd === null) return MAX_NAMES
  if (!price) return 0
  for (let n = MAX_NAMES; n > 0; n--) {
    if (costMicroUsd(GAS_ONE_NAME + BigInt(n - 1) * GAS_EACH_MORE, fee.perGas, price) <= cfg.maxFeeUsd) return n
  }
  return 0
}

/** Whether a price can be used at `now` (seconds): a positive answer, no older than `MAX_PRICE_AGE`. */
export function usablePrice(price: EthPrice | null, now: bigint): EthPrice | null {
  return price && price.answer > 0n && price.updatedAt + MAX_PRICE_AGE >= now ? price : null
}

const feedAbi = [
  {
    type: 'function',
    name: 'latestRoundData',
    stateMutability: 'view',
    inputs: [],
    outputs: [
      { name: 'roundId', type: 'uint80' },
      { name: 'answer', type: 'int256' },
      { name: 'startedAt', type: 'uint256' },
      { name: 'updatedAt', type: 'uint256' },
      { name: 'answeredInRound', type: 'uint80' },
    ],
  },
  { type: 'function', name: 'decimals', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'uint8' }] },
] as const

/** The feed's last answer, kept for a minute; null when it can't be read or is too old at `now`. */
let lastPrice: { at: number; price: EthPrice | null } | null = null
async function ethPrice(client: ReturnType<typeof clientFor>, feed: Address, now: bigint): Promise<EthPrice | null> {
  if (!lastPrice || Date.now() - lastPrice.at > 60_000) {
    try {
      const [[, answer, , updatedAt], decimals] = await Promise.all([
        client.readContract({ address: feed, abi: feedAbi, functionName: 'latestRoundData' }),
        client.readContract({ address: feed, abi: feedAbi, functionName: 'decimals' }),
      ])
      lastPrice = { at: Date.now(), price: { answer, decimals, updatedAt } }
    } catch (err) {
      console.error('relayer could not read the ETH price', err instanceof Error ? err.message : err)
      lastPrice = { at: Date.now(), price: null }
    }
  }
  return usablePrice(lastPrice.price, now)
}

/** The fee a transaction would pay now, and ETH's price when the relayer has a dollar cap. */
async function feeNow(client: ReturnType<typeof clientFor>, cfg: RelayConfig) {
  const [fees, block] = await Promise.all([client.estimateFeesPerGas(), client.getBlock({ blockTag: 'latest' })])
  const perGas = (block.baseFeePerGas ?? 0n) + fees.maxPriorityFeePerGas
  const price = cfg.maxFeeUsd !== null && cfg.ethUsdFeed ? await ethPrice(client, cfg.ethUsdFeed, block.timestamp) : null
  return { ...fees, perGas, price }
}

class Refused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly detail?: string,
  ) {
    super(message)
  }
}

const uint = (v: unknown, bits: number): bigint => {
  if (typeof v !== 'string' || !/^(0|[1-9]\d{0,77})$/.test(v)) throw new Refused(400, 'bad_request', 'The request is not valid.')
  const n = BigInt(v)
  if (n >= 1n << BigInt(bits)) throw new Refused(400, 'bad_request', 'The request is not valid.')
  return n
}
const address = (v: unknown): Address => {
  if (typeof v !== 'string' || !isAddress(v, { strict: false })) throw new Refused(400, 'bad_request', 'The request is not valid.')
  return getAddress(v)
}
const bytes = (v: unknown, length: number): Hex => {
  if (typeof v !== 'string' || !isHex(v, { strict: true }) || v.length !== 2 + length * 2) throw new Refused(400, 'bad_request', 'The request is not valid.')
  return v
}

/**
 * Read a request body into the vault's arguments, refusing anything out of shape. `schemes` are the
 * verifiers the relayer pays for; a code under any other is refused before anything is read onchain.
 */
export function parseRedeem(body: unknown, relayer: Address, now: number, schemes: Address[] = RELAYED_SCHEMES): RedeemArgs {
  const bad = () => new Refused(400, 'bad_request', 'The request is not valid.')
  if (!body || typeof body !== 'object') throw bad()
  const { redeem, verifier, key, signature, proof } = body as Record<string, unknown>
  if (!redeem || typeof redeem !== 'object' || !Array.isArray(proof) || proof.length > MAX_PROOF) throw bad()
  const r = redeem as Record<string, unknown>
  if (!Array.isArray(r.renewals) || r.renewals.length === 0 || r.renewals.length > MAX_NAMES) throw bad()
  const renewals = r.renewals.map((x) => {
    if (!x || typeof x !== 'object') throw bad()
    const { renewer, label, duration } = x as Record<string, unknown>
    if (typeof label !== 'string' || label.length === 0 || label.length > MAX_LABEL) throw bad()
    return { renewer: address(renewer), label, duration: uint(duration, 64) }
  })
  const message = {
    buyer: address(r.buyer),
    root: bytes(r.root, 32),
    index: uint(r.index, 8),
    renewals,
    maxAmount: uint(r.maxAmount, 96),
    relayer: address(r.relayer),
    deadline: uint(r.deadline, 64),
  }
  // Signed for this relayer and nobody else, so a copy of the request is useless to anyone.
  if (message.relayer !== relayer) throw new Refused(400, 'wrong_relayer', 'This confirmation was made for a different relayer. Reload the page and try again.')
  if (message.deadline < BigInt(now + MIN_DEADLINE_AHEAD)) throw new Refused(400, 'expired', 'This confirmation timed out. Try again.')
  if (message.deadline > BigInt(now + MAX_DEADLINE_AHEAD)) throw bad()
  const scheme = address(verifier)
  if (!schemes.includes(scheme)) throw new Refused(400, 'unsupported_scheme', 'This kind of code can’t be renewed without a wallet.')
  // Every relayed scheme so far is ECDSA: the key is an address and the signature is 65 bytes.
  return [message, scheme, bytes(key, 20), bytes(signature, 65), proof.map((p) => bytes(p, 32))]
}

// ---------------------------------------------------------------------------- the whole code

const vaultReadAbi = [
  {
    type: 'function',
    name: 'batches',
    stateMutability: 'view',
    inputs: [{ name: 'id', type: 'bytes32' }],
    outputs: [
      { name: 'amount', type: 'uint48' },
      { name: 'count', type: 'uint8' },
      { name: 'used', type: 'uint200' },
    ],
  },
  { type: 'function', name: 'usdc', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'address' }] },
] as const

/**
 * What a redemption leaves unspent, if it leaves more than the site would.
 *
 * The site gives each name a share of the code's value and renews it for the longest time that share
 * buys (ens-budget's `quoteRenewal`). Each share then has less left over than one more second of that
 * name would cost, so the whole code has less left over than one more second of every name. A request
 * that leaves more was not made by the site. Returns null when the request spends what it should,
 * otherwise the amount it would leave.
 *
 * Without this, a code holder could renew for one second and take the rest back while the relayer paid
 * for the transaction.
 */
export function unspent(value: bigint, names: { pricing: Pricing; label: string; duration: bigint }[]): bigint | null {
  let spent = 0n
  let slack = 0n
  for (const { pricing, label, duration } of names) {
    const price = priceOf(pricing, { label, duration })
    spent += price
    slack += priceOf(pricing, { label, duration: duration + 1n }) - price
  }
  if (spent > value) return null // The vault refuses this itself.
  return value - spent >= slack ? value - spent : null
}

/** Refuse a redemption that doesn't spend the code's value the way the site does. */
async function checkSpend(client: ReturnType<typeof clientFor>, vault: Address, message: RedeemArgs[0]): Promise<void> {
  const id = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [message.buyer, message.root]))
  const [[value, count], token] = await Promise.all([
    client.readContract({ address: vault, abi: vaultReadAbi, functionName: 'batches', args: [id] }),
    client.readContract({ address: vault, abi: vaultReadAbi, functionName: 'usdc' }),
  ])
  if (count === 0) throw new Refused(422, 'would_fail', 'This renewal would fail. Check the code and the names, then try again.', 'UnknownCode')
  const renewers = [...new Set(message.renewals.map((r) => r.renewer))]
  const pricing = new Map<Address, Pricing>()
  await Promise.all(renewers.map(async (renewer) => pricing.set(renewer, await getPricing(client, { token, renewer }))))
  let left: bigint | null
  try {
    left = unspent(BigInt(value), message.renewals.map((r) => ({ pricing: pricing.get(r.renewer)!, label: r.label, duration: r.duration })))
  } catch {
    throw new Refused(422, 'would_fail', 'This renewal would fail. Check the code and the names, then try again.')
  }
  if (left !== null) throw new Refused(422, 'not_whole', 'This renewal doesn’t spend the whole code. Reload the page and try again.')
}

// ------------------------------------------------------------------------------- per instance

/* Guards kept in memory by each instance: a repeated request gets the same transaction back, each
   caller has a rate limit, and sends are queued so no two take the same nonce. */

/** Redemptions sent in the last few minutes, by code: a repeat gets the same transaction back. */
const recent = new Map<string, { hash: Hex; at: number }>()
const RECENT_MS = 3 * 60_000
/** Requests per caller address per minute. */
const calls = new Map<string, { count: number; from: number }>()
const CALLS_PER_MINUTE = 12
/** One send at a time, so two requests never take the same nonce. */
let queue: Promise<unknown> = Promise.resolve()

function limited(caller: string, now: number): boolean {
  if (calls.size > 5_000) calls.clear()
  const c = calls.get(caller)
  if (!c || now - c.from > 60_000) {
    calls.set(caller, { count: 1, from: now })
    return false
  }
  return ++c.count > CALLS_PER_MINUTE
}

let availability: { at: number; funded: boolean; names: number; perGas: bigint; price: EthPrice | null } | null = null

/**
 * Can this deployment actually sign? Asked once per instance (and again a minute after a failure)
 * by signing a fixed message, which is prefixed text and so can never be a transaction. Without
 * this, a wrong role or key would only show up as a failed renewal.
 */
let signerCheck: { at: number; ok: Promise<boolean> } | null = null
function signerWorks(account: LocalAccount): Promise<boolean> {
  const now = Date.now()
  if (signerCheck && (now - signerCheck.at < 60_000 || signerCheck.ok === SIGNER_OK)) return signerCheck.ok
  const ok = account.signMessage({ message: 'enscodes.com relayer self-check' }).then(
    () => {
      signerCheck = { at: now, ok: SIGNER_OK }
      return true
    },
    (err) => {
      console.error('relayer signer check failed', err instanceof Error ? err.message : err)
      return false
    },
  )
  signerCheck = { at: now, ok }
  return ok
}
const SIGNER_OK = Promise.resolve(true)

// ------------------------------------------------------------------------------------ handler

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })

export const clientFor = (cfg: RelayConfig) =>
  createPublicClient({ transport: fallback(cfg.rpcUrls.map((url) => http(url, { timeout: 8_000, retryCount: 0 })), { rank: false, retryCount: 1 }) })

/** GET: is relaying on, and which address must a confirmation name? POST: relay one redemption. */
export async function handle(request: Request, cfg: RelayConfig): Promise<Response> {
  try {
    if (request.method === 'GET') return json(200, await info(cfg))
    if (request.method !== 'POST') return json(405, { error: 'method_not_allowed' })
    return json(200, await relay(request, cfg))
  } catch (err) {
    if (err instanceof Refused) return json(err.status, { error: err.code, message: err.message, ...(err.detail ? { name: err.detail } : {}) })
    console.error('relay failed', err instanceof Error ? err.message : err)
    return json(502, { error: 'unavailable', message: 'The relayer couldn’t send this right now.' })
  }
}

/**
 * `enabled` and `sponsorsUpTo` are all the site needs: the relayer can sign, has gas, and covers the
 * fee for a redemption of up to that many names. The other fields say which of those is missing, and
 * what a redemption costs now, for whoever operates it.
 */
export async function info(cfg: RelayConfig) {
  if (!cfg.account) return { enabled: false as const, chainId: cfg.chainId }
  const now = Date.now()
  if (!availability || now - availability.at > 30_000) {
    try {
      const client = clientFor(cfg)
      const [balance, fee] = await Promise.all([client.getBalance({ address: cfg.account.address }), feeNow(client, cfg)])
      availability = { at: now, funded: balance >= FLOOR_GAS * fee.maxFeePerGas, names: namesCovered(cfg, fee, fee.price), perGas: fee.perGas, price: fee.price }
    } catch {
      availability = { at: now, funded: false, names: 0, perGas: 0n, price: null }
    }
  }
  const signer = await signerWorks(cfg.account)
  const { funded, names, perGas, price } = availability
  const affordable = names > 0
  return {
    enabled: signer && funded && affordable,
    chainId: cfg.chainId,
    vault: cfg.vault,
    relayer: cfg.account.address,
    schemes: cfg.schemes,
    sponsorsUpTo: signer && funded ? names : 0,
    signer,
    funded,
    affordable,
    /** Wei per gas a transaction pays now. */
    perGas: perGas.toString(),
    /** ETH in USD, and when the feed last updated (seconds); null without a dollar cap or a usable price. */
    ethUsd: price ? Number(price.answer) / 10 ** price.decimals : null,
    ethUsdAt: price ? Number(price.updatedAt) : null,
    /** What one name is expected to cost now, in dollars; null without a price. */
    oneNameUsd: price ? Number(costMicroUsd(GAS_ONE_NAME, perGas, price)) / 1e6 : null,
    /** The dollar cap on a sponsored redemption; null when only the gwei ceiling applies. */
    maxFeeUsd: cfg.maxFeeUsd === null ? null : Number(cfg.maxFeeUsd) / 1e6,
  }
}

async function relay(request: Request, cfg: RelayConfig): Promise<{ hash: Hex }> {
  const account = cfg.account
  if (!account) throw new Refused(503, 'off', 'Renewing without a wallet isn’t available right now.')
  const origin = request.headers.get('origin')
  if (cfg.origins.length > 0 && (!origin || !cfg.origins.includes(origin))) throw new Refused(403, 'forbidden', 'This page can’t use the relayer.')
  const caller = (request.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown'
  if (limited(caller, Date.now())) throw new Refused(429, 'slow_down', 'Too many tries. Wait a minute and try again.')

  const text = await request.text()
  if (text.length > MAX_BODY) throw new Refused(413, 'bad_request', 'The request is not valid.')
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    throw new Refused(400, 'bad_request', 'The request is not valid.')
  }
  const args = parseRedeem(body, account.address, Math.floor(Date.now() / 1000), cfg.schemes)
  const key = `${args[0].buyer}:${args[0].root}:${args[0].index}`.toLowerCase()
  const now = Date.now()
  for (const [k, v] of recent) if (now - v.at > RECENT_MS) recent.delete(k)
  const sent = recent.get(key)
  if (sent) return { hash: sent.hash }
  await checkSpend(clientFor(cfg), cfg.vault, args[0])

  const send = async (): Promise<{ hash: Hex }> => {
    const again = recent.get(key)
    if (again) return { hash: again.hash }
    const client = clientFor(cfg)
    const call = { account: account.address, address: cfg.vault, abi: redeemAbi, functionName: 'redeem', args } as const

    // Dry run. Whatever would fail onchain fails here, before the relayer pays for anything.
    let estimate: bigint
    try {
      estimate = await client.estimateContractGas(call)
    } catch (err) {
      const revert = err instanceof BaseError ? err.walk((e) => e instanceof ContractFunctionRevertedError) : null
      const name = revert instanceof ContractFunctionRevertedError ? revert.data?.errorName : undefined
      throw new Refused(422, 'would_fail', 'This renewal would fail. Check the code and the names, then try again.', name)
    }
    const gas = (estimate * 12n) / 10n
    if (gas > GAS_CEILING) throw new Refused(422, 'too_large', 'This renewal is too large to send without a wallet.')

    const [fees, balance] = await Promise.all([feeNow(client, cfg), client.getBalance({ address: account.address })])
    if (fees.maxFeePerGas > cfg.maxFeePerGas) throw new Refused(503, 'busy', 'The network is too busy to renew without a wallet right now.')
    if (cfg.maxFeeUsd !== null) {
      // The cap is on what the renewal is expected to cost: the gas it should use at the fee it would
      // pay now. The padding and the fee's headroom above stop it getting stuck, and seldom get spent.
      if (!fees.price) throw new Refused(503, 'off', 'Renewing without a wallet isn’t available right now.')
      if (costMicroUsd(estimate, fees.perGas, fees.price) > cfg.maxFeeUsd) {
        const n = args[0].renewals.length
        throw new Refused(503, 'too_costly', n > 1 ? `Renewing ${n} names at once costs more in network fees than we cover right now.` : 'The network is too busy to renew without a wallet right now.')
      }
    }
    if (balance < gas * fees.maxFeePerGas) throw new Refused(503, 'off', 'Renewing without a wallet isn’t available right now.')

    const data = encodeFunctionData({ abi: redeemAbi, functionName: 'redeem', args })
    let lastError: unknown
    for (let attempt = 0; attempt < 3; attempt++) {
      const nonce = await client.getTransactionCount({ address: account.address, blockTag: 'pending' })
      const raw = await account.signTransaction({
        type: 'eip1559',
        chainId: cfg.chainId,
        to: cfg.vault,
        data,
        value: 0n,
        nonce,
        gas,
        maxFeePerGas: fees.maxFeePerGas,
        maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
      })
      try {
        const hash = await client.sendRawTransaction({ serializedTransaction: raw })
        recent.set(key, { hash, at: Date.now() })
        availability = null
        return { hash }
      } catch (err) {
        lastError = err
        const why = err instanceof Error ? err.message : ''
        // One RPC took the transaction and a second was then offered the same one: it is sent.
        if (/already known|already imported|known transaction/i.test(why)) {
          const hash = keccak256(raw)
          recent.set(key, { hash, at: Date.now() })
          availability = null
          return { hash }
        }
        // Another instance took this nonce a moment ago: read it again and re-sign.
        if (!/nonce|replacement/i.test(why)) break
      }
    }
    throw lastError
  }

  const result = queue.then(send, send)
  queue = result.catch(() => {})
  return result
}
