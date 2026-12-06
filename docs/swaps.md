# Swaps and cross-chain bridges

## What works

- Solana to Solana: Jupiter.
- Swaps inside one EVM network through LI.FI: Ethereum, Base, Arbitrum, Optimism, Polygon, BNB Chain, HyperEVM.
- Bridges: from these networks to any of them, to Avalanche and to Solana.
- Mainnet only.
- Swaps from Avalanche are not signed: its nodes do not support `eth_simulateV1`, and the wallet does not sign a foreign transaction without a simulation.
- From Solana to these EVM networks and to Avalanche: through LI.FI. The recipient can only be the wallet's own EVM address (see "From Solana").

## How it is built

Core (`packages/core/src/evm/`):

- `lifi.ts`: the LI.FI client. It handles quotes, bridge status, token search and checks.
  - No key is needed. An optional `lifiKey` setting is sent in the `x-lifi-api-key` header.
- `swapflow.ts`: the swap step:
  1. A fresh quote and its checks.
  2. An approval, if the allowance is too low.
  3. Otherwise the swap itself: the `analyzeEvm` simulation and a comparison with the quote.
  - It also holds the bridge status for history and the `watchBridges` polling.
- `swapTokens.ts`: networks, constants and token keys. It has no viem dependency, so the popup loads it cheaply.
- `swapList.ts`: the main tokens of each network, taken from the LI.FI list. It loads only together with the swap screen.
- `lifiSolana.ts`: the Solana source flow (see "From Solana").

Apps:

- Extension:
  - `apps/extension/src/evmswap.ts`: the background part.
  - `apps/extension/src/popup/EvmSwap.tsx`: the screen, loaded lazily.
  - `apps/extension/src/popup/swapLinks.tsx`: the bridge row in history.
- Android:
  - `apps/android/src/evmswap-flow.ts`: the logic.
  - `apps/android/src/evmswap.tsx`: the screens.
- The swap is wired into the main app files (`apps/extension/src/popup/App.tsx`, `apps/extension/src/background.ts`, `apps/android/App.tsx`) with only a few lines.

## Checks before signing

Everything below is a block, not a warning.

1. The quote matches the request:
   - networks;
   - both tokens;
   - amount;
   - sender and recipient;
   - slippage not above the chosen value;
   - minimum not above the expected amount.
2. The transaction goes to the LI.FI contract (Diamond), pinned in the code per network:
   - `0x1231…4EaE`;
   - HyperEVM has its own, `0x0a07…ce1A`.
   - The approval is requested for the same contract.
   - `value` equals the amount when the network coin is sent, and zero for a token. Only the fees that LI.FI itself marks as paid on top are added.
3. The calldata is parsed:
   - **Swap in one network.** `transactionId` matches the quote. The recipient is this wallet. The minimum is not below the quote.
   - **Bridge.** In `BridgeData`, the recipient is this wallet, the destination network is the chosen one, and there is no call on the destination side.
   - **Bridge to Solana.** The wallet's Solana address must appear in the calldata as a 32-byte word.
4. The simulation matches the quote:
   - only the token being sent leaves, and not more than the quote;
   - in a same-network swap, at least the minimum arrives.

How routes are requested:

- LI.FI is asked for routes without a call on the receiving side (`allowDestinationCall=false`), because such a call cannot be checked from here.
- If a bridge to Solana does not put the recipient address into the transaction (Relay does this), the quote is requested again without that bridge. This is done at most twice.

Approval and signing:

- The approval is a separate step, for exactly the swap amount and never unlimited.
- USDT on Ethereum is reset to 0 first.
- This is a transaction the wallet builds itself, so it is marked `expect: []`, like the wallet's own transfers. The spending right is still read from the calldata.
- In the extension, the password is requested as for any spending right. On Android, signing uses the fingerprint.

Quote lifetime:

- A swap preview lives for 45 s.
- 1.5 s before it ends, the screen takes a new one from the queue, but only if nobody is signing it at that moment, and shows the new quote with the note "Quote updated".
- After four refreshes the screen returns the user to the form.

## From Solana

Code: `packages/core/src/evm/lifiSolana.ts`, and `planSolSwap` and `sendSolSwap` in `swapflow.ts`.

What LI.FI sends (verified by reading the API):
- one unsigned Solana v0 transaction in base64 (`transactionRequest.data`, with no `to` field);
- one empty signature slot: this wallet is the payer and the only signer;
- the LI.FI blockhash. Before signing, the wallet replaces it with a fresh one: there is no other signer, and the other bytes do not change.

