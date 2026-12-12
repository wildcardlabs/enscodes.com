---
title: Getting an Ethereum app ready for post-quantum signatures
description: Ethereum is learning to accept more than one kind of signature. How to build an app that can take on each new scheme without being rebuilt.
date: 2026-12-12
topic: Engineering
author: enscodes
poster: /blog/post-quantum-ethereum-apps.jpg
---

# Getting an Ethereum app ready for post-quantum signatures

For most of Ethereum's life, a valid signature has meant one thing: 65 bytes that `ecrecover` turns into an address. So most contracts check it themselves, in a single line, and most apps assume it without thinking about it.

That's ending, and not because ECDSA is being replaced by something else. Ethereum is learning to accept more than one kind of signature at once. P-256, the curve behind passkeys, has had its own precompile on mainnet since the Fusaka upgrade in December 2025. [leanSPHINCS](https://github.com/ethereum/lean-sphincs), a post-quantum scheme built only on hashing, is the candidate for Ethereum's next transaction format, with its parameters set and an audit under way. Others, such as [Falcon](https://eips.ethereum.org/EIPS/eip-8052), have been proposed.

Accounts will move to new schemes one at a time, when their owners choose. For a long while, several will be in use side by side. The question for anyone building on Ethereum is what that does to the code that checks them.

## Ethereum doesn't pick a winner

The clearest answer comes from the protocol itself. [EIP-8141](https://eips.ethereum.org/EIPS/eip-8141), frame transactions, is the change that lets an account adopt a new signature scheme, and it's scheduled for the next fork, Hegotá. It comes with leanSPHINCS, but it doesn't make leanSPHINCS the new standard every account must use.

In a frame transaction, a signature is checked by a verifier, and the verifier is named by its address. In the EIP's words, supporting a new scheme "does not change the transaction format". A new scheme is a contract any account can point to, or a verifier that a later upgrade adds.

That's the lesson for apps too: the check is a socket, and schemes plug into it.

## What hardcoding costs

A contract that verifies signatures like this can only ever accept ECDSA:

```solidity
require(ECDSA.recover(hash, signature) == owner, "Not signed by the owner");
```

If the contract can't be upgraded, every new scheme means a new contract and moving everyone to it. And the cost can arrive before anyone wants a new scheme. [EIP-8151](https://eips.ethereum.org/EIPS/eip-8151), being considered for the same fork, would stop `ecrecover` from returning the address of an account that has moved to new keys, so its old key can't be used against it. A contract that only accepts `ecrecover` would stop recognising that account, unless the account vouches for each signature itself.

Offchain, the same assumption hides in more places: a sign-in that recovers an address, a database column or API field sized for 65 bytes, a QR code, a relayer that estimates gas for a small signature. A leanSPHINCS signature is 5,646 bytes.

That's why [Ethereum's own guidance for app developers](https://pq.ethereum.org/for-you/) starts with a list: every place your code verifies a signature.

## Ask, don't check

In a contract, the change is small. Instead of checking the signature yourself, ask a verifier. [ERC-7913](https://eips.ethereum.org/EIPS/eip-7913) is the standard shape for it: a signer is a verifier's address followed by a key, and the verifier answers whether a signature by that key on that hash is valid. OpenZeppelin's `SignatureChecker` already supports it.

```solidity
// 20 bytes: an Ethereum account. Longer: a verifier's address, then a key it understands.
bytes public signer;

function act(bytes32 hash, bytes calldata signature) external {
    require(SignatureChecker.isValidSignatureNow(signer, hash, signature), "Not signed by the owner");
    // ...
}
```

Ordinary accounts and contract wallets work as they always did. A passkey, a leanSPHINCS key, or whatever comes after it needs only a verifier that understands it, and the contract doesn't change.

Offchain, the idea is the same. Keep one place in your code that decides whether a signature is good, and make the scheme something it looks up rather than something it assumes.

## A socket is a trust decision

Plugging in a verifier means trusting it. A verifier is just a contract that answers yes or no, and one that always says yes is easy to make. You don't even have to write it: Ethereum's built-in identity contract at address `0x04` returns whatever it's sent, and a call to `verify` starts with the exact value that means yes. Name `0x04` as the verifier, and `SignatureChecker` accepts any signature at all.

EIP-8141 makes the same point about its own verifiers: code should only rely on a verifier it trusts, "never one taken from untrusted input".

That's fine when the signer is someone's choice for their own account. When the socket guards something shared, the design comes down to three questions.

Who can plug a verifier in? Keep a list of the ones you trust, and make adding to it a deliberate, visible step, never something a user's input can do.

What stays tied to what? Whatever was created under one scheme should stay under it. A verifier added next year should never be able to approve something made today.

How does one come out? Schemes get broken and verifiers have bugs. Removing one should be quick, and it should never leave anyone's money stuck.

## How we built enscodes.com

At [enscodes.com](https://enscodes.com), a claim code holds USDC for ENS renewals, and whoever has the code spends it by signing with a key that comes from it. So the signature scheme is at the heart of the product, and we built it to be pluggable from the start.

ECDSA is built into our vault, and any other scheme plugs in as an ERC-7913 verifier. Each purchase records the scheme its codes sign with, so a code always works under the scheme it was bought with, whatever is added after it. And a code's key stays out of sight until the moment it's spent: until then, there's nothing onchain for a quantum computer to work on.

So when leanSPHINCS finishes its audit, the vault is ready for it: quantum-safe codes take a new verifier, not a new vault. Its [code is open source](https://github.com/wildcardlabs/enscodes.com/blob/main/contracts/src/ClaimCodeVault.sol).

## The question for 2027

Being ready for post-quantum signatures doesn't mean choosing one today. Ethereum hasn't, in its own transactions, and an app has even less reason to.

It means finding every place your app assumes a scheme, and turning each one into a question it asks. Then the question for 2027 isn't which signature you support. It's whether supporting the next one is a configuration change or a rewrite.

[pq.ethereum.org](https://pq.ethereum.org/) follows the transition as it happens.
