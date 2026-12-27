import { type Address, type BaseError, ContractFunctionRevertedError, domainSeparator, encodeAbiParameters, encodeFunctionData, erc20Abi, getAddress, type Hex, isAddress, isAddressEqual, keccak256, numberToHex, parseEventLogs, parseSignature, serializeSignature, size, type TransactionReceipt, type WalletClient, zeroAddress } from 'viem'
import type { PrivateKeyAccount } from 'viem/accounts'
import { vaultAbi } from './abi'
import { format, keyForSecret, parse } from './code'
import { indexedAll, indexedBlock, indexedTxsAt } from '../../../api/_lib/subgraphShared'
import { chain, HISTORY_RANGE, historyClient, LOG_RANGE, MAX_NAMES, publicClient, SUBGRAPH_URL, USDC, VAULT, VAULT_DEPLOY_BLOCK, VAULT_DOMAIN } from './config'
import { ECDSA_SCHEME, ecdsaKeyHash, ecdsaRoot, merkleProof, merkleRoot } from './merkle'
import { ensureChainFor } from './wallet'

/**
 * The vault keeps one record per purchase: the value of each code, how many there are, and one used
 * bit per code. A purchase is found by its buyer and the Merkle root of its codes' keys.
 */
export type BatchState = { amount: bigint; count: number; used: bigint }

/** The key a purchase is stored under: keccak256(abi.encode(buyer, root)), as in the contract. */
export const batchId = (buyer: Address, root: Hex): Hex => keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [buyer, root]))

export async function readBatch(id: Hex): Promise<BatchState | null> {
  const [amount, count, used] = await publicClient.readContract({ address: VAULT, abi: vaultAbi, functionName: 'batches', args: [id] })
  return count === 0 ? null : { amount: BigInt(amount), count, used }
}

const read = <F extends 'maxCodeAmount' | 'PROTOCOL_FEE' | 'MAX_BATCH' | 'MAX_NAMES'>(functionName: F) =>
  publicClient.readContract({ address: VAULT, abi: vaultAbi, functionName })

export const maxCodeAmount = () => read('maxCodeAmount')
/** The fixed protocol fee per code, paid on top of its value (0.05 USDC). */
export const protocolFee = () => read('PROTOCOL_FEE')
export const maxBatch = () => read('MAX_BATCH')

export const usdcBalance = (owner: Address) =>
  publicClient.readContract({ address: USDC, abi: erc20Abi, functionName: 'balanceOf', args: [owner] })

/** Wait for a transaction to land. `label` says what is landing, for the button while it waits. */
async function confirmed(hash: Hex, onStep?: (text: string) => void, label = 'Confirming…'): Promise<TransactionReceipt> {
  onStep?.(label)
  const receipt = await publicClient.waitForTransactionReceipt({ hash })
  if (receipt.status !== 'success') throw new Error('The transaction failed.')
  // What is read next must include this block: the provider's nodes don't all move in step, and
  // the block number seen while waiting can be one behind the block the receipt is in.
  if (receipt.blockNumber > floor) floor = receipt.blockNumber
  head = null
  return receipt
}

/**
 * Fund one purchase of codes of the same amount. `codes` are the addresses of the codes' keys, in
 * order. The buyer pays each code's value plus the protocol fee.
 *
 * The way to pay is chosen so that every wallet prompt says what it does:
 * - An existing allowance covers it: the purchase alone.
 * - A smart account (a contract at the buyer's address, like a Safe): approve and buy as one batch,
 *   if its wallet can. Wallets made for these accounts show each call of a batch.
 * - A plain account (nothing at the address, or an EIP-7702 upgrade of one): a USDC permit, then the
 *   purchase. Wallets that batch for a plain account do it by upgrading it (EIP-7702) and mostly show
 *   the batch as one call to the person's own account, so plain accounts are never asked to batch.
 * - Anything else, and a permit that would not work: approve, then buy.
 *
 * Each wallet request is its own step: `ready` is awaited before each one, with what that step does,
 * so the page can wait for the person to start it (see `WalletStep`).
 *
 * Returns the block the purchase landed in: it becomes part of each code (see `code.ts`).
 */
