# QWallet reliability: automated checks

This test suite looks for places where the wallet could get money wrong. It uses only local nodes and a faked network: no faucets, no public testnets, and no sends on mainnet. The tests do not change the app code.

## How to run

Run all commands from the repository root.

Everything (suites that need a local node skip themselves if the node is missing):

```
npx vitest run
```

Only the reliability checks:

```
npx vitest run packages/core/tests/reliability apps/extension/tests/background.faults.test.ts apps/android/tests/balances.faults.test.ts
```

A long fuzzing run with a different seed (20 times more cases):

```powershell
$env:QWALLET_FUZZ_SEED = "777"; $env:QWALLET_FUZZ_SCALE = "20"; npx vitest run packages/core/tests/reliability/fuzz
```

In bash, set the variables inline: `QWALLET_FUZZ_SEED=777 QWALLET_FUZZ_SCALE=20 npx vitest run packages/core/tests/reliability/fuzz`.

When fuzzing fails, it prints the seed and the input. To reproduce, set the same `QWALLET_FUZZ_SEED`.

## Local nodes

| Network | Program | Where it is looked up | If missing |
|---|---|---|---|
| EVM | `anvil` (Foundry) | PATH, `%USERPROFILE%\.foundry\bin`, `$env:QWALLET_ANVIL` | suite skipped |
| Solana | `solana-test-validator`, port 18899 | PATH, the Solana CLI install folder, `$env:QWALLET_SOLANA_TEST_VALIDATOR`; a node already running on 18899 is used as is | suite skipped |
| Bitcoin | `bitcoind -regtest` (Bitcoin Core 25+) | PATH, `C:\Program Files\Bitcoin\daemon`, `$env:QWALLET_BITCOIND` | suite skipped |

Nodes start hidden (no windows), each with its own temporary folder, and stop after the test. A skipped suite prints the reason in the test name and in the console (`SKIPPED: … not found`). The Solana and Bitcoin suites need their nodes installed to run.

## What is covered

The test files are in `packages/core/tests/reliability/` unless a different path is given.

| File | What it checks |
|---|---|
| `local-evm.test.ts` | Sending ETH and ERC-20 on anvil through `transferTx`, `analyzeEvm`, `signAndSendEvm` and `waitEvm`. Checks that the recipient gets exactly the amount, that the fee equals gasUsed times price and is not above the previewed fee, and that the remaining balance is exact. A transfer above the balance is blocked. Faults in front of the same node: no simulation, timeouts, garbage, a lying simulation, a lost reply to the send. |
| `local-solana.test.ts` | Sending SOL and SPL tokens (including creating the recipient account) on `solana-test-validator`. Checks the amount, that the fee equals the preview fee, rent, and refusal before signing when funds are short. |
| `local-bitcoin.test.ts` | Sending BTC on regtest through `extraPrepare`, `extraSend` and `extraStatus` (the node itself answers the Esplora requests). Checks outputs, change, fee equal to inputs minus outputs, fee rate, RBF, `max`, and double spend. |
| `recorded-tron.test.ts` | Tron on recorded java-tron replies. `tronPrepareTransfer` produces byte-for-byte the same transactions the Nile node built. Fees, recipient activation, the `multi.ts` path. Node lies and faults. |
| `recorded-ton.test.ts` | TON on recorded toncenter replies. Preparing and signing produce exactly the message published by Trust Wallet. Bounce, jetton, statuses, lies and faults. |
| `faults.test.ts` | RPC retries and timeouts, garbage instead of JSON, Solana balances. Solana simulation: failure, lies, Assign and SetAuthority. EVM without simulation. Esplora lies. Prices. |
| `fuzz-amounts.test.ts` | `parseUnits` and `formatUnits` from 0 to 2^256 and up to 30 decimal places: comma, spaces, garbage, extra decimals. Compared with viem and `formatBtc`. |
| `fuzz-addresses.test.ts` | `checkRecipient`: the address formats of all networks, the EIP-55 checksum, invisible characters and Cyrillic look-alikes, lookalike addresses with matching first 4 and last 4 characters, address poisoning. |
| `fuzz-codecs.test.ts` | `parseTransaction`, `decodeMessage` (legacy and v0), `resolveKeys`, `decodeTronRaw` and the address parsers on random and corrupted bytes. The only allowed outcome is a clear error, never a crash. |
| `restore-drill.test.ts` | One phrase gives the same addresses for wallets 1 to 3 on every network. Vectors come from public sets: BIP84, bip_utils, Trezor, BlueWallet, MetaMask, Foundry, Keystone; links with commit hashes are in the file. The second part restores through the vault from a carelessly typed phrase. |
| `apps/extension/tests/background.faults.test.ts` | The extension background script, driven through popup and site messages, with a stubbed `chrome.*`. Balances during network faults. Spies on the signing functions check that no failed check leads to anything signed or sent, and that a healthy control transfer is signed. |
| `apps/android/tests/balances.faults.test.ts` | Android `balances()`: a slow (over 6 s) or failed network keeps the previous coins. |

## Problems found

A test with `KNOWN BUG` or `KNOWN GAP` in its name used to pin the current (bad) behavior. All 11 problems below are fixed. The tests were inverted: they now check the fixed behavior, and a comment above each one starts with "Was KNOWN …".

