// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/**
 * @title MockUSDC
 * @notice 6-decimal ERC-20 mock USDC token with a public testnet faucet for poker table buy-ins.
 */
contract MockUSDC is ERC20, Ownable {
    uint8 private constant DECIMALS = 6;
    uint256 public constant FAUCET_AMOUNT = 10_000 * 10 ** DECIMALS;
    uint256 public constant MAX_FAUCET_AMOUNT = 1_000_000 * 10 ** DECIMALS;

    error InvalidAmount();
    error InvalidRecipient();

    event FaucetClaimed(address indexed recipient, uint256 amount);

    constructor(address initialOwner) ERC20("Mock USDC", "USDC") Ownable(initialOwner) {}

    function decimals() public pure override returns (uint8) {
        return DECIMALS;
    }

    /**
     * @notice Mints the default 10,000 Mock USDC faucet drip to the caller.
     */
    function faucet() external {
        _mint(msg.sender, FAUCET_AMOUNT);
        emit FaucetClaimed(msg.sender, FAUCET_AMOUNT);
    }

    /**
     * @notice Mints a custom amount (up to MAX_FAUCET_AMOUNT) of Mock USDC to the caller.
     */
    function faucetAmount(uint256 amount) external {
        if (amount == 0 || amount > MAX_FAUCET_AMOUNT) revert InvalidAmount();
        _mint(msg.sender, amount);
        emit FaucetClaimed(msg.sender, amount);
    }

    /**
     * @notice Owner-restricted mint helper for deployments and test fixtures.
     */
    function mint(address to, uint256 amount) external onlyOwner {
        if (to == address(0)) revert InvalidRecipient();
        if (amount == 0) revert InvalidAmount();
        _mint(to, amount);
    }
}