export async function createCodes(
  wallet: WalletClient,
  buyer: Address,
  codes: Address[],
  amount: bigint,
  onStep: (text: string) => void,
  ready: (step: WalletStep) => Promise<void> = async () => {},
): Promise<{ hash: Hex; block: bigint }> {
  await ensureChainFor(wallet)
  // Everything the steps need is read now, together. A wallet request then goes out right after the
  // tap that starts it: a phone browser opens the wallet app without asking only shortly after a tap.
  // The vault knows each code by the hash of its key: for these codes, of the key's address.
  const keyHashes = codes.map(ecdsaKeyHash)
  const [fee, allowance, code, canBatch, domain, nonce, bytesPermit] = await Promise.all([
    protocolFee(),
    publicClient.readContract({ address: USDC, abi: erc20Abi, functionName: 'allowance', args: [buyer, VAULT] }),
    publicClient.getCode({ address: buyer }),
    batches(wallet, buyer),
    usdcPermitDomain(),
    publicClient.readContract({ address: USDC, abi: permitAbi, functionName: 'nonces', args: [buyer] }).catch(() => null),
    takesBytesPermit(),
  ])
  const total = (amount + fee) * BigInt(codes.length)
  // Button labels stay short: one line on a phone. The note under the button says the rest.
  const confirmText = 'Confirm in your wallet…'
  const approveText = 'Approve USDC in your wallet…'
  const buying = 'Confirming purchase…'
  const base = { account: buyer, address: VAULT, abi: vaultAbi } as const
  const done = (receipt: TransactionReceipt) => ({ hash: receipt.transactionHash, block: receipt.blockNumber })

  const purchase: WalletStep = { kind: 'purchase', after: null }
  const create = async (step: WalletStep) => {
    await ready(step)
    onStep(confirmText)
    return done(await confirmed(await wallet.writeContract({ ...base, chain: wallet.chain, functionName: 'create', args: [ECDSA_SCHEME, keyHashes, amount] }), onStep, buying))
  }

  if (allowance >= total) return create(purchase)

  /** Approve USDC and buy in one confirmation. Null if the wallet turned this batch down as unsupported. */
  const batch = async () => {
    await ready(purchase)
    onStep(confirmText)
    const calls = [
      { to: USDC, abi: erc20Abi, functionName: 'approve', args: [VAULT, total] },
      { to: VAULT, abi: vaultAbi, functionName: 'create', args: [ECDSA_SCHEME, keyHashes, amount] },
    ] as const
    const from = await publicClient.getBlockNumber({ cacheTime: 0 })
    const sent = await wallet.sendCalls({ account: buyer, chain: wallet.chain, calls, forceAtomic: true }).catch((err: unknown) => {
      // The wallet said it could batch but refused this one: buy the usual way instead.
      if (unsupported(err)) return null
      throw err
    })
    return sent ? done(await confirmed(await batchHash(wallet, sent, buyer, codes, from), onStep, buying)) : null
  }

  // An EIP-7702 delegation is code too, but the account is still a plain one with an upgrade.
  const smartAccount = !!code && code !== '0x' && !code.toLowerCase().startsWith(DELEGATION)
  if (smartAccount && canBatch) {
    const bought = await batch()
    if (bought) return bought
  }

  // An account with code makes USDC check the permit with ERC-1271. Smart accounts mostly can't
  // answer for a plain signature, so they approve with a transaction. An EIP-7702 upgrade is still
  // signed for by the account's own key, and the common ones accept that key's signature (Calibur,
  // as Rainbow and Uniswap Wallet use, does); the check below catches one that doesn't. A token
  // that can't take the permit the way the vault passes it is never asked for one.
  const permitDomain = smartAccount || nonce === null || !bytesPermit ? null : domain
  if (permitDomain && nonce !== null) {
    await ready({ kind: 'permit', after: null })
    onStep(approveText)
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600)
    const sig = await wallet.signTypedData({
      account: buyer,
      domain: permitDomain,
      types: {
        Permit: [
          { name: 'owner', type: 'address' },
          { name: 'spender', type: 'address' },
          { name: 'value', type: 'uint256' },
          { name: 'nonce', type: 'uint256' },
          { name: 'deadline', type: 'uint256' },
        ],
      },
      primaryType: 'Permit',
      message: { owner: buyer, spender: VAULT, value: total, nonce, deadline },
    })
    if (size(sig) === 65) {
      // Sent as r, s, then v as 27 or 28: USDC accepts no other v, and some wallets sign with 0 or 1.
      const permit = serializeSignature(parseSignature(sig))
      const call = { ...base, functionName: 'createWithPermit', args: [ECDSA_SCHEME, keyHashes, amount, deadline, permit] } as const
      // Check the permit would work before asking for a transaction. The check runs while the next
      // step waits for the person, so it adds no wait of its own; it is nearly always done by the tap.
      const works = publicClient.simulateContract(call).then(
        () => true,
        () => false,
      )
      await ready({ kind: 'purchase', after: 'permit' })
      if (await works) {
        onStep(confirmText)
        return done(await confirmed(await wallet.writeContract({ ...call, chain: wallet.chain }), onStep, buying))
      }
    } else if (canBatch) {
      // Any other signature is a smart account's, one not deployed yet (ERC-6492), which USDC can't
      // check. Its wallet can batch, so that is one confirmation instead of two.
      const bought = await batch()
      if (bought) return bought
    }
  }

  await ready({ kind: 'approve', after: permitDomain ? 'permit' : null })
  onStep(approveText)
  await confirmed(
    await wallet.writeContract({ account: buyer, chain: wallet.chain, address: USDC, abi: erc20Abi, functionName: 'approve', args: [VAULT, total] }),
    onStep,
    'Approving USDC…',
  )
  return create({ kind: 'purchase', after: 'approve' })
}

/** The code an EIP-7702 delegation leaves at an account: this prefix, then the delegate's address. */
const DELEGATION = '0xef0100'

/**
 * Whether the wallet can send several calls as one all-or-nothing batch (EIP-5792). A wallet that
 * could only after upgrading the account (`ready`, as MetaMask says for a plain account) is left
 * alone: the upgrade would be a prompt of its own, about something other than this purchase.
 */
async function batches(wallet: WalletClient, buyer: Address): Promise<boolean> {
  try {
    const ask = wallet.request({ method: 'wallet_getCapabilities', params: [buyer, [numberToHex(chain.id)]] }) as Promise<Record<string, Caps>>
    const all = await Promise.race([ask, new Promise<never>((_, no) => setTimeout(() => no(new Error('timeout')), 3000))])
    // Capabilities are listed per chain, and under 0x0 for every chain.
    const caps: Caps = {}
    for (const [id, c] of Object.entries(all ?? {})) if (Number(id) === 0 || Number(id) === chain.id) Object.assign(caps, c)
    return caps.atomic?.status === 'supported' || caps.atomicBatch?.supported === true
  } catch {
    return false
  }
}
type Caps = { atomic?: { status?: string }; atomicBatch?: { supported?: boolean } }

/** The wallet doesn't do this kind of request (as opposed to the person saying no). */
function unsupported(err: unknown): boolean {
  // 4200 and -32601: no such method. EIP-5792: 5700 a required capability is missing, 5710 the
  // chain isn't supported, 5720 duplicate id, 5740 too many calls, 5750 the account upgrade was
  // declined, 5760 this account can't run calls as one batch.
  const codes = new Set([4200, -32601, 5700, 5710, 5720, 5740, 5750, 5760])
  return !!(err as BaseError).walk?.((e) => codes.has((e as { code?: number }).code ?? 0))
}

