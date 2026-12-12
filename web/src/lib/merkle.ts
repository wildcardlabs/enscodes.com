import { type Address, concat, encodePacked, type Hex, keccak256, zeroAddress } from 'viem'

/**
 * The vault's Merkle tree over a purchase's codes, mirrored from ClaimCodeVault.rootOf: a leaf is a
 * code's position, the scheme its key signs with and the hash of the key, leaves are paired left to
 * right, a node without a partner moves up unchanged, and a pair is hashed in sorted order.
 */

/** The scheme the vault checks itself: ECDSA, named by the zero address. */
export const ECDSA_SCHEME: Address = zeroAddress

/** What a purchase commits to for an ECDSA code: the hash of the 20 bytes of its key's address. */
export const ecdsaKeyHash = (code: Address): Hex => keccak256(code)

export const leafOf = (index: number, verifier: Address, keyHash: Hex): Hex =>
  keccak256(encodePacked(['uint256', 'address', 'bytes32'], [BigInt(index), verifier, keyHash]))

const pair = (a: Hex, b: Hex): Hex => keccak256(BigInt(a) < BigInt(b) ? concat([a, b]) : concat([b, a]))

/** Walk the tree once: its root, and the proof for `index` (the sibling at each level that has one). */
function walk(verifier: Address, keyHashes: Hex[], index: number): { root: Hex; proof: Hex[] } {
  if (keyHashes.length === 0) throw new Error('A purchase has at least one code.')
  let layer = keyHashes.map((keyHash, i) => leafOf(i, verifier, keyHash))
  const proof: Hex[] = []
  let pos = index
  while (layer.length > 1) {
    const n = layer.length
    const promoted = n % 2 === 1 && pos === n - 1
    if (!promoted) proof.push(layer[pos ^ 1])
    const next: Hex[] = []
    for (let i = 0; i + 1 < n; i += 2) next.push(pair(layer[i], layer[i + 1]))
    if (n % 2 === 1) next.push(layer[n - 1])
    layer = next
    pos = Math.floor(pos / 2)
  }
  return { root: layer[0], proof }
}

export const merkleRoot = (verifier: Address, keyHashes: Hex[]): Hex => walk(verifier, keyHashes, 0).root
export const merkleProof = (verifier: Address, keyHashes: Hex[], index: number): Hex[] => walk(verifier, keyHashes, index).proof

/** The root of a purchase of ECDSA codes, from the addresses of their keys in order. */
export const ecdsaRoot = (codes: Address[]): Hex => merkleRoot(ECDSA_SCHEME, codes.map(ecdsaKeyHash))
