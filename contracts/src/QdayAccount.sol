// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IAccount, IMLDSA44, PackedUserOperation} from "./interfaces.sol";

/// @title QdayAccount: a hybrid post-quantum ERC-4337 account (EntryPoint v0.7)
/// @notice Every action needs BOTH an ECDSA signature from `owner` and an ML-DSA-44 signature from the key
///         prepared into the blob at `pkBlob`. There is no ECDSA-only path: no owner call, no recovery,
///         no upgrade. Key rotation is itself an action and so needs both signatures.
/// @dev    Deployed once as the implementation; accounts are EIP-1167 clones made by QdayAccountFactory.
///         UNAUDITED. The ML-DSA verifier (src/mldsa) is unaudited research code too.
contract QdayAccount is IAccount {
    /// ECDSA (r, s, v) followed by the 2,420-byte FIPS 204 ML-DSA-44 signature.
    uint256 internal constant ECDSA_LEN = 65;
    uint256 internal constant MLDSA_LEN = 2420;
    uint256 internal constant SIG_LEN = ECDSA_LEN + MLDSA_LEN;
    /// Deployed size of a prepared key blob (0x00 prefix + 20,544 payload bytes), see src/mldsa/MLDSA44Verifier.sol.
    uint256 internal constant BLOB_SIZE = 20545;
    uint256 internal constant SECP256K1_HALF_N = 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;
    uint256 internal constant SIG_VALIDATION_FAILED = 1;
    bytes4 internal constant ERC1271_MAGIC = 0x1626ba7e;
    /// ERC-1271 hashes are wrapped with this, the chain and the account before signing, so a signature made for
    /// a site can never double as a user operation signature or be replayed on another account or chain.
    bytes32 internal constant ERC1271_DOMAIN = keccak256("QdayAccount.ERC1271.v1");

    address public immutable entryPoint;
    IMLDSA44 public immutable verifier;
    address public immutable factory;

    address public owner;
    address public pkBlob;
    bool private initialized;

    event KeysSet(address indexed owner, address indexed pkBlob);

    error NotEntryPoint();
    error NotSelf();
    error NotFactory();
    error AlreadyInitialized();
    error BadKeys();
    error CallFailed(uint256 index, bytes reason);

    struct Call {
        address to;
        uint256 value;
        bytes data;
    }

    constructor(address entryPoint_, IMLDSA44 verifier_) {
        entryPoint = entryPoint_;
        verifier = verifier_;
        factory = msg.sender;
        initialized = true; // the implementation itself can never be claimed
    }

    function initialize(address owner_, address pkBlob_) external {
        if (msg.sender != factory) revert NotFactory();
        if (initialized) revert AlreadyInitialized();
        initialized = true;
        _setKeys(owner_, pkBlob_);
    }

    // ------------------------------------------------------------------ ERC-4337

    function validateUserOp(PackedUserOperation calldata userOp, bytes32 userOpHash, uint256 missingAccountFunds)
        external
        returns (uint256 validationData)
    {
        if (msg.sender != entryPoint) revert NotEntryPoint();
        validationData = _bothSigned(userOpHash, userOp.signature) ? 0 : SIG_VALIDATION_FAILED;
        if (missingAccountFunds != 0) {
            // The EntryPoint checks the deposit itself; a failed send just fails validation there.
            (bool ok,) = payable(msg.sender).call{value: missingAccountFunds}("");
            (ok);
        }
    }

    function execute(address to, uint256 value, bytes calldata data) external {
        _onlyEntryPointOrSelf();
        _call(0, to, value, data);
    }

    function executeBatch(Call[] calldata calls) external {
        _onlyEntryPointOrSelf();
        for (uint256 i = 0; i < calls.length; ++i) {
            _call(i, calls[i].to, calls[i].value, calls[i].data);
        }
    }

    /// Replace both keys at once. Only reachable through execute, so the old pair signs the change.
    function setKeys(address owner_, address pkBlob_) external {
        if (msg.sender != address(this)) revert NotSelf();
        _setKeys(owner_, pkBlob_);
    }

    // ------------------------------------------------------------------ ERC-1271

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        return _bothSigned(erc1271Digest(hash), signature) ? ERC1271_MAGIC : bytes4(0xffffffff);
    }

    /// What the two keys actually sign for an ERC-1271 check of `hash`.
    function erc1271Digest(bytes32 hash) public view returns (bytes32) {
        return keccak256(abi.encode(ERC1271_DOMAIN, block.chainid, address(this), hash));
    }

    // ------------------------------------------------------------------ receiving

    receive() external payable {}

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC721Received.selector;
    }

    function onERC1155Received(address, address, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC1155Received.selector;
    }

    function onERC1155BatchReceived(address, address, uint256[] calldata, uint256[] calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        return this.onERC1155BatchReceived.selector;
    }

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == 0x01ffc9a7 // ERC-165
            || id == 0x150b7a02 // ERC-721 receiver
            || id == 0x4e2312e0; // ERC-1155 receiver
    }

    // ------------------------------------------------------------------ internals

    /// True only if `sig` is ECDSA(owner) || ML-DSA-44(pkBlob) over the same 32-byte digest.
    /// Both checks always run (no short-circuit), so a well-formed stub signature costs the same gas as a real
    /// one and bundler gas estimates hold.
    function _bothSigned(bytes32 digest, bytes calldata sig) internal view returns (bool) {
        if (sig.length != SIG_LEN) return false;
        bool pq = verifier.verify(pkBlob, abi.encodePacked(digest), sig[ECDSA_LEN:]);
        address signer = _ecdsaSigner(digest, sig[:ECDSA_LEN]);
        return pq && signer == owner && signer != address(0);
    }

    function _ecdsaSigner(bytes32 digest, bytes calldata sig) internal pure returns (address) {
        bytes32 r = bytes32(sig[0:32]);
        bytes32 s = bytes32(sig[32:64]);
        uint8 v = uint8(sig[64]);
        if (v < 27) v += 27;
        if (v != 27 && v != 28) return address(0);
        if (uint256(s) > SECP256K1_HALF_N) return address(0); // no malleable twins
        return ecrecover(digest, v, r, s);
    }

    function _setKeys(address owner_, address pkBlob_) internal {
        if (owner_ == address(0) || pkBlob_.code.length != BLOB_SIZE) revert BadKeys();
        owner = owner_;
        pkBlob = pkBlob_;
        emit KeysSet(owner_, pkBlob_);
    }

    function _onlyEntryPointOrSelf() internal view {
        if (msg.sender != entryPoint && msg.sender != address(this)) revert NotEntryPoint();
    }

    function _call(uint256 index, address to, uint256 value, bytes calldata data) internal {
        (bool ok, bytes memory ret) = to.call{value: value}(data);
        if (!ok) revert CallFailed(index, ret);
    }
}
