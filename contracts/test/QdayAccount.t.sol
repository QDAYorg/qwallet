// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Base} from "./Base.sol";
import {PackedUserOperation} from "../src/interfaces.sol";
import {QdayAccount} from "../src/QdayAccount.sol";
import {QdayAccountFactory} from "../src/QdayAccountFactory.sol";

contract QdayAccountTest is Base {
    address internal constant EP = address(0xE470);
    QdayAccount internal account;

    function setUp() public {
        _loadFixture();
        _deployCore(EP);
        factory.deployBlob(blob);
        account = factory.createAccount(owner, fxBlobAddress, 0);
    }

    function _op(bytes memory sig) internal view returns (PackedUserOperation memory op) {
        op.sender = address(account);
        op.signature = sig;
    }

    function _validate(bytes32 hash, bytes memory sig) internal returns (uint256) {
        vm.prank(EP);
        return account.validateUserOp(_op(sig), hash, 0);
    }

    // ---------------------------------------------------------------- addresses

    function test_addresses_match_the_wallet_math() public view {
        assertEq(factory.blobAddress(blob), fxBlobAddress, "blob address");
        assertEq(address(account), fxAccount, "account address");
        assertEq(factory.getAddress(owner, fxBlobAddress, 0), fxAccount);
        assertEq(fxBlobAddress.code.length, 20545);
        assertEq(keccak256(fxBlobAddress.code), keccak256(blob));
        assertEq(account.owner(), owner);
        assertEq(account.pkBlob(), fxBlobAddress);
    }

    function test_factory_is_idempotent() public {
        assertEq(factory.deployBlob(blob), fxBlobAddress);
        assertEq(address(factory.createAccount(owner, fxBlobAddress, 0)), fxAccount);
    }

    function test_factory_refuses_bad_blobs() public {
        vm.expectRevert(QdayAccountFactory.BadBlob.selector);
        factory.deployBlob(new bytes(20544));
        bytes memory b = blob;
        b[0] = 0xef;
        vm.expectRevert(QdayAccountFactory.BadBlob.selector);
        factory.deployBlob(b);
    }

    function test_account_needs_a_published_key() public {
        vm.expectRevert(QdayAccount.BadKeys.selector);
        factory.createAccount(owner, address(0xdead), 1);
    }

    // ---------------------------------------------------------------- signatures

    function test_both_signatures_validate() public {
        assertEq(_validate(fxDigest, fxSignature), 0);
    }

    function test_live_signatures_validate() public {
        bytes32 h = keccak256("live");
        assertEq(_validate(h, _sign(h, "both")), 0);
    }

    function test_ecdsa_alone_is_refused() public {
        bytes32 h = keccak256("x");
        assertEq(_validate(h, _sign(h, "ecdsa-only")), 1);
        // and with the ML-DSA half zeroed out
        bytes memory s = _sign(h, "both");
        for (uint256 i = 65; i < s.length; ++i) s[i] = 0;
        assertEq(_validate(h, s), 1);
        // and with the ML-DSA half missing
        bytes memory short = new bytes(65);
        for (uint256 i = 0; i < 65; ++i) short[i] = s[i];
        assertEq(_validate(h, short), 1);
    }

    function test_mldsa_alone_is_refused() public {
        bytes32 h = keccak256("y");
        assertEq(_validate(h, _sign(h, "mldsa-only")), 1);
        bytes memory s = _sign(h, "both");
        for (uint256 i = 0; i < 65; ++i) s[i] = 0;
        assertEq(_validate(h, s), 1);
    }

    function test_signature_for_another_digest_is_refused() public {
        assertEq(_validate(keccak256("other"), fxSignature), 1);
    }

    function test_malleable_ecdsa_twin_is_refused() public {
        bytes memory s = fxSignature;
        uint256 n = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
        uint256 sv;
        assembly { sv := mload(add(s, 64)) }
        uint256 twin = n - sv;
        assembly { mstore(add(s, 64), twin) }
        s[64] = s[64] == bytes1(uint8(27)) ? bytes1(uint8(28)) : bytes1(uint8(27));
        assertEq(_validate(fxDigest, s), 1);
    }

    function test_only_the_entry_point_validates() public {
        vm.expectRevert(QdayAccount.NotEntryPoint.selector);
        account.validateUserOp(_op(fxSignature), fxDigest, 0);
    }

    function test_validation_pays_the_prefund() public {
        vm.deal(address(account), 1 ether);
        vm.prank(EP);
        account.validateUserOp(_op(fxSignature), fxDigest, 0.1 ether);
        assertEq(EP.balance, 0.1 ether);
    }

    // ---------------------------------------------------------------- no ECDSA-only path

    function test_owner_key_alone_cannot_move_funds() public {
        vm.deal(address(account), 1 ether);
        vm.startPrank(owner);
        vm.expectRevert(QdayAccount.NotEntryPoint.selector);
        account.execute(owner, 1 ether, "");
        QdayAccount.Call[] memory calls = new QdayAccount.Call[](1);
        calls[0] = QdayAccount.Call(owner, 1 ether, "");
        vm.expectRevert(QdayAccount.NotEntryPoint.selector);
        account.executeBatch(calls);
        vm.expectRevert(QdayAccount.NotSelf.selector);
        account.setKeys(owner, fxBlobAddress);
        vm.expectRevert(QdayAccount.NotFactory.selector);
        account.initialize(owner, fxBlobAddress);
        vm.stopPrank();
        assertEq(address(account).balance, 1 ether);
    }

    function test_cannot_be_initialized_twice() public {
        vm.prank(address(factory));
        vm.expectRevert(QdayAccount.AlreadyInitialized.selector);
        account.initialize(address(1), fxBlobAddress);
        QdayAccount impl = factory.implementation();
        vm.prank(address(factory));
        vm.expectRevert(QdayAccount.AlreadyInitialized.selector);
        impl.initialize(address(1), fxBlobAddress);
    }

    function test_entry_point_executes_and_keys_rotate_only_through_self() public {
        vm.deal(address(account), 1 ether);
        vm.prank(EP);
        account.execute(address(0xBEEF), 0.25 ether, "");
        assertEq(address(0xBEEF).balance, 0.25 ether);

        vm.prank(EP);
        account.execute(address(account), 0, abi.encodeCall(QdayAccount.setKeys, (address(0xA11CE), fxBlobAddress)));
        assertEq(account.owner(), address(0xA11CE));
        // the old pair no longer signs
        assertEq(_validate(fxDigest, fxSignature), 1);
    }

    function test_rotation_needs_a_real_blob() public {
        vm.prank(EP);
        vm.expectRevert(); // CallFailed(BadKeys)
        account.execute(address(account), 0, abi.encodeCall(QdayAccount.setKeys, (owner, address(0xdead))));
    }

    // ---------------------------------------------------------------- ERC-1271

    function test_erc1271_needs_both_and_is_bound_to_the_account() public {
        bytes32 h = keccak256("site message");
        bytes32 d = account.erc1271Digest(h);
        assertEq(account.isValidSignature(h, _sign(d, "both")), bytes4(0x1626ba7e));
        assertEq(account.isValidSignature(h, _sign(d, "ecdsa-only")), bytes4(0xffffffff));
        // a raw signature over h itself (what a user operation would carry) does not pass as ERC-1271
        assertEq(account.isValidSignature(h, _sign(h, "both")), bytes4(0xffffffff));
    }

    // ---------------------------------------------------------------- gas

    function test_gas_validation() public {
        vm.prank(EP);
        uint256 g = gasleft();
        account.validateUserOp(_op(fxSignature), fxDigest, 0);
        emit log_named_uint("validateUserOp gas", g - gasleft());
    }

    function test_receives_eth_and_nfts() public {
        (bool ok,) = address(account).call{value: 1}("");
        assertTrue(ok);
        assertEq(account.onERC721Received(address(0), address(0), 0, ""), bytes4(0x150b7a02));
        assertTrue(account.supportsInterface(0x150b7a02));
    }
}
