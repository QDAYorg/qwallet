# Security policy

QWallet holds people's recovery phrases and keys. If you find a way to take funds, sign something the user did not approve, or read a secret, please tell us privately first.

## How to report

1. Preferred: GitHub private vulnerability reporting, the **Report a vulnerability** button on this repository's Security tab.
2. Or email **qdaynft@proton.me** with `SECURITY` in the subject (`URGENT` if funds are at risk now).

Please do not open a public issue for a vulnerability. Include the affected component, the steps or a test that reproduces it, and what an attacker gains. A failing test in the style of `apps/extension/tests/zz.hack.test.ts` (vitest) or `contracts/test` (forge) is the most useful form.

We aim to reply within 72 hours and to agree on a disclosure date with you once a fix is ready.

## Scope

| In scope | Notes |
|---|---|
| `packages/core` | keys, vault, derivation, transaction analysis, phishing checks, `pq/` |
| `apps/extension` | background worker, provider injected into pages, approval windows |
| `apps/android` | Keystore and biometrics, dApp browser bridge, in-app updates |
| `contracts` | `QdayAccount`, `QdayAccountFactory` |

Out of scope: the vendored ML-DSA verifier in `contracts/src/mldsa` (report upstream to [fireblocks-labs/evm-ml-dsa-verifier](https://github.com/fireblocks-labs/evm-ml-dsa-verifier), and tell us too), third-party RPCs, bundlers and APIs, and attacks that need an unlocked phone or computer in the attacker's hands.

## Bounty

There is no paid bug bounty yet. Reporters are credited in the release notes and in `audits/` unless they prefer not to be.