/**
 * The transaction a batch ended up in. Some wallets name it right away; otherwise the wallet is
 * asked for the batch's status while the chain is watched for the purchase itself, whichever answers
 * first. A wallet on a phone can be asleep in the background by then, and answer late or not at all.
 */
async function batchHash(wallet: WalletClient, sent: { id: string; capabilities?: unknown }, buyer: Address, codes: Address[], from: bigint): Promise<Hex> {
  const named = (sent.capabilities as { caip345?: { transactionHashes?: Hex[] } } | undefined)?.caip345?.transactionHashes
  if (named?.length) return named[named.length - 1]
  let over = false
  const never = new Promise<never>(() => {})
  const fromWallet = (async (): Promise<Hex> => {
    while (!over) {
      // A wallet that can't say leaves it to the chain.
      const s = await wallet.getCallsStatus({ id: sent.id }).catch(() => null)
      if (!s) return never
      // 400: the batch never went onchain, most often because the person said no in the wallet.
      if (s.status === 'failure')
        throw new Error(s.statusCode === 400 ? 'The purchase was cancelled in your wallet. Nothing was paid.' : 'The purchase failed onchain. No USDC was spent.')
      const hash = s.status === 'success' ? s.receipts?.[s.receipts.length - 1]?.transactionHash : undefined
      if (hash) return hash
      await new Promise((r) => setTimeout(r, 2000))
    }
    return never
  })()
  const fromChain = (async (): Promise<Hex> => {
    const id = batchId(buyer, ecdsaRoot(codes))
    const until = Date.now() + 10 * 60_000
    while (!over && Date.now() < until) {
      if (await readBatch(id).catch(() => null)) {
        const [log] = await publicClient.getContractEvents({ address: VAULT, abi: vaultAbi, eventName: 'Created', args: { id, buyer }, fromBlock: from })
        if (log?.transactionHash) return log.transactionHash
      }
      await new Promise((r) => setTimeout(r, 3000))
    }
    if (over) return never
    throw new Error('The purchase hasn’t shown up yet. Check My codes before trying again.')
  })()
  try {
    return await Promise.race([fromWallet, fromChain])
  } finally {
    over = true
  }
}

/**
 * One wallet request in a purchase: approving USDC with a signature (`permit`) or a transaction
 * (`approve`), or the purchase itself. `after` is the step that just finished, if any.
 */
export type WalletStep = { kind: 'permit' | 'approve' | 'purchase'; after: 'permit' | 'approve' | null }

const permitAbi = [
  { type: 'function', name: 'nonces', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'DOMAIN_SEPARATOR', stateMutability: 'view', inputs: [], outputs: [{ type: 'bytes32' }] },
  { type: 'function', name: 'version', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
] as const

const bytesPermitAbi = [
  {
    type: 'function',
    name: 'permit',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'owner', type: 'address' },
      { name: 'spender', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'deadline', type: 'uint256' },
      { name: 'signature', type: 'bytes' },
    ],
    outputs: [],
  },
] as const

/**
 * Whether the token takes a permit's signature as bytes (ERC-7597), the form the vault passes on.
 * Mainnet USDC does. Asked once per visit with a permit that has already expired: a token that has
 * the function refuses it with a reason, and one that doesn't refuses with nothing at all. Only
 * that second answer counts as a no; a later dry run still catches a permit that would not work.
 */
let bytesPermitAsked: Promise<boolean> | null = null
function takesBytesPermit(): Promise<boolean> {
  bytesPermitAsked ??= publicClient
    .call({ to: USDC, data: encodeFunctionData({ abi: bytesPermitAbi, functionName: 'permit', args: [VAULT, VAULT, 0n, 0n, '0x'] }) })
    .then(
      () => true,
      (err: unknown) => {
        const found = (err as BaseError).walk?.((e) => 'data' in (e as object)) as { data?: unknown } | undefined
        const data = typeof found?.data === 'string' ? found.data : (found?.data as { data?: unknown } | undefined)?.data
        return data !== '0x'
      },
    )
  return bytesPermitAsked
}

/**
 * The token's EIP-712 permit domain, or null if we can't reproduce its DOMAIN_SEPARATOR.
 *
 * Mainnet USDC reports its version ("2"). Sepolia's test USDC has no `version()`, so the usual
 * values are tried instead. Either way a domain is only used if it hashes to the token's own
 * separator, so a wrong guess can't produce a bad signature.
 */
async function usdcPermitDomain() {
  try {
    const [name, separator, reported] = await Promise.all([
      publicClient.readContract({ address: USDC, abi: erc20Abi, functionName: 'name' }),
      publicClient.readContract({ address: USDC, abi: permitAbi, functionName: 'DOMAIN_SEPARATOR' }),
      publicClient.readContract({ address: USDC, abi: permitAbi, functionName: 'version' }).catch(() => null),
    ])
    for (const version of reported ? [reported] : ['1', '2']) {
      const domain = { name, version, chainId: VAULT_DOMAIN.chainId, verifyingContract: USDC }
      if (domainSeparator({ domain }) === separator) return domain
    }
    return null
  } catch {
    return null
  }
}

// ------------------------------------------------------------------ a code, from the code itself

/**
 * Everything needed to spend one code: its key, the purchase it belongs to, its position there and
 * the proof of that position.
 */
export type Claim = {
  code: string
  key: PrivateKeyAccount
  /** The scheme the code was bought with. The site only makes and reads ECDSA codes. */
  verifier: Address
  id: Hex
  buyer: Address
  root: Hex
  index: number
  proof: Hex[]
  /** The code's value. */
  amount: bigint
  /** Redeemed or cancelled. */
  used: boolean
  /** The block the code was bought in. */
  block: bigint
}

