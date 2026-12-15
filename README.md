<a href="https://enscodes.com">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/banner-dark.png">
    <img alt="enscodes.com: renewals you can hand over. Claim codes for ENS renewals." src=".github/readme/banner-light.png" width="100%">
  </picture>
</a>

<p align="center">
  <a href="https://enscodes.com"><b>enscodes.com</b></a>
  &nbsp;·&nbsp;
  <a href="#how-it-works">How it works</a>
  &nbsp;·&nbsp;
  <a href="#architecture">Architecture</a>
  &nbsp;·&nbsp;
  <a href="#post-quantum-signatures">Post-quantum</a>
  &nbsp;·&nbsp;
  <a href="#run-it-locally">Run it locally</a>
</p>

<p align="center">
  <a href="https://evm.now/address/0x29fbe6bb7b99162279eae517c7b27b8925679a7e/code"><img alt="Network: Ethereum" src="https://img.shields.io/badge/network-Ethereum-627eea?style=flat-square"></a>
  <img alt="Solidity 0.8.28" src="https://img.shields.io/badge/solidity-0.8.28-343433?style=flat-square">
  <a href="https://github.com/foundry-rs/foundry"><img alt="Built with Foundry" src="https://img.shields.io/badge/built%20with-Foundry-ca9230?style=flat-square"></a>
  <a href="https://github.com/wildcardlabs/ens-budget"><img alt="Built with ens-budget" src="https://img.shields.io/badge/built%20with-ens--budget-0080bc?style=flat-square"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-34c759?style=flat-square"></a>
</p>

<br>

**enscodes.com** turns USDC into claim codes for ENS renewals. Buy a code, hand it to anyone, and
they use it to renew any `.eth` name.

<br>

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/readme/journey-dark.png">
  <img alt="One ticket, three stops: buy a code in USDC, hand it over, and redeem it on up to five .eth names." src=".github/readme/journey-light.png" width="100%">
</picture>

<br>

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Used once</h3>
      A code renews up to 5 names in one go. Whatever the renewals don't cost goes back to the buyer.
    </td>
    <td width="50%" valign="top">
      <h3>Any .eth name</h3>
      A code renews any <code>.eth</code> name, whoever owns it. The person holding it picks the names.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Codes for a crowd</h3>
      Buy up to 200 codes at once and export them as a spreadsheet, printable vouchers or images.
    </td>
    <td width="50%" valign="top">
      <h3>Who owns a code</h3>
      Holding a code lets you spend it, but its value stays with the buyer until it's used. The buyer can cancel an unused code at any time, and codes don't expire.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Kept with a passkey</h3>
      Codes are made from a passkey on your device, not kept on a server. To see them again, connect the wallet you paid with and unlock them with the same passkey.
    </td>
    <td width="50%" valign="top">
      <h3>Browser or phone wallet</h3>
      Pay from a browser wallet, or from a phone wallet over WalletConnect. Wallets that batch transactions approve USDC and buy in one step.
    </td>
  </tr>
</table>

> [!NOTE]
> Codes are intended as gifts and are not designed for resale.

<br>

## Where the money sits

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/readme/money-dark.png">
  <img alt="The buyer pays into the vault. The vault pays ENS when a code is redeemed, refunds the buyer for unused codes and change, and sends fees to a recipient fixed at deploy." src=".github/readme/money-light.png" width="100%">
</picture>

A code's value sits in an onchain vault, not with us. It can only go to ENS for a renewal or back
to the buyer. The vault is [`0x29fb…9a7e`](https://evm.now/address/0x29fbe6bb7b99162279eae517c7b27b8925679a7e/code)
on Ethereum, with its source verified.

<br>

## Architecture

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/readme/stack-dark.png">
  <img alt="The site prices names and signs a redemption with the code. A relayer or a wallet sends it to the vault, which renews the names with ENS and refunds the rest to the buyer." src=".github/readme/stack-light.png" width="100%">
</picture>

| Part | Where |
| :-- | :-- |
| **Site**: buy, redeem and manage codes | [`web/`](web) |
| **Vault**: `ClaimCodeVault`, the contract that holds and spends codes | [`contracts/`](contracts) |
| **Relayer**: sends redemptions when we cover the network fee | [`api/`](api) |
| **Indexer**: the vault's history as a subgraph, so pages load it in one request | [`indexer/`](indexer) |
| **Pricing**: the longest renewal a budget buys | [`ens-budget`](https://github.com/wildcardlabs/ens-budget) |

<br>

## Post-quantum signatures

Ethereum is preparing for post-quantum signatures, and so are we. The vault was built so that new
signature schemes, such as leanSPHINCS, can be added without redeploying it: codes already sold keep
working, and new codes can use the new scheme. Read how in
[Getting an Ethereum app ready for post-quantum signatures](https://enscodes.com/blog/post-quantum-ethereum-apps).

<br>

## Security

| Review | Critical | High | Medium | Low | Report |
| :-- | :-: | :-: | :-: | :-: | :-- |
| ClaimCodeVault, November 2026 | 0 | 0 | 1 (resolved) | 3 (resolved) | [PDF](audits/2026-11-ens-codes-security-review.pdf) |
| AuditAgent scan, November 2026 | 0 | 0 | 1 (resolved) | 1 (resolved) | [PDF](audits/2026-11-auditagent-scan.pdf) |
| AuditAgent scan, December 2026 | 0 | 0 | 0 | 1 (acknowledged) | [PDF](audits/2026-12-auditagent-scan.pdf) |

<br>

## Run it locally

You need [Foundry](https://book.getfoundry.sh/) and Node 22 or later. The local setup forks mainnet,
so it renews real ENS names with test money.

```bash
scripts/local-fork.sh                 # terminal 1: a mainnet fork on :8545
```

```bash
scripts/local-setup.sh                # terminal 2: deploy the vault and write web/.env.local
npm install
cd web && npm install && npm run dev  # http://localhost:5173
```

Pick **Anvil dev wallet (local)** in the wallet menu.

```bash
cd contracts && forge test            # contract tests
npm test                              # relayer tests, from the repository root
```

<br>

## License

[MIT](LICENSE) © 2026 Namepass LLC
