import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { PokerTableEngine, type TablePayoutEvent } from "../src/engine/holdem.js";

const P1 = "0x1111111111111111111111111111111111111111" as Address;
const P2 = "0x2222222222222222222222222222222222222222" as Address;
const P3 = "0x3333333333333333333333333333333333333333" as Address;

describe("Texas Hold'em Gameplay Engine", () => {
  it("enforces heads-up SB=Dealer preflop first and BB post-flop first", () => {
    const engine = new PokerTableEngine({
      id: "hu-test",
      onChainTableId: "0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
      name: "Heads Up Cash",
      mode: "cash",
      creator: P1,
      buyIn: 100_000_000n,
      maxPlayers: 2,
      smallBlind: 1_000_000n,
      bigBlind: 2_000_000n,
      startingStack: 100_000_000n,
      blindIntervalSeconds: 300,
      paidPositions: 1,
      payoutPercentages: [100],
      bountyPercentPerElim: 10,
      turnTimeoutMs: 30_000,
    });

    engine.joinSeat(P1, 100_000_000n);
    engine.joinSeat(P2, 100_000_000n);
    engine.startHand();

    // First hand dealer rotates from null -> seat 0 (P1)
    expect(engine.state.dealerSeat).toBe(0);
    expect(engine.state.smallBlindSeat).toBe(0);
    expect(engine.state.bigBlindSeat).toBe(1);
    // Pre-flop: Dealer/SB (seat 0) acts first
    expect(engine.state.activeSeat).toBe(0);

    engine.act(P1, "call");
    expect(engine.state.activeSeat).toBe(1);
    engine.act(P2, "check");

    // Flop: BB (seat 1) acts first post-flop
    expect(engine.state.street).toBe("flop");
    expect(engine.state.communityCards).toHaveLength(3);
    expect(engine.state.activeSeat).toBe(1);

    engine.act(P2, "check");
    engine.act(P1, "bet", 4_000_000n);
    // Minimum raise to 8_000_000n enforced
    expect(() => engine.act(P2, "raise", 6_000_000n)).toThrow(/Raise must be at least/);
    engine.act(P2, "raise", 8_000_000n);
    engine.act(P1, "call");

    expect(engine.state.street).toBe("turn");
    expect(engine.state.communityCards).toHaveLength(4);

    engine.act(P2, "check");
    engine.act(P1, "check");
    expect(engine.state.street).toBe("river");
    expect(engine.state.communityCards).toHaveLength(5);

    engine.act(P2, "check");
    engine.act(P1, "check");
    expect(engine.state.street).toBe("waiting");
    expect(engine.state.lastHandResult?.reason).toBe("showdown");

    const sumStacks =
      engine.getSeat(P1)!.chips + engine.getSeat(P2)!.chips;
    expect(sumStacks).toBe(200_000_000n);

    engine.dispose();
  });

  it("auto-folds facing a bet and auto-checks when toCall is 0 on turn timeout", async () => {
    const engine = new PokerTableEngine({
      id: "timeout-test",
      onChainTableId: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      name: "Timeout Cash",
      mode: "cash",
      creator: P1,
      buyIn: 100_000_000n,
      maxPlayers: 3,
      smallBlind: 1_000_000n,
      bigBlind: 2_000_000n,
      startingStack: 100_000_000n,
      blindIntervalSeconds: 300,
      paidPositions: 1,
      payoutPercentages: [100],
      bountyPercentPerElim: 10,
      turnTimeoutMs: 120,
    });

    engine.joinSeat(P1, 100_000_000n);
    engine.joinSeat(P2, 100_000_000n);
    engine.joinSeat(P3, 100_000_000n);
    engine.startHand();

    // Seat 0 = BTN, Seat 1 = SB, Seat 2 = BB; first actor preflop = Seat 0 (facing BB = 2M -> auto-fold)
    expect(engine.state.activeSeat).toBe(0);
    await new Promise((r) => setTimeout(r, 170));
    expect(engine.getSeat(P1)!.folded).toBe(true);

    // Next actor is SB (Seat 1): calls so BB gets option with toCall = 0
    expect(engine.state.activeSeat).toBe(1);
    engine.act(P2, "call");
    expect(engine.state.activeSeat).toBe(2); // BB has option with toCall = 0

    await new Promise((r) => setTimeout(r, 170));
    // BB auto-checked -> flop dealt!
    expect(engine.state.street).toBe("flop");

    engine.dispose();
  });

  it("supports Cash mode between-hand cashout and queued mid-hand cashout", () => {
    const payouts: TablePayoutEvent[] = [];
    const engine = new PokerTableEngine(
      {
        id: "cashout-test",
        onChainTableId: "0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
        name: "Cash Out",
        mode: "cash",
        creator: P1,
        buyIn: 100_000_000n,
        maxPlayers: 2,
        smallBlind: 1_000_000n,
        bigBlind: 2_000_000n,
        startingStack: 100_000_000n,
        blindIntervalSeconds: 300,
        paidPositions: 1,
        payoutPercentages: [100],
        bountyPercentPerElim: 10,
        turnTimeoutMs: 30_000,
      },
      {
        onPayoutReady: (_id, ev) => payouts.push(ev),
      }
    );

    engine.joinSeat(P1, 150_000_000n);
    engine.joinSeat(P2, 100_000_000n);
    engine.startHand();

    // Request cashout mid-hand -> queues for hand end
    const queued = engine.requestCashout(P1);
    expect(queued.immediate).toBe(false);

    // P1 folds (SB posted 1M -> P2 wins 3M total, P1 ends with 149M)
    engine.act(P1, "fold");
    expect(engine.getSeat(P1)).toBeNull();
    expect(payouts).toHaveLength(1);
    expect(payouts[0].player).toBe(P1);
    expect(payouts[0].amount).toBe(149_000_000n);

    // P2 cashes out immediately between hands
    const immediate = engine.requestCashout(P2);
    expect(immediate.immediate).toBe(true);
    expect(immediate.amount).toBe(101_000_000n);
    expect(payouts).toHaveLength(2);

    engine.dispose();
  });
});
