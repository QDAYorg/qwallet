// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Base} from "./Base.sol";
import {PackedUserOperation} from "../src/interfaces.sol";
import {QdayAccount} from "../src/QdayAccount.sol";
import {QdayAccountFactory} from "../src/QdayAccountFactory.sol";

interface IEntryPoint07 {
    function handleOps(PackedUserOperation[] calldata ops, address payable beneficiary) external;
    function getUserOpHash(PackedUserOperation calldata op) external view returns (bytes32);
    function getNonce(address sender, uint192 key) external view returns (uint256);
    error FailedOp(uint256 opIndex, string reason);
}

/// The real EntryPoint v0.7 on a fork of Robinhood Chain testnet (46630).
/// Runs only with QDAY_FORK=1 (needs the network): `$env:QDAY_FORK = "1"; forge test --mc EntryPointFork -vv`
contract EntryPointForkTest is Base {
    IEntryPoint07 internal constant EP = IEntryPoint07(0x0000000071727De22E5E9d8BAf0edAc6f37da032);
    bool internal on;
    address internal constant RCPT = address(uint160(uint256(keccak256("qday fork recipient"))));

    function setUp() public {
        on = vm.envOr("QDAY_FORK", uint256(0)) == 1;
        if (!on) return;
        vm.createSelectFork("robinhood_testnet");
        _loadFixture();
        _deployCore(address(EP));
        factory.deployBlob(blob); // the separate "publish key" transaction
        vm.deal(fxAccount, 1 ether);
    }

    function _op(bytes memory initCode, bytes memory callData) internal view returns (PackedUserOperation memory op) {
        op.sender = fxAccount;
        op.nonce = EP.getNonce(fxAccount, 0);
        op.initCode = initCode;
        op.callData = callData;
        op.accountGasLimits = bytes32((uint256(2_500_000) << 128) | 200_000); // verification | call
        op.preVerificationGas = 100_000;
        op.gasFees = bytes32((uint256(0.01 gwei) << 128) | 0.1 gwei); // priority | max
    }

    function _handle(PackedUserOperation memory op) internal {
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        EP.handleOps(ops, payable(address(0xB0B)));
    }

    function test_first_op_deploys_and_sends() public {
        if (!on) return;
        bytes memory init = abi.encodePacked(address(factory), abi.encodeCall(QdayAccountFactory.createAccount, (owner, fxBlobAddress, 0)));
        PackedUserOperation memory op = _op(init, abi.encodeCall(QdayAccount.execute, (RCPT, 0.1 ether, "")));
        op.signature = _sign(EP.getUserOpHash(op), "both");
        uint256 g = gasleft();
        _handle(op);
        emit log_named_uint("first op (deploy + send) gas", g - gasleft());
        assertEq(RCPT.balance, 0.1 ether);
        assertEq(fxAccount.code.length > 0, true);

        op = _op("", abi.encodeCall(QdayAccount.execute, (RCPT, 0.2 ether, "")));
        op.signature = _sign(EP.getUserOpHash(op), "both");
        g = gasleft();
        _handle(op);
        emit log_named_uint("next op gas", g - gasleft());
        assertEq(RCPT.balance, 0.3 ether);
    }

    function test_ecdsa_only_op_is_rejected_by_the_entry_point() public {
        if (!on) return;
        bytes memory init = abi.encodePacked(address(factory), abi.encodeCall(QdayAccountFactory.createAccount, (owner, fxBlobAddress, 0)));
        PackedUserOperation memory op = _op(init, abi.encodeCall(QdayAccount.execute, (RCPT, 0.1 ether, "")));
        op.signature = _sign(EP.getUserOpHash(op), "ecdsa-only");
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint07.FailedOp.selector, 0, "AA24 signature error"));
        _handle(op);
        assertEq(RCPT.balance, 0);
    }
}
