import { addresses, type Renewers } from 'ens-budget'
import { type Address, type Chain, createPublicClient, defineChain, fallback, http } from 'viem'
import { mainnet, sepolia } from 'viem/chains'

const env = import.meta.env

/** 1 = mainnet, 11155111 = Sepolia, 31337 = local anvil fork of mainnet. */
export const CHAIN_ID = Number(env.VITE_CHAIN_ID ?? 31337)
const RPC_URL: string | undefined = env.VITE_RPC_URL || undefined

/**
 * Keyless public RPCs, by chain, tried after every configured one. One belongs here only if it
 * serves the vault's whole event history to browsers; most public RPCs refuse older events.
 */
const PUBLIC_RPCS: Record<number, string[]> = { 1: ['https://ethereum.reth.rs/rpc'] }

/** The site's RPCs in the order they are tried: VITE_RPC_URL, then VITE_RPC_BACKUP_URLS, then public ones. */
const RPC_URLS = RPC_URL
  ? [...new Set([RPC_URL, ...(env.VITE_RPC_BACKUP_URLS ?? '').split(',').map((url: string) => url.trim()).filter(Boolean), ...(PUBLIC_RPCS[CHAIN_ID] ?? [])])]
  : []

const anvilFork = defineChain({
  id: 31337,
  name: 'Anvil (mainnet fork)',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: ['http://127.0.0.1:8545'] } },
  // The fork has mainnet's contracts, Multicall3 included.
  contracts: { multicall3: mainnet.contracts.multicall3 },
})

const base: Chain = CHAIN_ID === 1 ? mainnet : CHAIN_ID === 11155111 ? sepolia : anvilFork
export const chain: Chain = RPC_URLS.length ? { ...base, rpcUrls: { default: { http: RPC_URLS } } } : base

/**
 * What a wallet is told when it has to add this network: public RPCs, which any wallet can use.
 */
const WALLET_RPCS: Record<number, string[]> = {
  1: ['https://ethereum-rpc.publicnode.com', 'https://eth.merkle.io'],
  11155111: ['https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.gateway.tenderly.co'],
}
export const walletChain = {
  chainName: base.name,
  nativeCurrency: base.nativeCurrency,
  rpcUrls: WALLET_RPCS[CHAIN_ID] ?? [...base.rpcUrls.default.http],
  ...(base.blockExplorers ? { blockExplorerUrls: [base.blockExplorers.default.url] } : {}),
}

/** The local fork keeps mainnet's contracts at a different chain id. */
const deployed = addresses[CHAIN_ID === 31337 ? 1 : (CHAIN_ID as 1 | 11155111)]
if (!deployed) throw new Error(`Unsupported VITE_CHAIN_ID ${CHAIN_ID}`)

export const USDC: Address = deployed.usdc
export const RENEWERS: Renewers = { ethRegistrar: deployed.ethRegistrar, ethRenewerV1: deployed.ethRenewerV1 }

export const VAULT = (env.VITE_VAULT ?? '') as Address
export const VAULT_DEPLOY_BLOCK = BigInt(env.VITE_VAULT_DEPLOY_BLOCK ?? 0)

/**
 * The most blocks one history request may cover. Providers cap this, by chain (Goldsky Edge RPC:
 * 20,000 on Sepolia, 1,000 on Ethereum), so the vault's events are read a window at a time. Set
 * VITE_LOG_RANGE to match the provider.
 */
export const LOG_RANGE = BigInt(env.VITE_LOG_RANGE || 10_000)

/**
 * The vault's subgraph (indexer/), which answers history questions in one request instead of one
 * per LOG_RANGE blocks. Optional: without it, or if it fails, history is read from the chain. It
 * indexes one vault, so it must be redeployed for a new one.
 */
export const SUBGRAPH_URL: string | undefined = env.VITE_SUBGRAPH_URL || undefined

/** Local testing only: announces an EIP-6963 wallet backed by anvil's unlocked accounts. */
export const DEV_WALLET = env.VITE_DEV_WALLET === '1' && CHAIN_ID === 31337
/** Which of anvil's accounts the test wallet uses (0-9). Another number gives a wallet with no history. */
export const DEV_ACCOUNT = Number(env.VITE_DEV_ACCOUNT || 0)

/** How many names one code can be split across on the redeem page. The vault itself allows 10. */
export const MAX_NAMES = 5

/** The explorer the site links to, where it isn't the network's usual one. It serves /tx/<hash> and /address/<address>. */
const EXPLORERS: Record<number, string> = { 1: 'https://evm.now' }

/** Where transaction and address links point. The local fork has none unless VITE_EXPLORER_URL is set (e.g. a local Otterscan). */
export const EXPLORER_URL: string | undefined = env.VITE_EXPLORER_URL || EXPLORERS[CHAIN_ID] || chain.blockExplorers?.default.url

/**
 * Reads made in the same moment travel as one request (Multicall3), e.g. the state of every purchase
 * on My codes. A request an RPC can't answer goes to the next one; a contract's refusal is an answer.
 */
const clientOver = (urls: readonly string[]) =>
  createPublicClient({ chain, transport: fallback(urls.map((url) => http(url, { timeout: 8_000 }))), batch: { multicall: true } })
export const publicClient = clientOver(chain.rpcUrls.default.http)

/** The most blocks one history request may cover on the backup RPCs. */
export const HISTORY_RANGE = 10_000n
/** For long stretches of history: the backup RPCs, where they allow wider requests than VITE_RPC_URL does. */
export const historyClient = RPC_URLS.length > 1 && LOG_RANGE < HISTORY_RANGE ? clientOver(RPC_URLS.slice(1)) : null

export const VAULT_DOMAIN = {
  name: 'ENS Claim Code',
  version: '2',
  chainId: CHAIN_ID,
  verifyingContract: VAULT,
} as const

/** The site's public address, as printed on pages and on downloaded tickets. */
export const SITE_HOST = 'enscodes.com'

/**
 * WalletConnect, for wallets on another device (a phone wallet with the site open on a computer) or
 * in another app (a phone wallet with the site open in the phone's browser). The project id is
 * public: it ships in every page. Its dashboard limits it to this site's domains.
 * Not offered on the local fork, which phone wallets can't reach.
 */
export const WALLETCONNECT_PROJECT_ID = 'b061167ac236cfb75407f60bf4f2f927'
export const WALLETCONNECT = CHAIN_ID === 1 || CHAIN_ID === 11155111