/**
 * Find a code onchain. The code names the block it was bought in, so one request for that block's
 * vault events gives the purchase and every code in it, which is what the proof is built from.
 * Returns null if no purchase contains this code.
 */
export async function findCode(input: string): Promise<Claim | null> {
  const parsed = parse(input)
  if (!parsed.ok) return null
  const key = keyForSecret(parsed.secret)
  const mine = ecdsaKeyHash(key.address)
  const at = VAULT_DEPLOY_BLOCK + BigInt(parsed.offset)
  // A code can't have been bought in a block that doesn't exist yet, and providers refuse to
  // search past the chain's head, so every range below stops there.
  const latest = await latestBlock()
  if (at > latest) return null

  let events = await publicClient.getContractEvents({ address: VAULT, abi: vaultAbi, fromBlock: at, toBlock: at })
  let hits = events.filter((e) => e.eventName === 'Issued' && e.args.keyHash?.toLowerCase() === mine)
  if (hits.length === 0) {
    // A chain reorganisation can move a purchase by a few blocks: look just around it.
    const from = at > VAULT_DEPLOY_BLOCK + 8n ? at - 8n : VAULT_DEPLOY_BLOCK
    const to = at + 64n < latest ? at + 64n : latest
    const nearby = await publicClient.getContractEvents({ address: VAULT, abi: vaultAbi, eventName: 'Issued', args: { keyHash: mine }, fromBlock: from, toBlock: to })
    if (nearby.length === 0) return null
    const block = nearby[0].blockNumber!
    events = await publicClient.getContractEvents({ address: VAULT, abi: vaultAbi, fromBlock: block, toBlock: block })
    hits = events.filter((e) => e.eventName === 'Issued' && e.args.keyHash?.toLowerCase() === mine)
  }

  // A key can be listed in more than one purchase. Take the one worth spending: unused first,
  // then the most valuable.
  const claims: Claim[] = []
  for (const hit of hits) {
    if (hit.eventName !== 'Issued') continue
    const id = hit.args.id!
    const created = events.find((e) => e.eventName === 'Created' && e.args.id === id)
    if (!created || created.eventName !== 'Created') continue
    // A code keeps the scheme it was bought with. This key signs with ECDSA, so the same key hash
    // in a purchase under another scheme is a different code, one this page can't spend.
    const verifier = created.args.verifier!
    if (!isAddressEqual(verifier, ECDSA_SCHEME)) continue
    const keyHashes = events
      .flatMap((e) => (e.eventName === 'Issued' && e.args.id === id ? [{ index: Number(e.args.index!), keyHash: e.args.keyHash! }] : []))
      .sort((a, b) => a.index - b.index)
      .map((c) => c.keyHash)
    const root = created.args.root!
    // The events must reproduce the root the vault stored; otherwise no proof can be built from them.
    if (keyHashes.length !== Number(created.args.count!) || merkleRoot(verifier, keyHashes) !== root) continue
    const state = await readBatch(id)
    if (!state) continue
    const index = Number(hit.args.index!)
    claims.push({
      code: format(input),
      key,
      verifier,
      id,
      buyer: created.args.buyer!,
      root,
      index,
      proof: merkleProof(verifier, keyHashes, index),
      amount: state.amount,
      used: (state.used >> BigInt(index)) % 2n === 1n,
      block: hit.blockNumber!,
    })
  }
  claims.sort((a, b) => (a.used !== b.used ? (a.used ? 1 : -1) : a.amount === b.amount ? 0 : a.amount > b.amount ? -1 : 1))
  return claims[0] ?? null
}

/** One name in a redemption: which ENS contract renews it, and for how long. */
export type RenewalItem = { renewer: Address; label: string; duration: bigint }

/**
 * The code key's signature over a redemption: the whole list of names, the most that may be spent,
 * and the one address allowed to submit it. Valid for 30 minutes.
 */
async function signRedeem(claim: Pick<Claim, 'buyer' | 'root' | 'index' | 'key'>, renewals: RenewalItem[], maxAmount: bigint, submitter: Address) {
  const message = {
    buyer: claim.buyer,
    root: claim.root,
    index: BigInt(claim.index),
    renewals,
    maxAmount,
    relayer: submitter,
    deadline: BigInt(Math.floor(Date.now() / 1000) + 30 * 60),
  }
  const sig = await claim.key.signTypedData({
    domain: VAULT_DOMAIN,
    types: {
      Redeem: [
        { name: 'buyer', type: 'address' },
        { name: 'root', type: 'bytes32' },
        { name: 'index', type: 'uint256' },
        { name: 'renewals', type: 'Renewal[]' },
        { name: 'maxAmount', type: 'uint256' },
        { name: 'relayer', type: 'address' },
        { name: 'deadline', type: 'uint256' },
      ],
      Renewal: [
        { name: 'renewer', type: 'address' },
        { name: 'label', type: 'string' },
        { name: 'duration', type: 'uint64' },
      ],
    },
    primaryType: 'Redeem',
    message,
  })
  return { message, sig }
}

/**
 * What the vault's `redeem` takes: the signed message, the code's scheme, its key as that scheme
 * reads it (for ECDSA, the 20 bytes of the key's address), the signature and the proof.
 */
const redeemArgs = <M>(claim: Pick<Claim, 'verifier' | 'key' | 'proof'>, message: M, sig: Hex) => [message, claim.verifier, claim.key.address, sig, claim.proof] as const

/**
 * Whether the vault accepts this code's key for its place in a purchase, checked without spending
 * anything. A redemption is dry-run that names a renewer the vault does not have. The vault checks
 * the code's proof and signature before it looks at renewers, so it turns the redemption down for
 * the renewer when the code is good, and for the signature when it is not.
 *
 * Returns null when the answer could not be read (the network, say), which is not a no.
 */