Four bridges answered:

| Bridge | What is in the transaction | Recipient on EVM |
|---|---|---|
| NEAR Intents | a transfer to a one-time deposit address | checked with NEAR: `1click.chaindefuser.com/v0/status?depositAddress=` |
| LI.FI Intents | an order of the `LiFiRp8…` program | in the order data: network, token, amount, address in a row |
| Relay | a deposit into the `99vQ…` program with an order number | not visible: the bridge's promise |
| Layerswap | a transfer to a deposit address and a memo | not visible: the bridge's promise |

Every transaction also has:
- a LI.FI fee as a transfer to its wallet `34FK…` (or to its token account);
- the LI.FI program `3i5J…`, which only reads Clock and its own account.

Mayan, Allbridge, Glacis, Eco, Chainflip, Garden and GasZip returned no route.

All checks are blocks, except where noted:
1. The quote matches the request. The rules are the same as above, but the sender is the Solana address and the recipient is the wallet's own EVM address.
2. The transaction:
   - can be parsed;
   - has one signer, which is this wallet, and its signature is still empty;
   - has no durable nonce;
   - uses only programs from `LIFI_SOL_PROGRAMS`: Compute Budget, System, Token, Token-2022, ATA, Memo, LI.FI, LI.FI Intents, Relay. A new bridge with a new program is blocked until it is reviewed and added.
3. The recipient:
   - LI.FI Intents: the address in the order;
   - NEAR Intents: the NEAR reply must show the same deposit address, the recipient must be the wallet's own address, `recipientType` must be `DESTINATION_CHAIN`, the refund must go to this Solana wallet, `amountIn` must equal the deposit, `minAmountOut` must not be below the quote minimum, and the deadline must not have passed. An address unknown to NEAR is a block. If NEAR does not answer, it is a warning;
   - Relay and Layerswap: a warning, "the bridge promises".
4. The `analyzeSolana` simulation:
   - of the tokens, only the one being sent leaves, and not more than the quote;
   - SOL leaves only as the amount (for a SOL swap), fees on top, and rent for new accounts up to 0.005 SOL (`SOL_RENT_CAP`); the network fee is counted separately;
   - Approve or a delegate is a block;
   - all the usual `analyzeSolana` rules apply as well.

Preview:
- the simulated changes and the network fee in SOL;
- "You receive on …" with the note "bridge promise";
- minimum, slippage, bridge and time;
- "Recipient: this wallet 0x…" and how it was verified;
- route fee and programs.

Signing:
- in the extension, the password follows the Solana limits;
- on Android, the fingerprint;
- sending goes through `sendSolKnown`, and confirmation through `confirmSol` with the `lastValidBlockHeight` of the fresh blockhash.

History entry (`chain: 'solana'`, field `bridge`):
- "in transit" until LI.FI `/status` for the Solana signature answers `DONE` or `FAILED`;
- if the Solana transaction failed or the blockhash expired, the entry is closed at once.

## History

- A swap entry has two logos.
- A bridge transfer stays "in transit" until LI.FI answers `DONE` or `FAILED`.
- Polling runs every 10 s:
  - in the extension, on every balance refresh;
  - on Android, when the swap screen or history is opened.
- When the bridge sends the funds, a "received on …" link appears in the row.

## Tests

Offline, on recorded LI.FI replies from `packages/core/tests/vectors/lifi`:

- `packages/core/tests/lifi.test.ts`;
- `packages/core/tests/lifi-flow.test.ts`;
- `apps/extension/tests/evmswap.test.ts`: runs the real `background.ts` through messages;
- `apps/android/tests/evmswap.test.ts`;
- `packages/core/tests/lifi-solana.test.ts`: the Solana source flow: four bridges, NEAR replies, forgeries, simulation, fresh blockhash.

A live read-only check covered 13 routes. All passed the checks, after two additions: forbidding the call on the receiving side, and the retry without Relay.

## Open items

- From Solana: for Relay and Layerswap the recipient is only the bridge's promise. It could be verified through their APIs if they expose the order before the deposit.
- From Solana: no real bridge transfer has been sent. There are only recorded replies and a fake node.
- The old `Swap` and `TokenSearch` components in `apps/extension/src/popup/App.tsx` and `apps/android/App.tsx` are no longer used by the new swap flow and can be removed.
- No real swap transaction has been sent. Sending the approval was checked only against a fake node.
