# QWallet security review, December 2026

| | |
|---|---|
| Reviewer | DeepSeek V4.1 Flash Uncensored (AI model) |
| Date | December 2026 |
| Type | AI-assisted code review with proof-of-concept tests. **Not an audit by a security firm.** |
| Scope | `packages/core`, `apps/extension`, `apps/android`, `contracts` (account and factory; the vendored ML-DSA verifier was read but not reviewed in depth) |

The review covered keys and the vault, every way a website can ask for a signature, transaction analysis and phishing checks, the post-quantum account contracts and client code, network trust and the build. Each attack a website could run was written as a failing test first. After the fix, those tests assert the safe behaviour and stay in the suite.

## Summary

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | High | Solana `signMessage` signs transaction bytes | Fixed |
| 2 | Medium | ERC-2612 Permit shown as a DAI revoke | Fixed |
| 3 | Low | Phishing list missing on first start | Fixed |
| 4 | Low | Release APK signed with the public debug key | Fixed |
| 5 | Low | Smaller hardening (recipient check, typed data chain id, CSP) | Fixed |
| 6 | High | Another wallet signs an open request | Fixed (earlier review, confirmed) |
| 7 | High | Draining Solana through the fee | Fixed (earlier review, confirmed) |
| 8 | Medium | Unlimited token approvals | Fixed (earlier review, confirmed) |
| 9 | Low | Decimal chain id read as hex | Fixed (earlier review, confirmed) |
| 10 | Note | Key change checks in the account contract | Open |

## Findings

### 1. High: Solana `signMessage` signs transaction bytes

**Attack.** An ed25519 signature over a Solana transaction message is that transaction's signature. A connected site could pass the message bytes of a transfer as a "message". The approval window showed no amount, no fee and asked for no password; the site then attached the signature and broadcast the transfer.

**Fix.** `solMessageIsTransaction` in `packages/core/src/sol/tx.ts` recognises transaction messages (and any bytes that carry the signer's key outside the off-chain message format). The extension (`apps/extension/src/background.ts`) and the Android browser (`apps/android/src/dapp.ts`) refuse such a request with code 4100 before any window opens.

**Tests.** `apps/extension/tests/zz.hack.test.ts`, `packages/core/tests/sol-message-is-tx.test.ts`.

### 2. Medium: ERC-2612 Permit shown as a DAI revoke

**Attack.** The typed data analyser took the DAI branch whenever the message had an `allowed` field. Adding `allowed: false` to a standard Permit with `value = 2^256-1` made the wallet show "revoke" with no password, while the token's own typehash ignores the extra field and grants unlimited spending.

**Fix.** `analyzeTypedData` in `packages/core/src/evm/ops.ts` reads a Permit by the fields declared in `types.Permit`, which are the ones actually signed. A Permit type that declares both `allowed` and `value` is blocked as unreadable.

**Tests.** `apps/extension/tests/zz.hack.test.ts`.

### 3. Low: phishing list missing on first start

**Attack.** Right after install, before the phishing list was downloaded, `check()` answered "not listed" and a listed site could connect and request signatures.

**Fix.** `PhishingGuard.ready()` in `packages/core/src/phishing.ts` waits for the first download (up to 20 seconds) and retries at most once a minute while the list is missing.

**Tests.** `packages/core/tests/zz.phishing-failopen.test.ts`.

### 4. Low: release APK signed with the public debug key

**Attack.** Without the project's own signing key, a release build fell back to Expo's public debug key. Anyone can sign an "update" with that key.

**Fix.** `apps/android/android/app/build.gradle` stops any release task without the own key unless `-PdebugSigned` is passed, and `apps/android/scripts/build-apk.ps1` passes it only for emulator builds.

### 5. Low: smaller hardening

- Plain transfers requested by a site now get the same recipient check as the send screen (look-alike and poisoned addresses).
- Typed data that can move money and has no `domain.chainId` gets a warning.
- The extension's Content Security Policy sets `object-src 'none'`.

### 6 to 9. Findings from an earlier review, confirmed fixed

- **Another wallet signs an open request.** Each request is bound to the wallet that was active when it arrived; switching wallets before confirming does not change the signer.
- **Draining Solana through the fee.** The network fee counts toward the spending limits and the password, so a transaction that moves little but sets a huge priority fee is blocked.
- **Unlimited token approvals** are shown as danger and need the password.
- **Decimal chain id.** `wallet_switchEthereumChain` reads decimal and hex chain ids correctly.

All are covered by `apps/extension/tests/zz.hack.test.ts` and `apps/extension/tests/audit-regressions.test.ts`.

### 10. Note: key change checks in the account contract

`QdayAccount.setKeys` checks only the size of the new ML-DSA key blob, not its format, and the client checks a published blob by length rather than by hash. A malformed key would lock the account. This needs both current signatures, so nobody else can trigger it. It is left unchanged for now so that account addresses stay stable, and is to be settled before an audit of the contracts.

## Contracts

The reviewer found no path in `QdayAccount` where one signature, or none, is enough: `validateUserOp`, `execute`, `executeBatch`, `setKeys`, ERC-1271 and initialisation all require both signatures or the EntryPoint. 26 Foundry tests pass, including 5 guard tests added during the review (`contracts/test/QdayAccount.guard.t.sol`).

## Residual risk

- The ML-DSA-44 verifier (`contracts/src/mldsa`) and `@noble/post-quantum` have no external audit.
- The account contracts have no external audit.
- This review was done by an AI model. It can miss issues a human auditor would find.