export async function acceptsCode(claim: Pick<Claim, 'buyer' | 'root' | 'index' | 'verifier' | 'key' | 'proof'>): Promise<boolean | null> {
  const renewals: RenewalItem[] = [{ renewer: zeroAddress, label: 'check', duration: 1n }]
  try {
    const { message, sig } = await signRedeem(claim, renewals, 1n, zeroAddress)
    await publicClient.simulateContract({ address: VAULT, abi: vaultAbi, functionName: 'redeem', args: redeemArgs(claim, message, sig) })
    return null
  } catch (err) {
    const revert = (err as BaseError).walk?.((e) => e instanceof ContractFunctionRevertedError)
    const name = revert instanceof ContractFunctionRevertedError ? revert.data?.errorName : undefined
    return name === 'NotRenewer' ? true : name === 'BadCodeSignature' ? false : null
  }
}

/**
 * Spend a code, once, on the given names. The code key signs the whole list, bound to the
 * recipient's own wallet, and that wallet sends it. The transaction is dry-run first, so a name
 * that stopped being renewable or a code that was just cancelled fails here, before any gas is paid.
 *
 * `renewals` on the same renewer must be next to each other (the vault makes one call per run), and
 * `maxAmount` is the exact total ENS will charge: nothing more can leave the code.
 */
export async function redeem(
  wallet: WalletClient,
  submitter: Address,
  claim: Claim,
  renewals: RenewalItem[],
  maxAmount: bigint,
  onStep: (text: string) => void,
): Promise<Hex> {
  await ensureChainFor(wallet)
  const { message, sig } = await signRedeem(claim, renewals, maxAmount, submitter)
  const call = { account: submitter, address: VAULT, abi: vaultAbi, functionName: 'redeem', args: redeemArgs(claim, message, sig) } as const
  onStep('Checking the renewal…')
  await publicClient.simulateContract(call)
  onStep('Confirm the renewal in your wallet…')
  return (await confirmed(await wallet.writeContract({ ...call, chain: wallet.chain }), onStep)).transactionHash
}

/** The relayer said no. `stepAside` means it can't help right now and a wallet should be offered. */
export class RelayError extends Error {
  constructor(
    message: string,
    readonly stepAside: boolean,
  ) {
    super(message)
  }
}

/**
 * The site's relayer and what it pays: `perGas` is the fee per gas now (wei) and `ethUsd` ETH's price.
 * A redemption whose gas at that fee comes to more than `maxFeeUsd` dollars needs a wallet. Without
 * a dollar cap (`maxFeeUsd` null, testnets) the relayer pays whenever it is on.
 */
export type Relayer = { address: Address; perGas: bigint; ethUsd: number | null; maxFeeUsd: number | null }

/** The share of the relayer's cap the site offers up to, so a small rise in the fee before sending still fits. */
const OFFER_SHARE = 0.9

/**
 * The site's relayer, which pays the network fee so a code can be used without a wallet. Null when
 * relaying is off, out of gas, or the network is too busy.
 */
export async function relayerInfo(): Promise<Relayer | null> {
  try {
    const res = await fetch('/api/redeem', { headers: { accept: 'application/json' } })
    if (!res.ok) return null
    const info = (await res.json()) as { enabled?: boolean; chainId?: number; vault?: string; relayer?: string; schemes?: string[]; perGas?: string; ethUsd?: number | null; maxFeeUsd?: number | null }
    if (!info.enabled || info.chainId !== VAULT_DOMAIN.chainId || !info.relayer || !isAddress(info.relayer)) return null
    if (!info.vault || info.vault.toLowerCase() !== VAULT.toLowerCase()) return null
    // The relayer says which kinds of code it pays for. The site's codes are ECDSA codes.
    if (!info.schemes?.some((s) => isAddress(s) && isAddressEqual(s, ECDSA_SCHEME))) return null
    const maxFeeUsd = typeof info.maxFeeUsd === 'number' ? info.maxFeeUsd : null
    const ethUsd = typeof info.ethUsd === 'number' && info.ethUsd > 0 ? info.ethUsd : null
    const perGas = typeof info.perGas === 'string' && /^\d+$/.test(info.perGas) ? BigInt(info.perGas) : null
    // With a dollar cap, the site needs the fee and the price to tell whether a renewal fits.
    if (maxFeeUsd !== null && (ethUsd === null || perGas === null)) return null
    return { address: getAddress(info.relayer), perGas: perGas ?? 0n, ethUsd, maxFeeUsd }
  } catch {
    return null
  }
}

/**
 * What this renewal would cost the relayer, in dollars, and whether it offers to pay. The code key
 * signs the renewal for the relayer here in the browser, with no prompt, and the network estimates
 * its gas exactly as the relayer will. It offers when that gas at the relayer's fee and ETH price
 * comes to at most 90% of its cap: the relayer checks the same against the whole cap when it sends,
 * so a small rise in the meantime still fits. Null when the renewal can't be estimated (it would fail).
 */
export async function relayedCost(relayer: Relayer, claim: Claim, renewals: RenewalItem[], maxAmount: bigint): Promise<{ usd: number; offered: boolean } | null> {
  try {
    const { message, sig } = await signRedeem(claim, renewals, maxAmount, relayer.address)
    const gas = await publicClient.estimateContractGas({ account: relayer.address, address: VAULT, abi: vaultAbi, functionName: 'redeem', args: redeemArgs(claim, message, sig) })
    if (relayer.maxFeeUsd === null || relayer.ethUsd === null) return { usd: 0, offered: true }
    const usd = (Number(gas * relayer.perGas) / 1e18) * relayer.ethUsd
    return { usd, offered: usd <= relayer.maxFeeUsd * OFFER_SHARE }
  } catch {
    return null
  }
}

