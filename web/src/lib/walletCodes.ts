import { type Address, concat, type Hex, keccak256, numberToBytes, toBytes } from 'viem'
import { ALPHABET, keyForSecret, SECRET } from './code'
import { CHAIN_ID, VAULT } from './config'
import { ECDSA_SCHEME, ecdsaKeyHash, merkleRoot } from './merkle'

/**
 * Codes recoverable by the buyer.
 *
 * The buyer's passkey (see `passkey.ts`) turns a fixed input into the same 32 secret bytes every
 * time. The input names the wallet that pays, the chain and the vault, so each wallet has its own
 * master secret, keccak256(passkey output), and a new vault never repeats an old vault's codes.
 * Code #i is derived from the master and i, so every code the wallet bought can be shown again
 * later with the same passkey.
 *
 * Derived codes are checked against the wallet's purchases onchain before they are shown, and the
 * buyer can cancel any unused code at any time with the wallet that paid.
 */

/**
 * FROZEN. These strings are part of what the passkey is asked and of how codes are derived from its
 * answer, so they never change. A new scheme would be added as a new version alongside this one.
 */
const UNLOCK = 'Unlock the codes bought with this wallet.'
const CODE_SALT = 'ens.codes code'
/** keccak256 of the two strings above joined by a newline. The module refuses to load if they drift. */
const FROZEN = '0xb86ce53a1fbb31d922dea25098936ab84333ecb4e413a5041e98bffcfc86eb22'
if (keccak256(toBytes([UNLOCK, CODE_SALT].join('\n'))) !== FROZEN) throw new Error('walletCodes: the frozen unlock strings changed. Revert the change.')

/** What the passkey is asked for this wallet: the same bytes every time for the same wallet, chain and vault. */
export const unlockInput = (address: Address): Uint8Array<ArrayBuffer> =>
  new Uint8Array(toBytes(keccak256(toBytes([UNLOCK, CHAIN_ID, VAULT.toLowerCase(), address.toLowerCase()].join('\n')))))

/** Unlocked masters for this tab only, by wallet address. Never stored. */
const masters = new Map<string, Hex>()

export const isUnlocked = (address: Address) => masters.has(address.toLowerCase())
export const masterOf = (address: Address) => masters.get(address.toLowerCase()) ?? null

/** Keep the master the passkey gave for this wallet, for the rest of the visit. */
export function unlock(address: Address, passkeyOutput: Uint8Array): Hex {
  const master = keccak256(passkeyOutput)
  masters.set(address.toLowerCase(), master)
  return master
}

/** Drop a master that turned out to be from another passkey, so the next try asks again. */
export const forget = (address: Address) => void masters.delete(address.toLowerCase())

/**
 * The secret of this wallet's code number `index` (see `code.ts`). The full code also carries where
 * it was bought, which is only known once the purchase is onchain.
 */
export function walletSecret(master: Hex, index: number): string {
  // All parts as bytes: viem's concat needs one kind (hex strings or byte arrays), not a mix.
  const bytes = toBytes(keccak256(concat([toBytes(master), toBytes(CODE_SALT), numberToBytes(index, { size: 4 })])))
  return Array.from(bytes.slice(0, SECRET), (b) => ALPHABET[b & 31]).join('')
}

/** A purchase as the checks below read it: the root the vault stored and how many codes it holds. */
export type Bought = { root: Hex; count: number }

/**
 * Whether `master` made a purchase whose codes are numbers `first` to `first + count - 1`: the proof
 * that this is the passkey the wallet bought it with.
 *
 * `keyHashes` are the purchase's codes' key hashes, in code order, as its transaction listed them.
 * They must rebuild the root the vault stored, so they are the purchase's own. Then the first and
 * the last code are derived from `master` and must match them. The codes in between come from the
 * same master by number, so they need no key of their own. Making a key is the costly step (it will
 * be far more so for post-quantum codes), and this makes two per purchase however many codes it holds.
 */
export function madeBy(master: Hex, purchase: Bought, first: number, keyHashes: Hex[]): boolean {
  if (purchase.count === 0 || keyHashes.length !== purchase.count) return false
  if (merkleRoot(ECDSA_SCHEME, keyHashes).toLowerCase() !== purchase.root.toLowerCase()) return false
  const ends = purchase.count === 1 ? [0] : [0, purchase.count - 1]
  return ends.every((i) => ecdsaKeyHash(keyForSecret(walletSecret(master, first + i)).address) === keyHashes[i].toLowerCase())
}

/**
 * Whether `master` made any of a wallet's purchases, given in the order they were bought. A wallet's
 * codes can come from more than one passkey (one was lost, say), so any match counts. The newest
 * purchase is tried first: it is the likeliest match and the check usually stops there, after one
 * purchase's key hashes have been read.
 */
export async function madeAny<P extends Bought>(master: Hex, purchases: P[], keyHashesOf: (purchase: P) => Promise<Hex[]>): Promise<boolean> {
  const firsts: number[] = []
  purchases.reduce((n, p) => (firsts.push(n), n + p.count), 0)
  for (let i = purchases.length - 1; i >= 0; i--) if (madeBy(master, purchases[i], firsts[i], await keyHashesOf(purchases[i]))) return true
  return false
}
