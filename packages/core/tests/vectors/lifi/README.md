Answers of `https://li.quest/v1/quote`, recorded on 13.11.2026 (read-only, no transaction was sent), keyless.
`verificationStatusBreakdown` fields were removed; nothing else was changed.

- Sender `0xf153b67e34d0EaDaE057B41FA45082F353707CC1` and Solana receiver `HzdzUCKE8heNiqetCbfmKCojMzPos6N1KtUJSgMrWGig`
  are throwaway test addresses generated for these recordings (random keys, never funded, not kept).
- Routes: Arbitrum USDC→ETH, Base ETH→USDC, HyperEVM HYPE→USDC (same network); Arbitrum→Base USDC (Polymer),
  Base→Arbitrum ETH (LayerSwap), BNB→Polygon USDT (Across), Arbitrum USDC→Solana USDC (LI.FI Intents);
  Solana USDC→Base USDC (NEAR Intents, a Solana transaction the wallet refuses to sign).

Recorded on 14.11.2026 the same way (read-only, keyless, same throwaway addresses), for swaps from Solana:

- `quote-sol-arb-eth-near.json`: 0.5 SOL → Arbitrum ETH, NEAR Intents (plain transfer to a one-time deposit address).
- `quote-sol-base-usdc-relay.json`: 100 USDC → Base USDC, Relay (its depository program, one address lookup table).
- `quote-sol-base-usdc-layerswap.json`: 100 USDC → Base USDC, Layerswap (token transfer and a memo).
- `quote-sol-base-usdc-intents.json`: 100 USDC → Base USDC, LI.FI Intents (an order whose data names the receiver).
- `near-status-arb-eth.json`, `near-status-base-usdc.json`: NEAR Intents' own answer
  (`https://1click.chaindefuser.com/v0/status?depositAddress=…`) for the deposit addresses of the two NEAR quotes,
  `PENDING_DEPOSIT`, untouched (`quote-sol-base-usdc.json` is the earlier NEAR quote). Their order deadlines have
  passed; the tests move them forward.

Mayan, Allbridge, Glacis, Eco, Chainflip, Garden, GasZip and Smart Deposits gave no route for these pairs on that day.