/**
 * Spend a code without a wallet: the code key signs the redemption for the relayer, and the relayer
 * sends it and pays the fee. The relayer can only submit what was signed; the code's money still
 * goes only to ENS, with anything left over back to the buyer.
 */
export async function redeemRelayed(relayer: Address, claim: Claim, renewals: RenewalItem[], maxAmount: bigint, onStep: (text: string) => void): Promise<Hex> {
  const { message, sig } = await signRedeem(claim, renewals, maxAmount, relayer)
  onStep('Checking the renewal…')
  await publicClient.simulateContract({ account: relayer, address: VAULT, abi: vaultAbi, functionName: 'redeem', args: redeemArgs(claim, message, sig) })
  onStep('Sending the renewal…')
  const res = await fetch('/api/redeem', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      redeem: {
        ...message,
        index: message.index.toString(),
        maxAmount: message.maxAmount.toString(),
        deadline: message.deadline.toString(),
        renewals: message.renewals.map((r) => ({ ...r, duration: r.duration.toString() })),
      },
      verifier: claim.verifier,
      key: claim.key.address,
      signature: sig,
      proof: claim.proof,
    }),
  }).catch(() => null)
  const out = res ? ((await res.json().catch(() => null)) as { hash?: Hex; error?: string; message?: string } | null) : null
  if (!res?.ok || !out?.hash) {
    const stepAside = !res || res.status >= 500 || res.status === 404 || out?.error === 'too_large'
    throw new RelayError(out?.message ?? 'Renewing without a wallet isn’t available right now.', stepAside)
  }
  return (await confirmed(out.hash, onStep)).transactionHash
}

/** Codes to cancel in one purchase: its root and one bit per code. */
export type CancelItem = { root: Hex; mask: bigint }

/** Cancel unused codes across purchases, `MAX_BATCH` purchases per transaction. Codes used meanwhile are skipped onchain. */
/**
 * Returns what was actually cancelled, by purchase id, one bit per code: taken from the
 * transactions' own events, so it is right even if a code was redeemed while this was pending.
 */
export async function cancelCodes(wallet: WalletClient, buyer: Address, items: CancelItem[], onStep?: (text: string) => void): Promise<Map<Hex, bigint>> {
  await ensureChainFor(wallet)
  const size = Number(await maxBatch())
  const parts = Math.ceil(items.length / size)
  const done = new Map<Hex, bigint>()
  for (let i = 0; i < items.length; i += size) {
    onStep?.(parts > 1 ? `Confirm cancel ${i / size + 1} of ${parts} in your wallet…` : 'Confirm in your wallet…')
    const receipt = await confirmed(
      await wallet.writeContract({ account: buyer, chain: wallet.chain, address: VAULT, abi: vaultAbi, functionName: 'cancel', args: [items.slice(i, i + size)] }),
      onStep,
    )
    const mine = receipt.logs.filter((l) => l.address.toLowerCase() === VAULT.toLowerCase())
    for (const l of parseEventLogs({ abi: vaultAbi, eventName: 'Cancelled', logs: mine })) {
      const id = l.args.id.toLowerCase() as Hex
      done.set(id, (done.get(id) ?? 0n) | l.args.mask)
    }
  }
  return done
}

// ------------------------------------------------------------------------------------- history

/** The chain's latest block, shared by the history reads that start together. */
let head: { at: number; block: Promise<bigint> } | null = null
/** The newest block one of our own transactions confirmed in: history is never read short of it. */
let floor = 0n
function latestBlock(): Promise<bigint> {
  if (!head || Date.now() - head.at > 5_000) head = { at: Date.now(), block: freshHead(publicClient, floor) }
  return head.block
}
/** A provider's latest block, waiting a few seconds for it to catch up with `atLeast` if it is behind. */
async function freshHead(client: typeof publicClient, atLeast: bigint): Promise<bigint> {
  for (let tries = 0; ; tries++) {
    const latest = await client.getBlockNumber({ cacheTime: 0 })
    if (latest >= atLeast || tries >= 12) return latest
    await new Promise((r) => setTimeout(r, 500))
  }
}

/** The newest block the subgraph has reached, or that it can't answer: shared by the history reads made within a few seconds. */
let reached: { at: number; block: Promise<bigint> } | null = null
function subgraphBlock(url: string): Promise<bigint> {
  if (!reached || Date.now() - reached.at > 5_000) {
    // Counted from the answer, so reads that follow a slow failure don't each wait for another.
    const asked = { at: Infinity, block: indexedBlock(url) }
    const answered = () => void (asked.at = Date.now())
    asked.block.then(answered, answered)
    reached = asked
  }
  return reached.block
}

/** Reads one window of history from the chain, through the given client. */
type ReadChain<T> = (client: typeof publicClient, fromBlock: bigint, toBlock: bigint) => Promise<T[]>

/**
 * Read history from `fromBlock` to now from the chain, oldest first. More than one LOG_RANGE of it
 * comes from the backup RPCs, which allow wider requests; if they can't answer, from the usual ones.
 */
async function paged<T>(fromBlock: bigint, read: ReadChain<T>): Promise<T[]> {
  const latest = await latestBlock()
  if (historyClient && latest - fromBlock >= LOG_RANGE) {
    try {
      if ((await freshHead(historyClient, latest)) < latest) throw new Error('The backup RPC is behind the chain')
      return await windowed(historyClient, HISTORY_RANGE, fromBlock, latest, read)
    } catch (err) {
      console.warn('Reading history in smaller requests:', err)
    }
  }
  return windowed(publicClient, LOG_RANGE, fromBlock, latest, read)
}

/**
 * Read a range in windows of at most `range` blocks, a few at a time, and return everything oldest
 * first. One request over the whole range would be refused once it is wider than the provider's cap.
 */
