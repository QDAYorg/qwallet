// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

// Properties an attacker would try to break: the pair is bound to the account, a signature cannot be
// replayed onto an account with another owner, and a failing batch is all-or-nothing.
import {Base} from "./Base.sol";
import {PackedUserOperation} from "../src/interfaces.sol";
import {QdayAccount} from "../src/QdayAccount.sol";

contract QdayAccountGuardTest is Base {
    address internal constant EP = address(0xE470);
    QdayAccount internal account;

    function setUp() public {
        _loadFixture();
        _deployCore(EP);
        factory.deployBlob(blob);
        account = factory.createAccount(owner, fxBlobAddress, 0);
    }

    function _validate(QdayAccount a, bytes32 hash, bytes memory sig) internal returns (uint256) {
        PackedUserOperation memory op;
        op.sender = address(a);
        op.signature = sig;
        vm.prank(EP);
        return a.validateUserOp(op, hash, 0);
    }

    /// The same signature is not valid on an account initialized with a different ECDSA owner: the ML-DSA half is
    /// fine there, so this proves the two halves are checked together against this account's key pair.
    function test_cross_account_replay_is_refused() public {
        QdayAccount other = factory.createAccount(address(0xA11CE), fxBlobAddress, 0);
        assertEq(address(other).code.length, 45);
        assertEq(_validate(account, fxDigest, fxSignature), 0);
        assertEq(_validate(other, fxDigest, fxSignature), 1);
    }

    /// Two accounts made from the SAME (owner, blob) pair do share a valid signature — the bound is the key pair,
    /// not the address, which is correct because the address is derived from the pair.
    function test_same_key_pair_account_accepts_the_same_signature() public {
        QdayAccount twin = factory.createAccount(owner, fxBlobAddress, 1);
        assertEq(_validate(twin, fxDigest, fxSignature), 0);
    }

    /// An ERC-1271 signature and a user-operation signature are different digests, so neither stands in for the other.
    function test_erc1271_and_userop_signatures_do_not_cross() public {
        bytes32 h = keccak256("site");
        bytes memory forSite = _sign(account.erc1271Digest(h), "both");
        assertEq(account.isValidSignature(h, forSite), bytes4(0x1626ba7e));
        assertEq(_validate(account, h, forSite), 1);
    }

    /// A batch runs through executeBatch as one unit: a later call that cannot be paid reverts the whole batch.
    function test_batch_is_all_or_nothing() public {
        vm.deal(address(account), 1 ether);
        QdayAccount.Call[] memory calls = new QdayAccount.Call[](2);
        calls[0] = QdayAccount.Call(address(0xBEEF), 0.5 ether, "");
        calls[1] = QdayAccount.Call(address(0xCAFE), 2 ether, ""); // more than is left
        vm.prank(EP);
        vm.expectRevert();
        account.executeBatch(calls);
        assertEq(address(0xBEEF).balance, 0, "the first call must be rolled back");
    }

    /// Nothing can be executed, and no key can be set, outside the EntryPoint or a self-call.
    function test_execute_and_set_keys_are_gated() public {
        vm.deal(address(account), 1 ether);
        vm.prank(address(0xBAD));
        vm.expectRevert(QdayAccount.NotEntryPoint.selector);
        account.execute(address(0xBEEF), 1, "");

        vm.prank(address(0xBAD));
        vm.expectRevert(QdayAccount.NotSelf.selector);
        account.setKeys(address(0xA11CE), fxBlobAddress);

        assertEq(account.owner(), owner);
        assertEq(address(account).balance, 1 ether);
    }
}
