import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { PokerTableEngine, type TablePayoutEvent } from "../src/engine/holdem.js";
import {
  assignSimultaneousRanksAndPrizes,
  computeBountyBreakdown,
  computePrizeSchedule,
} from "../src/engine/payouts.js";

const P1 = "0x1111111111111111111111111111111111111111" as Address;
const P2 = "0x2222222222222222222222222222222222222222" as Address;
const P3 = "0x3333333333333333333333333333333333333333" as Address;
const P4 = "0x4444444444444444444444444444444444444444" as Address;

describe("Tournament & Bounty Payout Math", () => {
  it("computes tournament 65/35 and 50/30/20 splits with zero stranded dust", () => {
    const split2 = computePrizeSchedule(300_000_000n, 2, [65, 35]);
    expect(split2.get(1)).toBe(195_000_000n);
    expect(split2.get(2)).toBe(105_000_000n);

    // Odd micro-USDC total pool assigns remainder to 1st place
    const oddSplit3 = computePrizeSchedule(100_000_001n, 3, [50, 30, 20]);
    const total = oddSplit3.get(1)! + oddSplit3.get(2)! + oddSplit3.get(3)!;
    expect(total).toBe(100_000_001n);
    expect(oddSplit3.get(2)).toBe(30_000_000n);
    expect(oddSplit3.get(3)).toBe(20_000_000n);
    expect(oddSplit3.get(1)).toBe(50_000_001n);
  });

  it("orders simultaneous eliminations by starting stack and splits tied stacks evenly", () => {
    const schedule = computePrizeSchedule(400_000_000n, 2, [65, 35]); // 1st=260M, 2nd=140M, 3rd=0
    const ranked = assignSimultaneousRanksAndPrizes(
      [
        { address: P2, startingHandChips: 2_000n, handBet: 2_000n },
        { address: P3, startingHandChips: 5_000n, handBet: 5_000n },
      ],
      1, // 1 survivor remains -> P2 & P3 take 3rd and 2nd
      schedule
    );

    const p2 = ranked.find((r) => r.address === P2)!;
    const p3 = ranked.find((r) => r.address === P3)!;
    expect(p2.finishRank).toBe(3);
    expect(p2.placementPrize).toBe(0n);
    expect(p3.finishRank).toBe(2);
    expect(p3.placementPrize).toBe(140_000_000n);

    // Identical starting stacks split 2nd + 3rd combined prize
    const tied = assignSimultaneousRanksAndPrizes(
      [
        { address: P2, startingHandChips: 4_000n, handBet: 4_000n },
        { address: P3, startingHandChips: 4_000n, handBet: 4_000n },
      ],
      1,
      schedule
    );
    expect(tied[0].placementPrize + tied[1].placementPrize).toBe(140_000_000n);
    expect(tied[0].placementPrize).toBe(70_000_000n);
    expect(tied[1].placementPrize).toBe(70_000_000n);
  });

  it("computes bounty reserve and placement pool accurately", () => {
    const breakdown = computeBountyBreakdown(400_000_000n, 4, 10);
    expect(breakdown.bountyPerElim).toBe(40_000_000n);
    expect(breakdown.totalBountyReserve).toBe(120_000_000n);
    expect(breakdown.placementPool).toBe(280_000_000n);
  });

  it("batches Bounty payouts into one combined voucher on bust or win across multi-hand KOs", () => {
    const emittedPayouts: TablePayoutEvent[] = [];

    const engine = new PokerTableEngine(
      {
        id: "bounty-batch-test",
        onChainTableId: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        name: "Bounty Batch",
        mode: "bounty",
        creator: P1,
        buyIn: 100_000_000n,
        maxPlayers: 3,
        smallBlind: 50n,
        bigBlind: 100n,
        startingStack: 1_000n,
        blindIntervalSeconds: 300,
        paidPositions: 1,
        payoutPercentages: [100],
        bountyPercentPerElim: 10, // 300M total -> 30M per elim (2 elims = 60M), 240M 1st place
        turnTimeoutMs: 30_000,
      },
      {
        onPayoutReady: (_tableId, payout) => {
          emittedPayouts.push(payout);
        },
      }
    );

    engine.joinSeat(P1, 100_000_000n);
    engine.joinSeat(P2, 100_000_000n);
    engine.joinSeat(P3, 100_000_000n);

    // Deterministic test helper: run Hand 1 where P2 eliminates P3 directly
    engine.startHand(1_000);
    const s1 = engine.getSeat(P1)!;
    const s2 = engine.getSeat(P2)!;
    const s3 = engine.getSeat(P3)!;

    // Force deterministic hole cards + board so P2 wins against P3 while P1 folds
    s1.holeCards = [
      { rank: 2, suit: "c", code: "2c" },
      { rank: 7, suit: "d", code: "7d" },
    ];
    s2.holeCards = [
      { rank: 14, suit: "s", code: "As" },
      { rank: 14, suit: "h", code: "Ah" },
    ];
    s3.holeCards = [
      { rank: 13, suit: "s", code: "Ks" },
      { rank: 13, suit: "h", code: "Kh" },
    ];
    engine.state.deck = [
      { rank: 3, suit: "c", code: "3c" },
      { rank: 4, suit: "d", code: "4d" },
      { rank: 8, suit: "s", code: "8s" },
      { rank: 9, suit: "h", code: "9h" },
      { rank: 11, suit: "c", code: "Jc" },
    ];
    engine.state.deckCursor = 0;

    // Play out Hand 1: everyone acts cleanly until P2 and P3 are all-in and P1 folds
    while (engine.state.street !== "waiting") {
      const actor = engine.state.seats[engine.state.activeSeat!]!;
      if (actor.address === P1) {
        engine.act(P1, "fold");
      } else {
        engine.act(actor.address, "allin");
      }
    }

    // P3 busted with 0 bounties and 3rd place -> 0 payout emitted; P2 accumulated 30M bounty in memory
    expect(s3.eliminated).toBe(true);
    expect(s3.finishRank).toBe(3);
    expect(s2.earnedBounty).toBe(30_000_000n);
    expect(emittedPayouts).toHaveLength(0); // P2 did NOT get a separate mid-game bounty voucher!

    // Hand 2: P1 (1000) doubles through P2 (2000), leaving both at 1000 and 1000
    engine.startHand(2_000);
    s1.holeCards = [
      { rank: 14, suit: "c", code: "Ac" },
      { rank: 14, suit: "d", code: "Ad" },
    ];
    s2.holeCards = [
      { rank: 12, suit: "c", code: "Qc" },
      { rank: 12, suit: "d", code: "Qd" },
    ];
    engine.state.deck = [
      { rank: 2, suit: "h", code: "2h" },
      { rank: 5, suit: "s", code: "5s" },
      { rank: 7, suit: "c", code: "7c" },
      { rank: 9, suit: "d", code: "9d" },
      { rank: 10, suit: "h", code: "Th" },
    ];
    engine.state.deckCursor = 0;

    while (engine.state.street !== "waiting") {
      const actor = engine.state.seats[engine.state.activeSeat!]!;
      engine.act(actor.address, "allin");
    }
    expect(s1.chips).toBe(2_000n);
    expect(s2.chips).toBe(1_000n);
    expect(engine.state.status).toBe("running");

    // Hand 3: P1 eliminates P2 cleanly
    engine.startHand(3_000);
    s1.holeCards = [
      { rank: 14, suit: "c", code: "Ac" },
      { rank: 14, suit: "d", code: "Ad" },
    ];
    s2.holeCards = [
      { rank: 12, suit: "c", code: "Qc" },
      { rank: 12, suit: "d", code: "Qd" },
    ];
    engine.state.deck = [
      { rank: 2, suit: "h", code: "2h" },
      { rank: 5, suit: "s", code: "5s" },
      { rank: 7, suit: "c", code: "7c" },
      { rank: 9, suit: "d", code: "9d" },
      { rank: 10, suit: "h", code: "Th" },
    ];
    engine.state.deckCursor = 0;

    while (engine.state.street !== "waiting") {
      const actor = engine.state.seats[engine.state.activeSeat!]!;
      engine.act(actor.address, "allin");
    }

    expect(engine.state.status).toBe("finished");
    // P2 receives ONE voucher for 30M (earned bounty from Hand 1)
    // P1 receives ONE voucher for 30M (bounty from Hand 2) + 240M (1st place) = 270M!
    expect(emittedPayouts).toHaveLength(2);
    const p2Voucher = emittedPayouts.find((p) => p.player === P2)!;
    const p1Voucher = emittedPayouts.find((p) => p.player === P1)!;
    expect(p2Voucher.amount).toBe(30_000_000n);
    expect(p1Voucher.amount).toBe(270_000_000n);
    expect(p2Voucher.amount + p1Voucher.amount).toBe(300_000_000n);

    engine.dispose();
  });

  it("doubles tournament blinds automatically when blindIntervalSeconds elapses", () => {
    const levelUps: Array<{ level: number; sb: bigint; bb: bigint }> = [];
    const engine = new PokerTableEngine(
      {
        id: "sng-blinds",
        onChainTableId: "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
        name: "Turbo SNG",
        mode: "tournament",
        creator: P1,
        buyIn: 50_000_000n,
        maxPlayers: 4,
        smallBlind: 50n,
        bigBlind: 100n,
        startingStack: 10_000n,
        blindIntervalSeconds: 300,
        paidPositions: 2,
        payoutPercentages: [65, 35],
        bountyPercentPerElim: 10,
        turnTimeoutMs: 30_000,
      },
      {
        onBlindLevelUp: (_id, level, sb, bb) => {
          levelUps.push({ level, sb, bb });
        },
      }
    );

    engine.joinSeat(P1, 50_000_000n);
    engine.joinSeat(P2, 50_000_000n);
    engine.joinSeat(P3, 50_000_000n);
    engine.joinSeat(P4, 50_000_000n);

    const t0 = 1_000_000;
    engine.startHand(t0);
    expect(engine.state.blindLevel).toBe(1);
    expect(engine.state.config.bigBlind).toBe(100n);

    // Finish hand 1 quickly
    while (engine.state.street !== "waiting") {
      const actor = engine.state.seats[engine.state.activeSeat!]!;
      engine.act(actor.address, "fold");
    }

    // Advance 5 minutes (300_000 ms) -> blinds double to 100/200
    engine.startHand(t0 + 300_000);
    expect(engine.state.blindLevel).toBe(2);
    expect(engine.state.config.smallBlind).toBe(100n);
    expect(engine.state.config.bigBlind).toBe(200n);
    expect(levelUps).toEqual([{ level: 2, sb: 100n, bb: 200n }]);

    engine.dispose();
  });
});
