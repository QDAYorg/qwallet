// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {IMLDSA44} from "../src/interfaces.sol";
import {MLDSA44Verifier} from "../src/mldsa/MLDSA44Verifier.sol";
import {QdayAccountFactory} from "../src/QdayAccountFactory.sol";

/// Deploys the Keccak helper, the ML-DSA-44 verifier and the account factory through the standard CREATE2
/// deployer (0x4e59b44847b379578588920cA78FbF26c0B4956C), so the addresses are the same on every chain.
/// Skips anything already there. Prints the addresses for packages/core/src/pq/account.ts QUANTUM_DEPLOYMENTS.
///
///   forge script script/Deploy.s.sol --rpc-url robinhood_testnet                 (dry run)
///   forge script script/Deploy.s.sol --rpc-url robinhood_testnet --broadcast --interactives 1
contract Deploy is Script {
    address internal constant CREATE2_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    address internal constant ENTRY_POINT_07 = 0x0000000071727De22E5E9d8BAf0edAc6f37da032;
    bytes32 internal constant SALT = keccak256("QDAY Wallet v1");

    function run() external {
        require(CREATE2_DEPLOYER.code.length > 0, "no CREATE2 deployer on this chain");
        require(ENTRY_POINT_07.code.length > 0, "no EntryPoint v0.7 on this chain");

        bytes memory helperRuntime = vm.parseBytes(string.concat("0x", vm.readFile("helpers/f1600_170.hex")));
        bytes memory helperInit = abi.encodePacked(hex"61", uint16(helperRuntime.length), hex"80600a5f395ff3", helperRuntime);
        bytes memory verifierInit = abi.encodePacked(type(MLDSA44Verifier).creationCode, abi.encode(_addr(helperInit)));
        address verifier = _addr(verifierInit);
        bytes memory factoryInit =
            abi.encodePacked(type(QdayAccountFactory).creationCode, abi.encode(ENTRY_POINT_07, IMLDSA44(verifier)));

        vm.startBroadcast();
        address helper = _deploy(helperInit);
        _deploy(verifierInit);
        address factory = _deploy(factoryInit);
        vm.stopBroadcast();

        console.log("chain", block.chainid);
        console.log("helper", helper);
        console.log("verifier", verifier);
        console.log("factory", factory);
        console.log("implementation", address(QdayAccountFactory(factory).implementation()));
    }

    function _addr(bytes memory init) internal pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), CREATE2_DEPLOYER, SALT, keccak256(init))))));
    }

    function _deploy(bytes memory init) internal returns (address a) {
        a = _addr(init);
        if (a.code.length > 0) return a;
        (bool ok,) = CREATE2_DEPLOYER.call(abi.encodePacked(SALT, init));
        require(ok && a.code.length > 0, "CREATE2 deploy failed");
    }
}
