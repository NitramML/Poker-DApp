// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {PokerEscrow} from "../src/PokerEscrow.sol";

/**
 * @title DeployScript
 * @notice Deploys MockUSDC and PokerEscrow to Base Sepolia or a local Anvil node.
 */
contract DeployScript is Script {
    function run() external returns (MockUSDC usdc, PokerEscrow escrow) {
        uint256 deployerPrivateKey = vm.envOr("DEPLOYER_PRIVATE_KEY", uint256(0));
        address deployer = deployerPrivateKey != 0 ? vm.addr(deployerPrivateKey) : msg.sender;
        address serverSigner = vm.envOr("SERVER_SIGNER_ADDRESS", deployer);

        if (deployerPrivateKey != 0) {
            vm.startBroadcast(deployerPrivateKey);
        } else {
            vm.startBroadcast();
        }

        usdc = new MockUSDC(deployer);
        escrow = new PokerEscrow(address(usdc), serverSigner, deployer);

        vm.stopBroadcast();

        console2.log("MockUSDC deployed at:", address(usdc));
        console2.log("PokerEscrow deployed at:", address(escrow));
        console2.log("Owner:", deployer);
        console2.log("Server Signer:", serverSigner);
    }
}
