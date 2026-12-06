# QWallet contracts

Hybrid post-quantum ERC-4337 account for Robinhood Chain.

Every user operation needs two signatures over the EntryPoint `userOpHash`:
a secp256k1 ECDSA signature from `owner` and an ML-DSA-44 (FIPS 204) signature
from the key whose prepared blob lives at `pkBlob`. There is no path that
moves funds or changes keys with only one of them.

| Contract | What |
|---|---|
| `src/QdayAccount.sol` | the account (EntryPoint v0.7, EIP-1167 clone target) |
| `src/QdayAccountFactory.sol` | deploys the key blob and the account with CREATE2 |
| `src/mldsa/*` | Fireblocks `evm-ml-dsa-verifier` (MIT, unaudited), commit `cca262b` |
| `helpers/f1600_170.hex` | the Keccak-f[1600] helper runtime the verifier binds by code hash |

Nothing here is audited. Do not hold real money in these accounts before an audit.

```powershell
forge test
```
