---
title: Getting an Ethereum app ready for pqai
description: Ethereum is preparing for quantum computers and AI-speed attacks, with the first fork aimed at early 2027. What app developers can do now, and how we built enscodes.com to take it on without a new contract.
date: 2026-12-12
topic: Engineering
author: enscodes
poster: /blog/getting-ready-for-pqai.jpg
---

# Getting an Ethereum app ready for pqai

Ethereum is getting ready for two threats at once: quantum computers that could break the signatures every wallet uses, and AI that finds bugs faster than people can fix them. The Ethereum Foundation calls the work **pqai**, short for post-quantum and post-AI.

Most of that work happens in the protocol. But apps sit on top of it, and some of the choices we make now decide whether we can follow along with a configuration change, or whether we'll need a new contract and a migration.

This post is in two parts: what we think app developers should do, and what we've done at enscodes.com.

## Where pqai stands

This is the state of things in mid-December 2026. It moves quickly, and [pq.ethereum.org](https://pq.ethereum.org/) tracks it.

- **Nothing is broken today.** There's no known practical attack on Ethereum's signatures.
- **The target is the first half of 2027.** The Ethereum Foundation wants the next fork, Hegotá, on mainnet in the first quarter. No fork has a date yet, and Hegotá's final scope is due on 17 December.
- **Accounts get a way to switch.** [Frame transactions](https://eips.ethereum.org/EIPS/eip-8141) are scheduled for Hegotá. They let an account move to a new signature scheme.
- **The leading scheme is leanSPHINCS**, a hash-based signature built on Keccak-256. It's [still being audited](https://github.com/ethereum/lean-sphincs), and its parameters may change.
- **Addresses stay the same.** The candidate migration path, [EIP-7851](https://eips.ethereum.org/EIPS/eip-7851), lets an existing address turn off its old key and keep everything it owns.
- **Retiring the old signatures is for later.** Switching off ECDSA, the scheme every Ethereum wallet uses today, belongs to a later fork and hasn't been decided.

Two things follow for apps. Nobody will be migrated automatically: people will move their own accounts, when they choose. And the scheme isn't final, so an app that commits to one today is guessing.

## What app developers can do now

There's no official checklist for apps yet; the [pqai FAQ](https://pq.ethereum.org/faq/) says as much. These are the principles we think follow from the roadmap. None of them needs a post-quantum scheme to exist yet.

### 1. Don't make ECDSA the only way in

A contract that checks signatures with `ecrecover` and nothing else will need replacing. Accept a verifier instead: [ERC-1271](https://eips.ethereum.org/EIPS/eip-1271) for contract wallets, and [ERC-7913](https://eips.ethereum.org/EIPS/eip-7913) for keys that aren't Ethereum accounts. A new scheme then means a new verifier contract, not a new app. OpenZeppelin ships both.

### 2. Know people by their address, not their key

The migration plan keeps each address and changes the key behind it. If your contract keeps balances, roles and permissions by address and checks `msg.sender`, migrated users keep everything. If it stores public keys, they don't.

### 3. Keep public keys off the chain until you need them

A quantum computer attacks a public key it can see. An Ethereum address is a hash of a key, so a key that has never signed anything onchain gives an attacker nothing to start from. If your app makes keys of its own, such as session keys or one-time keys, commit to their hash and reveal each key only when it's used.

### 4. Don't guess what an account is from its code

"No code means a person" and `tx.origin == msg.sender` stopped being safe assumptions with EIP-7702. Frame transactions and EIP-7851 take them further: delegated accounts now come in more than one form, and an account's code can change.

### 5. Call ecrecover the forgiving way

[EIP-8151](https://eips.ethereum.org/EIPS/eip-8151) proposes that `ecrecover` return nothing for accounts that have code, and that it cost more gas. Treat an empty result as a failed signature, as OpenZeppelin's ECDSA library does, and never call it with a fixed amount of gas.

### 6. Hash with Keccak-256, not elliptic curves

Ethereum Foundation researchers recommend Keccak-256 as the one hash for post-quantum cryptography. Commitments and proofs that rest on elliptic curves, such as KZG or SNARKs over BN254, will need replacing.

### 7. Put admin keys where they can change

An owner or fee address that's a plain wallet is stuck with its key. A multisig such as Safe can swap its signers for post-quantum ones without touching your contracts. Be most careful with addresses you can never change: make those contracts, not plain wallets.

### 8. Make room for bigger signatures

| | ECDSA | leanSPHINCS |
| --- | --- | --- |
| Public key | 33 bytes | 36 bytes |
| Signature | 65 bytes | 5,646 bytes |
| Checking it in a contract | about 3,000 gas | about 83,000 gas |

Add the calldata, and a leanSPHINCS signature costs at least about 390,000 gas onchain after the Glamsterdam fork. Contracts usually cope. The trouble is offchain, where 65 bytes is hard-coded into APIs, relayers, QR codes and gas estimates.

### And the post-AI half

Being post-AI means assuming attackers will find any bug, quickly. The defences are the old ones, taken seriously: small contracts, few powers held by anyone, changes that wait in public before they take effect, audits, tests that check invariants, and formal verification where you can afford it.

## How we've prepared enscodes.com

First, how codes work. A claim code is a secret. Our vault holds USDC against it, and whoever holds the code can spend it once, on ENS renewals. To spend it, they sign with a key that comes from the code.

We've just launched version 2 of the vault. It needs no new contract to take on post-quantum codes. Here's what that rests on.

### Signing schemes are a list

Every purchase records which scheme its codes sign with. The vault checks ECDSA itself. Any other scheme is an ERC-7913 verifier contract that we add to a list, and adding one waits two days, in public, before it can be used.

When leanSPHINCS is audited and settled, we'll deploy a verifier for it, list it, and you'll be able to buy quantum-safe codes. No new vault, and nobody's money moves.

A code keeps the scheme it was bought with. That's part of what the purchase commits to, so a scheme we add later can never be used on codes bought before it.

### Codes don't show their keys

A purchase stores only a hash of each code's address. A code's public key appears onchain once, in the transaction that spends it and uses it up. An unused code gives a quantum computer nothing to work with, whatever scheme it signs with.

### Buyers are addresses

Everything about a purchase belongs to the buyer's address: who can cancel it, and where any money left over goes. When you migrate your wallet and keep its address, your codes come with you. You can also buy with a signed permit from a contract wallet, not only from a plain one.

### The owner is a Safe

The vault's owner, and the address its fees go to, is a Safe. When post-quantum signers are ready, we swap them in.

The owner's powers are narrow on purpose. It can pause new sales and manage the lists of schemes and ENS contracts. It can't take the money in a code: that only ever goes to ENS, or back to the buyer.

### What's still to do

Being ready to add something isn't the same as having it.

- **There's no quantum-safe code yet.** We'll add one when leanSPHINCS is audited and its parameters are final. Waiting for the scheme to settle is better than guessing.
- **The site and our relayer only speak ECDSA today.** The new scheme needs a signer that runs in the browser, and room for signatures about 90 times bigger.
- **A quantum-safe redemption will cost more.** We pay the network fee when you redeem a code, so we'll build that into our pricing.
- **ECDSA codes stay ECDSA.** If ECDSA is ever retired, the buyer can still cancel those codes and get the money back, then buy new ones.
- **Your wallet is yours to upgrade.** Whoever controls the buyer's wallet controls its unused codes, whatever scheme the codes use. That part moves when wallets do.

## The short version

For an app, being ready for pqai doesn't mean picking a post-quantum scheme today. It means not having to redeploy when one is picked.

That's where our vault is. The [contract is open source](https://github.com/wildcardlabs/enscodes.com/blob/main/contracts/src/ClaimCodeVault.sol), and we'll write again when quantum-safe codes go on sale.