| # | Problem (how it was found) | Where it shows | Severity |
|---|---|---|---|
| 1 | Extension: coins of a network that did not answer (timeout, 500, garbage) disappear from the list and from the cache. The result looks fresh but is too low. Android keeps the previous values in the same situation. | `background.faults` | medium |
| 2 | Extension, mainnet: one broken entry in the price reply (`coins.llama.fi`) breaks the whole balance refresh. Cause: `usdPrices` fails on `null`, and the background code awaits it without a `catch`. | `background.faults`, `faults` | medium |
| 3 | `usdPrices` lets negative and non-numeric prices through (`usdChanges24h` filters them out). | `faults` | low |
| 4 | Tron: a node error returned as HTTP 200 `{"Error": …}` on `getaccount` becomes a balance of 0 TRX, and Android caches it. Garbage in the `balance` field also gives 0. When preparing a transfer, the same error is reported as "wallet not activated". | `recorded-tron`, `balances.faults` | medium |
| 5 | A negative balance from a lying RPC is shown as is: Solana, TON, Tron. | `faults`, `recorded-ton`, `recorded-tron` | low |
| 6 | TON: a lookalike address whose visible 4 + 4 characters after `UQ` match gets only a warning, not a block as on other networks. The rule compares the raw form `0:<hex>`, where the end barely matches. | `fuzz-addresses` | medium |
| 7 | The Solana preview of a site transaction trusts a single RPC. A lying simulation shows the drain of all SOL as an incoming amount. Plain System transfers are not checked against a static instruction parse. Assign and SetAuthority are caught even without simulation. | `faults` | medium (needs a malicious RPC) |
| 8 | A lost reply to an EVM send: the transaction went out, but `signAndSendEvm` throws. Retrying sends a second transfer (proven on anvil). In the code, the extension and Android write no history entry in this case; sending your own SOL works the same way. Bitcoin, Tron and TON handle this correctly: resending the same bytes is safe. | `local-evm` | medium |
| 9 | EVM: extra decimals in the amount are rounded (`1.0000005` USDC sends 1.000001) instead of rejected, as in Solana, Tron and TON. | `fuzz-amounts` | low |
| 10 | EVM: the fee has no ceiling. An `eth_maxPriorityFeePerGas` inflated 1000 times is shown in the preview without a warning. Bitcoin and Tron have ceilings. | `local-evm` | low |
| 11 | TON: a reply without the `state` field makes an active wallet look "new" (deploy, seqno 0). The network would reject this; only the preview hint is wrong. | `recorded-ton` | low |

How each one is fixed:
1. The extension keeps the previous coins of a failed network in the list and in the cache, like Android.
2. The background code catches the price error; `usdPrices` no longer fails on `null`.
3. `usdPrices` accepts only finite positive prices.
4. Tron: `{"Error": …}` and garbage in `balance` give an error ("Tron node returned an error" or "invalid balance"), not 0. A new account (`{}`) is still "not activated".
5. A negative or fractional balance from the node is an error in Solana, TON and Tron.
6. TON: a lookalike is also compared by the visible UQ… and EQ… forms and is blocked.
7. Solana: for transactions made only of System, Compute Budget and Memo instructions, the SOL change is computed from the instructions. A mismatch with the simulation is a `sim-mismatch` block.
8. EVM: on a lost reply the transaction is looked up by hash and resent with the same bytes. If the node does not know it, the error is `EvmSendUnknownError` with the hash, a history entry and watching. For your own SOL and site requests in Solana, the signature is known and `confirmSol` resends the same bytes.
9. EVM: extra decimals in the amount are rejected (`transferTx` uses the strict `parseUnits`).
10. EVM: a `fee-high` warning if the priority fee is above 4 times the base fee and above 300 gwei, or if `maxFeePerGas` is above 3000 gwei.
11. TON: a reply without `state` is an error.

What holds up well:
- A simulation that failed, was unavailable or returned garbage always gives `block`, and confirmation refuses.
- Nothing was signed in any of the checked refusal scenarios.
- Dangerous instructions are caught without simulation: Assign, SetAuthority, unlimited approve, setApprovalForAll.
- Tron builds the same bytes as the node. TON signs exactly the message published by Trust Wallet.
- The parsers did not crash on tens of thousands of corrupted inputs.
- Restore addresses match all the public vectors that were found.

## What stays manual

1. **Address comparison in other wallets.** Import the test phrase `abandon … about` (for checking only, never with real funds) into each wallet below and compare the first three addresses with QWallet.
   - Phantom (Solana).
   - MetaMask (EVM, accounts 1 to 3).
   - Electrum: "BIP39 seed", native segwit `m/84'/0'/0'`.
   - TronLink.
   - TON: Trust Wallet, whose scheme QWallet follows. Tonkeeper may derive the address from a BIP39 phrase differently, so a mismatch with it is not necessarily a bug.
   - Repeat with your own real phrase, sending nothing.
2. **A mainnet canary, $1 to 5 per network.** Send to your own second wallet and back on Solana, Ethereum or an L2, Bitcoin, Tron and TON. In an explorer, compare the amount, fee and change with the preview, then check the status in history. Repeat after every major change to sending.
3. **An external audit** of keys, storage, signing and the handling of site requests. These tests do not replace an audit.
4. **Outside these tests:**
   - The APK is signed with the shared Expo debug key: a release key of your own is needed.
   - npm supply chain: run `npm audit` and review the `package-lock.json` changes before every dependency update.
