# QWallet

A self-custody crypto wallet for Chrome and Android, with a post-quantum smart account on Robinhood Chain.

> [!IMPORTANT]
> QWallet is in beta. The post-quantum account contracts and the ML-DSA verifier they use have **not been audited by a security firm**.
> The wallet has had one AI-assisted security review ([audits/ai-review-2026-12.md](audits/ai-review-2026-12.md)), which is not a substitute for an audit.
> Do not keep more on the quantum account than you are ready to lose while testing.

## What it does

- **Chains.** Bitcoin (native SegWit), Ethereum and EVM networks (BNB Chain, Base, Arbitrum, Optimism, Polygon, Avalanche, HyperEVM, Robinhood Chain), Solana, TON, Tron and Zcash (transparent addresses).
- **One recovery phrase** for every chain, plus imported private keys and watch-only addresses.
- **Checks before every signature.** Transactions are simulated where the network allows it. The approval window shows what leaves and what arrives, the fee, unlimited approvals, unknown contracts, look-alike recipients and listed phishing sites. Risky requests need the password, blocked ones cannot be confirmed.
- **Swaps and bridges** through Jupiter (Solana) and LI.FI (EVM, and from Solana to EVM).
- **DeFi positions** across protocols, with what was put in and what was earned, read from the wallet's own history.
- **NFT gallery** (view only), native staking, and an in-app dApp browser on Android.
- **Android keys** live in the Android Keystore and every signature asks for a fingerprint. Screenshots of the recovery phrase are blocked and app backup is off.

## The post-quantum account

Ordinary wallets are protected by one elliptic curve key. Once its public key is on chain, a large enough quantum computer could work out the private key from it.

The QWallet account is an ERC-4337 smart account. Every operation must carry **two** signatures over the EntryPoint `userOpHash`:

1. a secp256k1 ECDSA signature, and
2. an ML-DSA-44 signature (FIPS 204, the NIST post-quantum standard).

The contract has no path that moves funds or changes keys with only one of them. Both keys are derived from the same recovery phrase, so there is nothing new to back up.

| Part | Where |
|---|---|
| Account and factory (Foundry) | [`contracts/`](contracts/) |
| ML-DSA-44 verifier | [`contracts/src/mldsa`](contracts/src/mldsa), from [fireblocks-labs/evm-ml-dsa-verifier](https://github.com/fireblocks-labs/evm-ml-dsa-verifier) (MIT) |
| Key derivation, account address, user operations | [`packages/core/src/pq`](packages/core/src/pq) |

Status: the contracts and the core library are written and tested. The factory is not deployed yet, and the extension and the Android app do not offer the quantum account yet.

## Download

| | |
|---|---|
| Android | Google Play: coming soon. Signed APKs will be attached to [GitHub Releases](../../releases). |
| Chrome, Brave, Edge | Build from source and load it unpacked (see below). |

### Verifying an Android release

Each release lists the SHA-256 of the APK and of the signing certificate. Check both before installing:

```
sha256sum QWallet-x.y.z.apk
apksigner verify --print-certs QWallet-x.y.z.apk
```

## Repository layout

```
packages/core       keys, vault, accounts, per-chain code, transaction analysis, phishing list, pq/
packages/assets     chain and coin logos, fonts, brand icons
apps/extension      Chrome extension (Manifest V3)
apps/android        Android app (Expo / React Native, separate npm project, uses the core through Metro)
contracts           post-quantum ERC-4337 account (Foundry)
infra/crash-worker  optional, opt-in error reports (Cloudflare Pages function)
docs                reliability tests, swaps and bridges
audits              security reviews
```

## Build from source

Requirements: Node.js 22 or newer and npm. For Android: JDK 17 and the Android SDK. For contracts: [Foundry](https://book.getfoundry.sh/).

```
npm install --ignore-scripts
npm run typecheck
npm test
npm run build:extension
```

**Extension.** Open `chrome://extensions`, turn on Developer mode, choose *Load unpacked* and pick `apps/extension/dist`. The wallet starts on test networks; turn on mainnet in Settings.

**Android.** Run `npm install` in `apps/android`, then on Windows, from the repository root:

```
powershell -ExecutionPolicy Bypass -File apps\android\scripts\make-signing-key.ps1
powershell -ExecutionPolicy Bypass -File apps\android\scripts\build-apk.ps1
```

The first script creates your own APK signing key in `%USERPROFILE%\.qday-wallet`, outside the repository. A release build refuses to run without it. `build-apk.ps1 -Emulator` makes an x86_64 demo build signed with the public Expo debug key, for emulators only.

**Contracts.**

```
cd contracts
forge test
```

More: [docs/reliability.md](docs/reliability.md) (local nodes, fuzzing), [docs/swaps.md](docs/swaps.md) (swaps and bridges), [contracts/README.md](contracts/README.md).

## Optional services

Both are off unless you configure them.

- **In-app updates (Android).** The app reads a manifest signed with a separate update key and installs an APK only if its checksum, version and signing certificate match. Set them up with `apps/android/scripts/make-update-key.ps1` and `set-update-hosting.ps1`, then publish with `publish-update.ps1`. An empty `apps/android/update.config.json` turns updates off.
- **Error reports.** Opt-in in both apps. Addresses, keys, hashes and anything that looks like recovery words are removed on the device and again on the server ([`packages/core/src/crash.ts`](packages/core/src/crash.ts), [`infra/crash-worker`](infra/crash-worker)). The endpoint goes in `crash.config.json`; empty means off.

## Security

- Report vulnerabilities privately: see [SECURITY.md](SECURITY.md).
- Reviews: [audits/](audits/).
- Attacks found in reviews stay in the test suite as regression tests, for example [`apps/extension/tests/zz.hack.test.ts`](apps/extension/tests/zz.hack.test.ts) and [`contracts/test/QdayAccount.guard.t.sol`](contracts/test/QdayAccount.guard.t.sol).

## License

[MIT](LICENSE). The vendored ML-DSA verifier keeps its own MIT license in [`contracts/src/mldsa/LICENSE`](contracts/src/mldsa/LICENSE), and forge-std keeps its MIT and Apache-2.0 licenses in `contracts/lib/forge-std`.

The software is provided as is, without warranty of any kind. You are responsible for your keys and your funds.