async function windowed<T>(client: typeof publicClient, range: bigint, fromBlock: bigint, latest: bigint, read: ReadChain<T>): Promise<T[]> {
  const windows: [bigint, bigint][] = []
  for (let from = fromBlock; from <= latest; from += range) windows.push([from, from + range - 1n < latest ? from + range - 1n : latest])
  const pages: T[][] = new Array(windows.length)
  let next = 0
  const worker = async () => {
    while (next < windows.length) {
      const i = next++
      pages[i] = await read(client, ...windows[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, windows.length) }, worker))
  return pages.flat()
}

/**
 * History from `fromBlock` to now: from the subgraph up to the block it has reached, then from the
 * chain for anything newer. If the subgraph is not set or can't answer, all of it from the chain.
 * `indexed` gets the subgraph's block and must return only entities at or after `fromBlock`.
 */
async function history<T>(
  fromBlock: bigint,
  indexed: (url: string, at: bigint) => Promise<T[]>,
  onChain: ReadChain<T>,
): Promise<T[]> {
  if (SUBGRAPH_URL) {
    try {
      latestBlock().catch(() => {}) // Asked now so `paged` needn't wait for it; a failure shows up there.
      const at = await subgraphBlock(SUBGRAPH_URL)
      const [ours, old, recent] = await Promise.all([
        subgraphFits(SUBGRAPH_URL, at),
        indexed(SUBGRAPH_URL, at),
        paged(at + 1n > fromBlock ? at + 1n : fromBlock, onChain),
      ])
      if (!ours) throw new Error('The subgraph indexes a different vault')
      return [...old, ...recent]
    } catch (err) {
      console.warn('Reading history from the chain instead of the subgraph:', err)
    }
  }
  return paged(fromBlock, onChain)
}

/**
 * Whether the subgraph indexes this vault: its owner and renewer events at the deploy block are
 * the chain's. Checked once per page load.
 */
let fits: Promise<boolean> | null = null
function subgraphFits(url: string, at: bigint): Promise<boolean> {
  fits ??= (async () => {
    if (at < VAULT_DEPLOY_BLOCK) return true // Not there yet: nothing it holds is used.
    const [indexed, logs] = await Promise.all([
      indexedTxsAt(url, VAULT_DEPLOY_BLOCK, at),
      publicClient.getLogs({ address: VAULT, fromBlock: VAULT_DEPLOY_BLOCK, toBlock: VAULT_DEPLOY_BLOCK }),
    ])
    const onChain = new Set(logs.map((l) => l.transactionHash.toLowerCase()))
    return indexed.size > 0 && [...indexed].every((tx) => onChain.has(tx))
  })()
  const ok = fits
  ok.catch(() => fits === ok && (fits = null))
  return ok
}

/** Oldest first, by block then position in the block. */
const chainOrder = (a: { block: bigint; logIndex: number }, b: { block: bigint; logIndex: number }) =>
  a.block === b.block ? a.logIndex - b.logIndex : a.block < b.block ? -1 : 1

/** One purchase, from its Created event. `at` is its block's time in seconds, or null where only the chain has it. */
export type Purchase = { id: Hex; root: Hex; amount: bigint; count: number; tx: Hex; block: bigint; at: bigint | null }

/** The purchases this wallet made, oldest first. Its codes are numbered in this order. */
export async function purchasesBy(buyer: Address, fromBlock: bigint): Promise<Purchase[]> {
  type Row = { id: string; batch: Hex; root: Hex; amount: string; count: string; tx: Hex; block: string; logIndex: string; timestamp: string }
  const found = await history<Purchase & { logIndex: number }>(
    fromBlock,
    async (url, at) =>
      (await indexedAll<Row>(url, 'Purchase', 'purchases', 'batch root amount count tx block logIndex timestamp', { buyer: buyer.toLowerCase(), block_gte: fromBlock.toString() }, at)).map(
        (r) => ({ id: r.batch, root: r.root, amount: BigInt(r.amount), count: Number(r.count), tx: r.tx, block: BigInt(r.block), logIndex: Number(r.logIndex), at: BigInt(r.timestamp) }),
      ),
    async (client, from, to) =>
      (await client.getContractEvents({ address: VAULT, abi: vaultAbi, eventName: 'Created', args: { buyer }, fromBlock: from, toBlock: to })).map((l) => ({
        id: l.args.id!,
        root: l.args.root!,
        amount: l.args.amount!,
        count: Number(l.args.count!),
        tx: l.transactionHash!,
        block: l.blockNumber!,
        logIndex: l.logIndex!,
        at: null,
      })),
  )
  return found.sort(chainOrder).map(({ logIndex: _, ...p }) => p)
}

/**
 * The key hash of each code in a purchase, in code order, from the `Issued` events of the transaction
 * that made it. One request per purchase, kept for the rest of the visit.
 */
const issued = new Map<string, Promise<Hex[]>>()
export function keyHashesOf(purchase: { id: Hex; tx: Hex }): Promise<Hex[]> {
  const id = purchase.id.toLowerCase()
  let found = issued.get(id)
  if (!found) {
    found = publicClient.getTransactionReceipt({ hash: purchase.tx }).then((receipt) => {
      const fromVault = receipt.logs.filter((l) => isAddressEqual(l.address, VAULT))
      return parseEventLogs({ abi: vaultAbi, eventName: 'Issued', logs: fromVault })
        .filter((e) => e.args.id.toLowerCase() === id)
        .sort((a, b) => (a.args.index < b.args.index ? -1 : 1))
        .map((e) => e.args.keyHash.toLowerCase() as Hex)
    })
    // A failed read is tried again next time rather than kept.
    found.catch(() => issued.delete(id))
    issued.set(id, found)
  }
  return found
}

