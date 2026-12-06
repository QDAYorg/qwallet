// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IMLDSA44} from "./interfaces.sol";
import {QdayAccount} from "./QdayAccount.sol";

/// @title QdayAccountFactory
/// @notice Two steps, because ERC-4337 bundlers allow only one CREATE2 (the account) inside a user operation:
///         1. deployBlob(prepared key) in an ordinary transaction, by anyone (about 4.1M gas, once per key);
///         2. createAccount(owner, blob, index) as the account's initCode in its first user operation.
///         The blob address is a CREATE2 hash of the blob bytes, and the account address a CREATE2 hash of
///         (owner, blob address, index), so a wallet can compute both offline and nobody can swap either key.
contract QdayAccountFactory {
    uint256 internal constant BLOB_SIZE = 20545;

    QdayAccount public immutable implementation;

    event BlobDeployed(address indexed blob);
    event AccountCreated(address indexed account, address indexed owner, address indexed pkBlob, uint256 index);

    error BadBlob();
    error DeployFailed();

    constructor(address entryPoint, IMLDSA44 verifier) {
        implementation = new QdayAccount(entryPoint, verifier);
    }

    // ------------------------------------------------------------------ key blobs

    /// Init code that deploys `blob` verbatim: PUSH2 len, DUP1, PUSH1 10, PUSH0, CODECOPY, PUSH0, RETURN.
    function blobInitCode(bytes memory blob) public pure returns (bytes memory) {
        return abi.encodePacked(hex"61", uint16(blob.length), hex"80600a5f395ff3", blob);
    }

    function blobAddress(bytes calldata blob) public view returns (address) {
        return _create2Address(bytes32(0), keccak256(blobInitCode(blob)));
    }

    function deployBlob(bytes calldata blob) external returns (address addr) {
        if (blob.length != BLOB_SIZE || blob[0] != 0x00) revert BadBlob();
        addr = blobAddress(blob);
        if (addr.code.length != 0) return addr;
        bytes memory init = blobInitCode(blob);
        address made;
        assembly ("memory-safe") {
            made := create2(0, add(init, 32), mload(init), 0)
        }
        if (made != addr || made.code.length != BLOB_SIZE) revert DeployFailed();
        emit BlobDeployed(addr);
    }

    // ------------------------------------------------------------------ accounts

    function getAddress(address owner, address pkBlob, uint256 index) public view returns (address) {
        return _create2Address(_salt(owner, pkBlob, index), keccak256(_cloneCode()));
    }

    function createAccount(address owner, address pkBlob, uint256 index) external returns (QdayAccount account) {
        address addr = getAddress(owner, pkBlob, index);
        if (addr.code.length != 0) return QdayAccount(payable(addr));
        bytes memory code = _cloneCode();
        bytes32 salt = _salt(owner, pkBlob, index);
        address made;
        assembly ("memory-safe") {
            made := create2(0, add(code, 32), mload(code), salt)
        }
        if (made != addr) revert DeployFailed();
        account = QdayAccount(payable(made));
        account.initialize(owner, pkBlob);
        emit AccountCreated(made, owner, pkBlob, index);
    }

    // ------------------------------------------------------------------ internals

    function _salt(address owner, address pkBlob, uint256 index) internal pure returns (bytes32) {
        return keccak256(abi.encode(owner, pkBlob, index));
    }

    /// EIP-1167 minimal proxy creation code pointing at `implementation`.
    function _cloneCode() internal view returns (bytes memory) {
        return abi.encodePacked(
            hex"3d602d80600a3d3981f3363d3d373d3d3d363d73", address(implementation), hex"5af43d82803e903d91602b57fd5bf3"
        );
    }

    function _create2Address(bytes32 salt, bytes32 initHash) internal view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, initHash)))));
    }
}
