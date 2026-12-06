// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {MLDSA44Verifier} from "../src/mldsa/MLDSA44Verifier.sol";

/// Used only through eth_call (no `to`) with state overrides for the helper and the key blob: proves a real
/// chain's EVM accepts a wallet-made signature and rejects a tampered one, without deploying anything.
contract Probe {
    constructor(address helper, address blob, bytes memory message, bytes memory sig) {
        MLDSA44Verifier v = new MLDSA44Verifier(helper);
        uint256 g = gasleft();
        bool ok = v.verify(blob, message, sig);
        g -= gasleft();
        sig[100] ^= 0x01;
        bool tampered = v.verify(blob, message, sig);
        assembly {
            mstore(0, ok)
            mstore(32, tampered)
            mstore(64, g)
            return(0, 96)
        }
    }
}