/** The used bits of each purchase (redeemed or cancelled), by purchase id. Sent as one request. */
export async function usedBits(ids: Hex[]): Promise<Map<Hex, bigint>> {
  const states = await Promise.all(ids.map((id) => readBatch(id)))
  return new Map(ids.map((id, i) => [id, states[i]?.used ?? 0n]))
}

/** The codes this wallet cancelled: one bit per code, by purchase id. */
export async function cancelledBits(buyer: Address, fromBlock: bigint): Promise<Map<Hex, bigint>> {
  const found = await history(
    fromBlock,
    async (url, at) =>
      (await indexedAll<{ id: string; batch: Hex; mask: string }>(url, 'Cancellation', 'cancellations', 'batch mask', { buyer: buyer.toLowerCase(), block_gte: fromBlock.toString() }, at)).map(
        (r) => ({ id: r.batch, mask: BigInt(r.mask) }),
      ),
    async (client, from, to) =>
      (await client.getContractEvents({ address: VAULT, abi: vaultAbi, eventName: 'Cancelled', args: { buyer }, fromBlock: from, toBlock: to })).map((l) => ({
        id: l.args.id!,
        mask: l.args.mask!,
      })),
  )
  const out = new Map<Hex, bigint>()
  for (const c of found) out.set(c.id, (out.get(c.id) ?? 0n) | c.mask)
  return out
}

/** Block times in seconds for a set of blocks, one request per distinct block. */
export async function blockTimes(blocks: bigint[]): Promise<Map<bigint, bigint>> {
  const unique = [...new Set(blocks)]
  return new Map(await Promise.all(unique.map(async (b) => [b, (await publicClient.getBlock({ blockNumber: b })).timestamp] as const)))
}

/** One code's redemption: the names it renewed, what ENS was paid and what went back to the buyer. */
export type Redemption = {
  /** The purchase and the code's position in it. */
  id: Hex
  index: number
  /** The hash of the code's key, which is how the vault names the code. */
  keyHash: Hex
  renewals: { label: string; duration: bigint }[]
  spent: bigint
  refunded: bigint
  tx: Hex
  block: bigint
  logIndex: number
  /** Block time in seconds. */
  at: bigint
}

/** The redemptions of codes in these purchases, newest first, from the vault's Redeemed events. */
export async function redemptionsOf(ids: Hex[], fromBlock: bigint): Promise<Redemption[]> {
  const CHUNK = 100 // keep the topic filter a reasonable size for public RPCs
  const chunks: Hex[][] = []
  for (let i = 0; i < ids.length; i += CHUNK) chunks.push(ids.slice(i, i + CHUNK))
  type Row = { id: string; batch: Hex; index: string; keyHash: Hex; labels: string[]; durations: string[]; spent: string; refunded: string; tx: Hex; block: string; logIndex: string; timestamp: string }
  const found = (
    await Promise.all(
      chunks.map((chunk) =>
        history<Redemption>(
          fromBlock,
          async (url, at) =>
            (
              await indexedAll<Row>(
                url,
                'Redemption',
                'redemptions',
                'batch index keyHash labels durations spent refunded tx block logIndex timestamp',
                { batch_in: chunk.map((id) => id.toLowerCase()), block_gte: fromBlock.toString() },
                at,
              )
            ).map((r) => ({
              id: r.batch,
              index: Number(r.index),
              keyHash: r.keyHash,
              renewals: r.labels.map((label, i) => ({ label, duration: BigInt(r.durations[i]) })),
              spent: BigInt(r.spent),
              refunded: BigInt(r.refunded),
              tx: r.tx,
              block: BigInt(r.block),
              logIndex: Number(r.logIndex),
              at: BigInt(r.timestamp),
            })),
          async (client, from, to) =>
            (await client.getContractEvents({ address: VAULT, abi: vaultAbi, eventName: 'Redeemed', args: { id: chunk }, fromBlock: from, toBlock: to })).map((l) => ({
              id: l.args.id!,
              index: Number(l.args.index!),
              keyHash: l.args.keyHash!,
              renewals: l.args.renewals!.map((r) => ({ label: r.label, duration: r.duration })),
              spent: l.args.spent!,
              refunded: l.args.refunded!,
              tx: l.transactionHash!,
              block: l.blockNumber!,
              logIndex: l.logIndex!,
              at: 0n,
            })),
        ),
      ),
    )
  ).flat()
  // The subgraph gives each redemption's time; ones read from the chain need their block's.
  const times = await blockTimes(found.filter((r) => r.at === 0n).map((r) => r.block))
  return found
    .map((r) => (r.at === 0n ? { ...r, at: times.get(r.block) ?? 0n } : r))
    .sort((a, b) => chainOrder(b, a))
}

/** What happened to a code that has been used: the redemption, or that its buyer cancelled it. */
export async function outcomeOf(claim: Claim): Promise<{ kind: 'redeemed'; redemption: Redemption } | { kind: 'cancelled' } | null> {
  const redeemed = (await redemptionsOf([claim.id], claim.block).catch(() => [])).find((r) => r.index === claim.index)
  if (redeemed) return { kind: 'redeemed', redemption: redeemed }
  const masks = await history(
    claim.block,
    async (url, at) =>
      (await indexedAll<{ id: string; mask: string }>(url, 'Cancellation', 'cancellations', 'mask', { batch: claim.id.toLowerCase(), block_gte: claim.block.toString() }, at)).map((r) =>
        BigInt(r.mask),
      ),
    async (client, from, to) =>
      (await client.getContractEvents({ address: VAULT, abi: vaultAbi, eventName: 'Cancelled', args: { id: claim.id }, fromBlock: from, toBlock: to })).map((l) => l.args.mask!),
  ).catch(() => [])
  return masks.some((mask) => (mask >> BigInt(claim.index)) % 2n === 1n) ? { kind: 'cancelled' } : null
}
