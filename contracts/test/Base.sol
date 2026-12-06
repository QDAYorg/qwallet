// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {IMLDSA44} from "../src/interfaces.sol";
import {MLDSA44Verifier} from "../src/mldsa/MLDSA44Verifier.sol";
import {QdayAccountFactory} from "../src/QdayAccountFactory.sol";

/// Shared setup: the Keccak helper, the verifier and the factory, plus the test keys of the public
/// "abandon ... about" phrase written by packages/core/tests/pq.test.ts (QDAY_WRITE_FIXTURES=1).
abstract contract Base is Test {
    string internal fx;
    address internal owner;
    bytes internal blob;
    address internal factoryAt;
    address internal fxBlobAddress;
    address internal fxAccount;
    bytes32 internal fxDigest;
    bytes internal fxSignature;

    address internal helper;
    MLDSA44Verifier internal verifier;
    QdayAccountFactory internal factory;

    function _loadFixture() internal {
        fx = vm.readFile("test/fixtures/abandon.json");
        owner = vm.parseJsonAddress(fx, ".owner");
        blob = vm.parseJsonBytes(fx, ".blob");
        factoryAt = vm.parseJsonAddress(fx, ".factory");
        fxBlobAddress = vm.parseJsonAddress(fx, ".blobAddress");
        fxAccount = vm.parseJsonAddress(fx, ".account");
        fxDigest = vm.parseJsonBytes32(fx, ".digest");
        fxSignature = vm.parseJsonBytes(fx, ".signature");
    }

    function _deployCore(address entryPoint) internal {
        bytes memory runtime = vm.parseBytes(string.concat("0x", vm.readFile("helpers/f1600_170.hex")));
        helper = address(0xF1600);
        vm.etch(helper, runtime);
        verifier = new MLDSA44Verifier(helper);
        vm.setNonce(factoryAt, 1); // a freshly deployed contract starts at nonce 1 on a real chain (EIP-161)
        deployCodeTo("QdayAccountFactory.sol:QdayAccountFactory", abi.encode(entryPoint, IMLDSA44(address(verifier))), factoryAt);
        factory = QdayAccountFactory(factoryAt);
    }

    /// Signature from the test keys through `node script/pq-sign.mjs` (mode: both | ecdsa-only | mldsa-only).
    function _sign(bytes32 digest, string memory mode) internal returns (bytes memory) {
        string[] memory cmd = new string[](4);
        cmd[0] = "node";
        cmd[1] = "script/pq-sign.mjs";
        cmd[2] = vm.toString(digest);
        cmd[3] = mode;
        return vm.ffi(cmd);
    }
}
