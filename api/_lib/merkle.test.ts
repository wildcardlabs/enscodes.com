import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ECDSA_SCHEME, ecdsaKeyHash, ecdsaRoot, leafOf, merkleProof, merkleRoot } from '../../web/src/lib/merkle.js'

/**
 * The same fixed values the contract's tests assert (`test_vector_ecdsaKeyHashAndRoot`), so the site
 * and the vault can't drift apart on what a code's key hash, leaf and root are.
 */
const A = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const B = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
const C = '0x90F79bf6EB2c4f870365E785982E1f101E93b906'
const KEY_A = '0x00314e565e0574cb412563df634608d76f5c59d9f817e85966100ec1d48005c0'
const LEAF_0 = '0x9ed598cc26f6e9e20bb82562e65f83970a07a1170b254329e583b8d78eb81e52'
const ROOT_3 = '0x8b62c91902f593a6198d00bc80a2b38959e14b08b5fc2e6d0d884b2354931743'

test('an ECDSA code is known by the hash of its address\'s 20 bytes', () => {
  assert.equal(ecdsaKeyHash(A), KEY_A)
  assert.equal(ecdsaKeyHash(A.toLowerCase() as `0x${string}`), KEY_A, 'whatever the letter case')
  assert.equal(ecdsaKeyHash(B), '0x8a3552d60a98e0ade765adddad0a2e420ca9b1eef5f326ba7ab860bb4ea72c94')
  assert.equal(ecdsaKeyHash(C), '0x1ebaa930b8e9130423c183bf38b0564b0103180b7dad301013b18e59880541ae')
})

test('leaves and roots match the vault\'s', () => {
  assert.equal(leafOf(0, ECDSA_SCHEME, KEY_A), LEAF_0)
  assert.equal(ecdsaRoot([A]), LEAF_0, 'one code: the root is its leaf')
  assert.equal(ecdsaRoot([A, B, C]), ROOT_3)
  assert.equal(merkleRoot(ECDSA_SCHEME, [A, B, C].map((x) => ecdsaKeyHash(x as `0x${string}`))), ROOT_3)
})

test('the same keys under another scheme are another purchase', () => {
  const keys = [A, B, C].map((x) => ecdsaKeyHash(x as `0x${string}`))
  assert.notEqual(merkleRoot('0x4de6526D75064ecC8FbCDB26a06B3E4473edEd61', keys), ROOT_3)
})

test('proofs have one sibling per level that has one', () => {
  const keys = [A, B, C].map((x) => ecdsaKeyHash(x as `0x${string}`))
  assert.equal(merkleProof(ECDSA_SCHEME, keys, 0).length, 2)
  assert.equal(merkleProof(ECDSA_SCHEME, keys, 2).length, 1, 'the odd leaf moves up once unpaired')
  assert.deepEqual(merkleProof(ECDSA_SCHEME, keys.slice(0, 1), 0), [])
})
