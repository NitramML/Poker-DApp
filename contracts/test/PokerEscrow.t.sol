// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {PokerEscrow} from "../src/PokerEscrow.sol";

contract PokerEscrowTest is Test {
    MockUSDC public usdc;
    PokerEscrow public escrow;

    uint256 internal ownerPk = 0xA11CE;
    uint256 internal serverPk = 0xB0B0;
    uint256 internal attackerPk = 0xBAD;

    address internal owner;
    address internal serverSigner;
    address internal attacker;

    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal carol = makeAddr("carol");
    address internal dave = makeAddr("dave");
    address internal eve = makeAddr("eve");
    address internal frank = makeAddr("frank");
    address internal grace = makeAddr("grace");
    address internal heidi = makeAddr("heidi");

    bytes32 internal constant TABLE_CASH = keccak256("table-cash-1");
    bytes32 internal constant TABLE_BOUNTY = keccak256("table-bounty-1");
    bytes32 internal constant TABLE_SNG = keccak256("table-sng-1");

    uint256 internal constant ONE_USDC = 1e6;
    uint256 internal constant BUY_IN_100 = 100 * ONE_USDC;

    bytes32 internal constant EIP712_DOMAIN_TYPEHASH = keccak256(
        "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
    );

    function setUp() public {
        owner = vm.addr(ownerPk);
        serverSigner = vm.addr(serverPk);
        attacker = vm.addr(attackerPk);

        vm.startPrank(owner);
        usdc = new MockUSDC(owner);
        escrow = new PokerEscrow(address(usdc), serverSigner, owner);
        vm.stopPrank();

        address[8] memory players = [alice, bob, carol, dave, eve, frank, grace, heidi];
        for (uint256 i = 0; i < players.length; i++) {
            vm.prank(players[i]);
            usdc.faucet();
            vm.prank(players[i]);
            usdc.approve(address(escrow), type(uint256).max);
        }
    }

    function _signPayoutWithKey(
        uint256 privateKey,
        PokerEscrow targetEscrow,
        bytes32 tableId,
        address player,
        uint256 amount,
        uint256 nonce
    ) internal view returns (bytes memory) {
        bytes32 domainSeparator = keccak256(
            abi.encode(
                EIP712_DOMAIN_TYPEHASH,
                keccak256(bytes("PokerEscrow")),
                keccak256(bytes("1")),
                block.chainid,
                address(targetEscrow)
            )
        );
        bytes32 structHash = keccak256(
            abi.encode(targetEscrow.PAYOUT_TYPEHASH(), tableId, player, amount, nonce)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(privateKey, digest);
        return abi.encodePacked(r, s, v);
    }

    function _signPayout(
        bytes32 tableId,
        address player,
        uint256 amount,
        uint256 nonce
    ) internal view returns (bytes memory) {
        return _signPayoutWithKey(serverPk, escrow, tableId, player, amount, nonce);
    }

    /*//////////////////////////////////////////////////////////////
                            MOCK USDC TESTS
    //////////////////////////////////////////////////////////////*/

    function test_MockUSDC_DecimalsAndFaucet() public {
        assertEq(usdc.decimals(), 6);
        assertEq(usdc.balanceOf(alice), 10_000 * ONE_USDC);

        vm.prank(alice);
        usdc.faucetAmount(5_000 * ONE_USDC);
        assertEq(usdc.balanceOf(alice), 15_000 * ONE_USDC);
    }

    function test_MockUSDC_FaucetBoundsAndMintAccessControl() public {
        vm.prank(alice);
        vm.expectRevert(MockUSDC.InvalidAmount.selector);
        usdc.faucetAmount(0);

        uint256 maxFaucet = usdc.MAX_FAUCET_AMOUNT();
        vm.prank(alice);
        vm.expectRevert(MockUSDC.InvalidAmount.selector);
        usdc.faucetAmount(maxFaucet + 1);

        vm.prank(alice);
        vm.expectRevert();
        usdc.mint(alice, 1_000 * ONE_USDC);

        vm.prank(owner);
        usdc.mint(alice, 1_000 * ONE_USDC);
        assertEq(usdc.balanceOf(alice), 11_000 * ONE_USDC);
    }

    /*//////////////////////////////////////////////////////////////
                        TABLE CREATION & DEPOSITS
    //////////////////////////////////////////////////////////////*/

    function test_CreateTable_ValidatesParameters() public {
        vm.expectRevert(PokerEscrow.InvalidTableId.selector);
        escrow.createTable(bytes32(0), PokerEscrow.GameMode.Cash, BUY_IN_100, 7);

        vm.expectRevert(PokerEscrow.InvalidBuyIn.selector);
        escrow.createTable(TABLE_CASH, PokerEscrow.GameMode.Cash, 0, 7);

        vm.expectRevert(PokerEscrow.InvalidMaxPlayers.selector);
        escrow.createTable(TABLE_CASH, PokerEscrow.GameMode.Cash, BUY_IN_100, 1);

        vm.expectRevert(PokerEscrow.InvalidMaxPlayers.selector);
        escrow.createTable(TABLE_CASH, PokerEscrow.GameMode.Cash, BUY_IN_100, 8);

        vm.prank(alice);
        vm.expectEmit(true, true, false, true);
        emit PokerEscrow.TableCreated(TABLE_CASH, alice, PokerEscrow.GameMode.Cash, BUY_IN_100, 7);
        escrow.createTable(TABLE_CASH, PokerEscrow.GameMode.Cash, BUY_IN_100, 7);

        PokerEscrow.Table memory t = escrow.getTable(TABLE_CASH);
        assertTrue(t.exists);
        assertEq(uint8(t.mode), uint8(PokerEscrow.GameMode.Cash));
        assertEq(t.buyIn, BUY_IN_100);
        assertEq(t.maxPlayers, 7);
        assertEq(t.creator, alice);

        vm.expectRevert(PokerEscrow.TableAlreadyExists.selector);
        escrow.createTable(TABLE_CASH, PokerEscrow.GameMode.Cash, BUY_IN_100, 7);
    }

    function test_JoinTable_CashModeFlexibleBuyInTopUpAndMax7() public {
        escrow.createTable(TABLE_CASH, PokerEscrow.GameMode.Cash, BUY_IN_100, 7);

        // Below minimum buy-in reverts
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(PokerEscrow.InvalidBuyInAmount.selector, BUY_IN_100, 50 * ONE_USDC)
        );
        escrow.joinTable(TABLE_CASH, 50 * ONE_USDC);

        // Alice buys in for 250 USDC (>= 100 min)
        vm.prank(alice);
        vm.expectEmit(true, true, false, true);
        emit PokerEscrow.PlayerJoined(TABLE_CASH, alice, 250 * ONE_USDC, 1, 250 * ONE_USDC);
        escrow.joinTable(TABLE_CASH, 250 * ONE_USDC);

        // Alice tops up 50 USDC while already seated (does not increase player count)
        vm.prank(alice);
        escrow.joinTable(TABLE_CASH, 50 * ONE_USDC);
        assertEq(escrow.playerDeposits(TABLE_CASH, alice), 300 * ONE_USDC);
        assertEq(escrow.getTable(TABLE_CASH).currentPlayers, 1);

        // Fill remaining 6 seats (total 7)
        address[6] memory others = [bob, carol, dave, eve, frank, grace];
        for (uint256 i = 0; i < others.length; i++) {
            vm.prank(others[i]);
            escrow.joinTable(TABLE_CASH, BUY_IN_100);
        }
        assertEq(escrow.getTable(TABLE_CASH).currentPlayers, 7);
        assertEq(escrow.getTable(TABLE_CASH).escrowBalance, 900 * ONE_USDC);

        // 8th player cannot join full table
        vm.prank(heidi);
        vm.expectRevert(PokerEscrow.TableFull.selector);
        escrow.joinTable(TABLE_CASH, BUY_IN_100);
    }

    function test_JoinTable_BountyAndTournamentStrictFixedBuyIn() public {
        escrow.createTable(TABLE_BOUNTY, PokerEscrow.GameMode.Bounty, BUY_IN_100, 3);

        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(PokerEscrow.InvalidBuyInAmount.selector, BUY_IN_100, 150 * ONE_USDC)
        );
        escrow.joinTable(TABLE_BOUNTY, 150 * ONE_USDC);

        vm.prank(alice);
        escrow.joinTable(TABLE_BOUNTY, BUY_IN_100);

        // Cannot join twice in fixed buy-in modes
        vm.prank(alice);
        vm.expectRevert(PokerEscrow.AlreadyJoined.selector);
        escrow.joinTable(TABLE_BOUNTY, BUY_IN_100);

        vm.prank(bob);
        escrow.joinTable(TABLE_BOUNTY, BUY_IN_100);
        vm.prank(carol);
        escrow.joinTable(TABLE_BOUNTY, BUY_IN_100);

        vm.prank(dave);
        vm.expectRevert(PokerEscrow.TableFull.selector);
        escrow.joinTable(TABLE_BOUNTY, BUY_IN_100);
    }

    function test_CreateAndJoinTable_SingleTransaction() public {
        vm.prank(alice);
        escrow.createAndJoinTable(TABLE_SNG, PokerEscrow.GameMode.Tournament, BUY_IN_100, 4, BUY_IN_100);

        PokerEscrow.Table memory t = escrow.getTable(TABLE_SNG);
        assertTrue(t.exists);
        assertEq(t.currentPlayers, 1);
        assertEq(t.escrowBalance, BUY_IN_100);
        assertEq(escrow.playerDeposits(TABLE_SNG, alice), BUY_IN_100);
    }

    /*//////////////////////////////////////////////////////////////
                     EIP-712 CLAIM PAYOUT & REPLAY
    //////////////////////////////////////////////////////////////*/

    function test_ClaimPayout_ValidSignatureCashModeFreesSeat() public {
        escrow.createTable(TABLE_CASH, PokerEscrow.GameMode.Cash, BUY_IN_100, 2);

        vm.prank(alice);
        escrow.joinTable(TABLE_CASH, BUY_IN_100);
        vm.prank(bob);
        escrow.joinTable(TABLE_CASH, BUY_IN_100);

        uint256 aliceStart = usdc.balanceOf(alice);
        uint256 payout = 140 * ONE_USDC;
        bytes memory sig = _signPayout(TABLE_CASH, alice, payout, 1);

        // Even a relayer can submit the tx; funds go strictly to `alice`
        vm.prank(carol);
        vm.expectEmit(true, true, false, true);
        emit PokerEscrow.PayoutClaimed(TABLE_CASH, alice, payout, 1);
        escrow.claimPayout(TABLE_CASH, alice, payout, 1, sig);

        assertEq(usdc.balanceOf(alice), aliceStart + payout);
        assertEq(usdc.balanceOf(carol), 10_000 * ONE_USDC);
        assertFalse(escrow.isSeated(TABLE_CASH, alice));
        assertEq(escrow.playerDeposits(TABLE_CASH, alice), 0);
        assertEq(escrow.getTable(TABLE_CASH).currentPlayers, 1);
        assertEq(escrow.getTable(TABLE_CASH).escrowBalance, 60 * ONE_USDC);
        assertFalse(escrow.getTable(TABLE_CASH).settled);

        // Seat freed: Carol can now join the Cash table
        vm.prank(carol);
        escrow.joinTable(TABLE_CASH, BUY_IN_100);
        assertEq(escrow.getTable(TABLE_CASH).currentPlayers, 2);
    }

    function test_ClaimPayout_TournamentTop2SettlesTable() public {
        escrow.createTable(TABLE_SNG, PokerEscrow.GameMode.Tournament, BUY_IN_100, 3);
        vm.prank(alice);
        escrow.joinTable(TABLE_SNG, BUY_IN_100);
        vm.prank(bob);
        escrow.joinTable(TABLE_SNG, BUY_IN_100);
        vm.prank(carol);
        escrow.joinTable(TABLE_SNG, BUY_IN_100);

        // 65% / 35% of 300 USDC = 195 / 105 USDC
        bytes memory sig1 = _signPayout(TABLE_SNG, alice, 195 * ONE_USDC, 1);
        bytes memory sig2 = _signPayout(TABLE_SNG, bob, 105 * ONE_USDC, 1);

        vm.prank(alice);
        escrow.claimPayout(TABLE_SNG, alice, 195 * ONE_USDC, 1, sig1);
        assertFalse(escrow.getTable(TABLE_SNG).settled);

        vm.prank(bob);
        vm.expectEmit(true, false, false, false);
        emit PokerEscrow.TableSettled(TABLE_SNG);
        escrow.claimPayout(TABLE_SNG, bob, 105 * ONE_USDC, 1, sig2);

        PokerEscrow.Table memory t = escrow.getTable(TABLE_SNG);
        assertTrue(t.settled);
        assertEq(t.escrowBalance, 0);
    }

    function test_ClaimPayout_BountyMultipleClaimsDistinctNonces() public {
        escrow.createTable(TABLE_BOUNTY, PokerEscrow.GameMode.Bounty, BUY_IN_100, 4);
        vm.prank(alice);
        escrow.joinTable(TABLE_BOUNTY, BUY_IN_100);
        vm.prank(bob);
        escrow.joinTable(TABLE_BOUNTY, BUY_IN_100);
        vm.prank(carol);
        escrow.joinTable(TABLE_BOUNTY, BUY_IN_100);
        vm.prank(dave);
        escrow.joinTable(TABLE_BOUNTY, BUY_IN_100);

        // Alice eliminates Bob -> claims 50 USDC bounty with nonce 1
        bytes memory bountySig = _signPayout(TABLE_BOUNTY, alice, 50 * ONE_USDC, 1);
        vm.prank(alice);
        escrow.claimPayout(TABLE_BOUNTY, alice, 50 * ONE_USDC, 1, bountySig);

        // Alice later finishes 1st -> claims remaining 350 USDC with nonce 2
        bytes memory winSig = _signPayout(TABLE_BOUNTY, alice, 350 * ONE_USDC, 2);
        vm.prank(alice);
        escrow.claimPayout(TABLE_BOUNTY, alice, 350 * ONE_USDC, 2, winSig);

        assertTrue(escrow.getTable(TABLE_BOUNTY).settled);
        assertEq(escrow.getTable(TABLE_BOUNTY).escrowBalance, 0);
    }

    function test_ClaimPayout_RevertsOnReplayAttack() public {
        escrow.createTable(TABLE_CASH, PokerEscrow.GameMode.Cash, BUY_IN_100, 2);
        vm.prank(alice);
        escrow.joinTable(TABLE_CASH, BUY_IN_100);
        vm.prank(bob);
        escrow.joinTable(TABLE_CASH, BUY_IN_100);

        bytes memory sig = _signPayout(TABLE_CASH, alice, 80 * ONE_USDC, 42);
        vm.prank(alice);
        escrow.claimPayout(TABLE_CASH, alice, 80 * ONE_USDC, 42, sig);

        // Replaying the exact same voucher must revert
        vm.prank(alice);
        vm.expectRevert(PokerEscrow.NonceAlreadyUsed.selector);
        escrow.claimPayout(TABLE_CASH, alice, 80 * ONE_USDC, 42, sig);
    }

    function test_ClaimPayout_RevertsOnInvalidSignaturesAndTampering() public {
        escrow.createTable(TABLE_CASH, PokerEscrow.GameMode.Cash, BUY_IN_100, 2);
        vm.prank(alice);
        escrow.joinTable(TABLE_CASH, BUY_IN_100);
        vm.prank(bob);
        escrow.joinTable(TABLE_CASH, BUY_IN_100);

        // 1. Signed by unauthorized key
        bytes memory attackerSig = _signPayoutWithKey(
            attackerPk,
            escrow,
            TABLE_CASH,
            alice,
            100 * ONE_USDC,
            1
        );
        vm.prank(alice);
        vm.expectRevert(PokerEscrow.InvalidSignature.selector);
        escrow.claimPayout(TABLE_CASH, alice, 100 * ONE_USDC, 1, attackerSig);

        // 2. Valid signature for 100 USDC, tampered to 200 USDC
        bytes memory validSig = _signPayout(TABLE_CASH, alice, 100 * ONE_USDC, 1);
        vm.prank(alice);
        vm.expectRevert(PokerEscrow.InvalidSignature.selector);
        escrow.claimPayout(TABLE_CASH, alice, 200 * ONE_USDC, 1, validSig);

        // 3. Valid signature for Alice, submitted for Bob
        vm.prank(bob);
        vm.expectRevert(PokerEscrow.InvalidSignature.selector);
        escrow.claimPayout(TABLE_CASH, bob, 100 * ONE_USDC, 1, validSig);

        // 4. Valid signature for TABLE_CASH, replayed against TABLE_BOUNTY
        escrow.createTable(TABLE_BOUNTY, PokerEscrow.GameMode.Bounty, BUY_IN_100, 2);
        vm.prank(alice);
        escrow.joinTable(TABLE_BOUNTY, BUY_IN_100);
        vm.prank(alice);
        vm.expectRevert(PokerEscrow.InvalidSignature.selector);
        escrow.claimPayout(TABLE_BOUNTY, alice, 100 * ONE_USDC, 1, validSig);

        // 5. Cross-contract EIP-712 domain mismatch
        vm.prank(owner);
        PokerEscrow secondEscrow = new PokerEscrow(address(usdc), serverSigner, owner);
        bytes memory otherContractSig = _signPayoutWithKey(
            serverPk,
            secondEscrow,
            TABLE_CASH,
            alice,
            100 * ONE_USDC,
            1
        );
        vm.prank(alice);
        vm.expectRevert(PokerEscrow.InvalidSignature.selector);
        escrow.claimPayout(TABLE_CASH, alice, 100 * ONE_USDC, 1, otherContractSig);

        // 6. Malformed signature length
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ECDSA.ECDSAInvalidSignatureLength.selector, 4));
        escrow.claimPayout(TABLE_CASH, alice, 100 * ONE_USDC, 1, hex"deadbeef");
    }

    function test_ClaimPayout_EnforcesPerTableEscrowIsolation() public {
        // Table A has 100 USDC; Table B has 500 USDC
        escrow.createTable(TABLE_CASH, PokerEscrow.GameMode.Cash, BUY_IN_100, 2);
        vm.prank(alice);
        escrow.joinTable(TABLE_CASH, BUY_IN_100);

        escrow.createTable(TABLE_SNG, PokerEscrow.GameMode.Tournament, 500 * ONE_USDC, 2);
        vm.prank(bob);
        escrow.joinTable(TABLE_SNG, 500 * ONE_USDC);

        // Even with a valid server signature for 200 USDC on Table A, Table A cannot draw from Table B
        bytes memory overdrawSig = _signPayout(TABLE_CASH, alice, 200 * ONE_USDC, 1);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(
                PokerEscrow.InsufficientTableEscrow.selector,
                BUY_IN_100,
                200 * ONE_USDC
            )
        );
        escrow.claimPayout(TABLE_CASH, alice, 200 * ONE_USDC, 1, overdrawSig);
    }

    function test_SetServerSigner_OnlyOwnerAndInvalidatesOldSigner() public {
        uint256 newServerPk = 0xCAFE;
        address newSigner = vm.addr(newServerPk);

        vm.prank(attacker);
        vm.expectRevert();
        escrow.setServerSigner(newSigner);

        vm.prank(owner);
        escrow.setServerSigner(newSigner);
        assertEq(escrow.serverSigner(), newSigner);

        escrow.createTable(TABLE_CASH, PokerEscrow.GameMode.Cash, BUY_IN_100, 2);
        vm.prank(alice);
        escrow.joinTable(TABLE_CASH, BUY_IN_100);

        bytes memory oldSig = _signPayout(TABLE_CASH, alice, BUY_IN_100, 1);
        vm.prank(alice);
        vm.expectRevert(PokerEscrow.InvalidSignature.selector);
        escrow.claimPayout(TABLE_CASH, alice, BUY_IN_100, 1, oldSig);

        bytes memory newSig = _signPayoutWithKey(newServerPk, escrow, TABLE_CASH, alice, BUY_IN_100, 1);
        vm.prank(alice);
        escrow.claimPayout(TABLE_CASH, alice, BUY_IN_100, 1, newSig);
        assertEq(escrow.getTable(TABLE_CASH).escrowBalance, 0);
    }

    /*//////////////////////////////////////////////////////////////
                      TRUSTLESS EMERGENCY WITHDRAWAL
    //////////////////////////////////////////////////////////////*/

    function test_EmergencyWithdraw_RevertsBefore24HoursAndSucceedsAfter() public {
        escrow.createTable(TABLE_SNG, PokerEscrow.GameMode.Tournament, BUY_IN_100, 3);
        vm.prank(alice);
        escrow.joinTable(TABLE_SNG, BUY_IN_100);
        vm.prank(bob);
        escrow.joinTable(TABLE_SNG, BUY_IN_100);

        uint256 unlockTime = block.timestamp + 24 hours;

        // 1 second before timeout -> reverts
        vm.warp(unlockTime - 1);
        (bool eligibleBefore, , ) = escrow.canEmergencyWithdraw(TABLE_SNG, alice);
        assertFalse(eligibleBefore);

        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(
                PokerEscrow.EmergencyTimeoutNotReached.selector,
                unlockTime,
                unlockTime - 1
            )
        );
        escrow.emergencyWithdraw(TABLE_SNG);

        // At/after 24 hours -> players reclaim exact original buy-ins
        vm.warp(unlockTime);
        (bool eligibleAfter, , uint256 estRefund) = escrow.canEmergencyWithdraw(TABLE_SNG, alice);
        assertTrue(eligibleAfter);
        assertEq(estRefund, BUY_IN_100);

        uint256 aliceBefore = usdc.balanceOf(alice);
        vm.prank(alice);
        vm.expectEmit(true, false, false, true);
        emit PokerEscrow.EmergencyModeActivated(TABLE_SNG, 200 * ONE_USDC);
        vm.expectEmit(true, true, false, true);
        emit PokerEscrow.EmergencyWithdrawn(TABLE_SNG, alice, BUY_IN_100);
        escrow.emergencyWithdraw(TABLE_SNG);
        assertEq(usdc.balanceOf(alice), aliceBefore + BUY_IN_100);

        // Cannot withdraw twice
        vm.prank(alice);
        vm.expectRevert(PokerEscrow.NothingToWithdraw.selector);
        escrow.emergencyWithdraw(TABLE_SNG);

        // Non-depositor cannot withdraw
        vm.prank(carol);
        vm.expectRevert(PokerEscrow.NothingToWithdraw.selector);
        escrow.emergencyWithdraw(TABLE_SNG);

        // Voucher claims are locked once emergency mode is active
        bytes memory lateSig = _signPayout(TABLE_SNG, bob, BUY_IN_100, 1);
        vm.prank(bob);
        vm.expectRevert(PokerEscrow.TableInEmergencyMode.selector);
        escrow.claimPayout(TABLE_SNG, bob, BUY_IN_100, 1, lateSig);

        // Bob reclaims his original buy-in and settles the table
        uint256 bobBefore = usdc.balanceOf(bob);
        vm.prank(bob);
        escrow.emergencyWithdraw(TABLE_SNG);
        assertEq(usdc.balanceOf(bob), bobBefore + BUY_IN_100);
        assertTrue(escrow.getTable(TABLE_SNG).settled);
        assertEq(escrow.getTable(TABLE_SNG).escrowBalance, 0);
    }

    function test_EmergencyWithdraw_ProRataAfterPartialCashoutCrash() public {
        escrow.createTable(TABLE_CASH, PokerEscrow.GameMode.Cash, BUY_IN_100, 3);
        vm.prank(alice);
        escrow.joinTable(TABLE_CASH, BUY_IN_100);
        vm.prank(bob);
        escrow.joinTable(TABLE_CASH, BUY_IN_100);
        vm.prank(carol);
        escrow.joinTable(TABLE_CASH, BUY_IN_100);

        // Alice wins 60 USDC and cashes out 160 USDC; remaining table escrow = 140 USDC
        bytes memory sig = _signPayout(TABLE_CASH, alice, 160 * ONE_USDC, 1);
        vm.prank(alice);
        escrow.claimPayout(TABLE_CASH, alice, 160 * ONE_USDC, 1, sig);

        // Server crashes for 24h after Alice's claim
        vm.warp(block.timestamp + 24 hours);

        // Alice already claimed, so she cannot emergency withdraw
        vm.prank(alice);
        vm.expectRevert(PokerEscrow.NothingToWithdraw.selector);
        escrow.emergencyWithdraw(TABLE_CASH);

        // Bob and Carol each deposited 100 of 200 activeDeposits -> 70 USDC each from remaining 140 USDC
        uint256 bobBefore = usdc.balanceOf(bob);
        uint256 carolBefore = usdc.balanceOf(carol);

        vm.prank(bob);
        escrow.emergencyWithdraw(TABLE_CASH);
        vm.prank(carol);
        escrow.emergencyWithdraw(TABLE_CASH);

        assertEq(usdc.balanceOf(bob), bobBefore + 70 * ONE_USDC);
        assertEq(usdc.balanceOf(carol), carolBefore + 70 * ONE_USDC);
        assertEq(escrow.getTable(TABLE_CASH).escrowBalance, 0);
    }

    function test_ReleaseSeat_OnlyAuthorizedAndCashOnly() public {
        escrow.createTable(TABLE_CASH, PokerEscrow.GameMode.Cash, BUY_IN_100, 2);
        vm.prank(alice);
        escrow.joinTable(TABLE_CASH, BUY_IN_100);

        vm.prank(attacker);
        vm.expectRevert(PokerEscrow.NotAuthorized.selector);
        escrow.releaseSeat(TABLE_CASH, alice);

        vm.prank(serverSigner);
        vm.expectEmit(true, true, false, false);
        emit PokerEscrow.SeatReleased(TABLE_CASH, alice);
        escrow.releaseSeat(TABLE_CASH, alice);

        assertFalse(escrow.isSeated(TABLE_CASH, alice));
        assertEq(escrow.getTable(TABLE_CASH).currentPlayers, 0);
        // Escrow and deposit accounting remain untouched
        assertEq(escrow.playerDeposits(TABLE_CASH, alice), BUY_IN_100);
        assertEq(escrow.getTable(TABLE_CASH).escrowBalance, BUY_IN_100);
    }

    function test_ClaimPayout_TournamentTop3Settles7Max() public {
        bytes32 sng7 = keccak256("table-sng-7max");
        escrow.createTable(sng7, PokerEscrow.GameMode.Tournament, BUY_IN_100, 7);

        address[7] memory seated = [alice, bob, carol, dave, eve, frank, grace];
        for (uint256 i = 0; i < seated.length; i++) {
            vm.prank(seated[i]);
            escrow.joinTable(sng7, BUY_IN_100);
        }
        assertEq(escrow.getTable(sng7).escrowBalance, 700 * ONE_USDC);

        // 50% / 30% / 20% of 700 USDC = 350 / 210 / 140 USDC
        escrow.claimPayout(sng7, alice, 350 * ONE_USDC, 1, _signPayout(sng7, alice, 350 * ONE_USDC, 1));
        escrow.claimPayout(sng7, bob, 210 * ONE_USDC, 1, _signPayout(sng7, bob, 210 * ONE_USDC, 1));
        escrow.claimPayout(sng7, carol, 140 * ONE_USDC, 1, _signPayout(sng7, carol, 140 * ONE_USDC, 1));

        assertTrue(escrow.getTable(sng7).settled);
        assertEq(escrow.getTable(sng7).escrowBalance, 0);
    }

    function test_EmergencyWithdraw_ActivityResetsTimeoutWindow() public {
        escrow.createTable(TABLE_CASH, PokerEscrow.GameMode.Cash, BUY_IN_100, 2);
        uint256 t0 = block.timestamp;

        vm.prank(alice);
        escrow.joinTable(TABLE_CASH, BUY_IN_100);

        // Bob joins 20 hours later -> resets lastActivityAt to t0 + 20h
        vm.warp(t0 + 20 hours);
        vm.prank(bob);
        escrow.joinTable(TABLE_CASH, BUY_IN_100);

        // At t0 + 24h, only 4h have elapsed since Bob joined -> must revert
        vm.warp(t0 + 24 hours);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(
                PokerEscrow.EmergencyTimeoutNotReached.selector,
                t0 + 44 hours,
                t0 + 24 hours
            )
        );
        escrow.emergencyWithdraw(TABLE_CASH);

        // At t0 + 44h (24h after last activity) -> both can withdraw
        vm.warp(t0 + 44 hours);
        vm.prank(alice);
        escrow.emergencyWithdraw(TABLE_CASH);
        vm.prank(bob);
        escrow.emergencyWithdraw(TABLE_CASH);
        assertEq(escrow.getTable(TABLE_CASH).escrowBalance, 0);
    }

    function test_GetPayoutDigest_MatchesManualEip712() public view {
        bytes32 expectedDomain = keccak256(
            abi.encode(
                EIP712_DOMAIN_TYPEHASH,
                keccak256(bytes("PokerEscrow")),
                keccak256(bytes("1")),
                block.chainid,
                address(escrow)
            )
        );
        assertEq(escrow.domainSeparator(), expectedDomain);

        bytes32 structHash = keccak256(
            abi.encode(escrow.PAYOUT_TYPEHASH(), TABLE_CASH, alice, BUY_IN_100, uint256(7))
        );
        bytes32 expectedDigest = keccak256(abi.encodePacked("\x19\x01", expectedDomain, structHash));
        assertEq(escrow.getPayoutDigest(TABLE_CASH, alice, BUY_IN_100, 7), expectedDigest);
    }

    /*//////////////////////////////////////////////////////////////
                              FUZZ TESTS
    //////////////////////////////////////////////////////////////*/

    function testFuzz_CashJoinAndClaim(uint96 rawDeposit, uint96 rawPayout, uint256 nonce) public {
        uint256 deposit = bound(uint256(rawDeposit), BUY_IN_100, 5_000 * ONE_USDC);
        uint256 counterparty = 5_000 * ONE_USDC;

        escrow.createTable(TABLE_CASH, PokerEscrow.GameMode.Cash, BUY_IN_100, 2);

        vm.prank(alice);
        escrow.joinTable(TABLE_CASH, deposit);
        vm.prank(bob);
        escrow.joinTable(TABLE_CASH, counterparty);

        uint256 totalEscrow = deposit + counterparty;
        uint256 payout = bound(uint256(rawPayout), 1, totalEscrow);

        bytes memory sig = _signPayout(TABLE_CASH, alice, payout, nonce);
        uint256 aliceBefore = usdc.balanceOf(alice);

        vm.prank(alice);
        escrow.claimPayout(TABLE_CASH, alice, payout, nonce, sig);

        assertEq(usdc.balanceOf(alice), aliceBefore + payout);
        assertEq(escrow.getTable(TABLE_CASH).escrowBalance, totalEscrow - payout);
        assertTrue(escrow.usedNonces(TABLE_CASH, alice, nonce));
    }

    function testFuzz_EmergencyWithdrawTiming(uint256 elapsed) public {
        elapsed = bound(elapsed, 0, 7 days);

        escrow.createTable(TABLE_BOUNTY, PokerEscrow.GameMode.Bounty, BUY_IN_100, 2);
        vm.prank(alice);
        escrow.joinTable(TABLE_BOUNTY, BUY_IN_100);

        uint256 start = block.timestamp;
        vm.warp(start + elapsed);

        if (elapsed < 24 hours) {
            vm.prank(alice);
            vm.expectRevert(
                abi.encodeWithSelector(
                    PokerEscrow.EmergencyTimeoutNotReached.selector,
                    start + 24 hours,
                    start + elapsed
                )
            );
            escrow.emergencyWithdraw(TABLE_BOUNTY);
        } else {
            uint256 beforeBal = usdc.balanceOf(alice);
            vm.prank(alice);
            escrow.emergencyWithdraw(TABLE_BOUNTY);
            assertEq(usdc.balanceOf(alice), beforeBal + BUY_IN_100);
        }
    }
}
