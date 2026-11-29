import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import {
  computeSeedCommitment,
  generateServerSeed,
  shuffleDeckWithSeed,
  verifyShuffle,
} from "../src/engine/cards.js";
import { PokerTableEngine } from "../src/engine/holdem.js";
import type { HandCommitReveal } from "../src/types/poker.js";

const P1 = "0x1111111111111111111111111111111111111111" as Address;
const P2 = "0x2222222222222222222222222222222222222222" as Address;

describe("Provably Fair Commit-Reveal Shuffling", () => {
  it("produces 52 unique deterministic cards and validates honest vs tampered reveals", () => {
    const seed = generateServerSeed();
    const commitment = computeSeedCommitment(seed);
    const deck = shuffleDeckWithSeed(seed);

    expect(deck).toHaveLength(52);
    const codes = deck.map((c) => c.code);
    expect(new Set(codes).size).toBe(52);

    // Honest verification passes
    expect(verifyShuffle(seed, commitment, codes)).toBe(true);

    // Tampered deck order fails
    const tampered = [...codes];
    [tampered[0], tampered[1]] = [tampered[1], tampered[0]];
    expect(verifyShuffle(seed, commitment, tampered)).toBe(false);

    // Wrong seed fails commitment check
    const wrongSeed = generateServerSeed();
    expect(verifyShuffle(wrongSeed, commitment, codes)).toBe(false);
  });

  it("commits seed hash before dealing hole cards and reveals verifiable seed after hand ends", () => {
    let emittedCommitment: HandCommitReveal | null = null;
    let emittedReveal: HandCommitReveal | null = null;
    const dealtHoleCards = new Map<Address, number>();

    const engine = new PokerTableEngine(
      {
        id: "fair-table",
        onChainTableId: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        name: "Fairness Test",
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
        onHandCommitment: (_tableId, commitment) => {
          expect(dealtHoleCards.size).toBe(0); // Must commit BEFORE dealing
          expect(commitment.serverSeed).toBeUndefined();
          emittedCommitment = commitment;
        },
        onHoleCards: (_tableId, player, cards) => {
          dealtHoleCards.set(player, cards.length);
        },
        onHandReveal: (_tableId, reveal) => {
          emittedReveal = reveal;
        },
      }
    );

    engine.joinSeat(P1, 100_000_000n);
    engine.joinSeat(P2, 100_000_000n);
    engine.startHand();

    expect(emittedCommitment).not.toBeNull();
    expect(engine.getPublicView().seedCommitment).toBe(emittedCommitment!.seedCommitment);
    expect(dealtHoleCards.get(P1)).toBe(2);
    expect(dealtHoleCards.get(P2)).toBe(2);
    expect(emittedReveal).toBeNull();

    // Active actor folds to finish hand
    const actor = engine.state.seats[engine.state.activeSeat!]!;
    engine.act(actor.address, "fold");

    expect(emittedReveal).not.toBeNull();
    expect(emittedReveal!.seedCommitment).toBe(emittedCommitment!.seedCommitment);
    expect(
      verifyShuffle(
        emittedReveal!.serverSeed!,
        emittedCommitment!.seedCommitment,
        emittedReveal!.deckOrder!
      )
    ).toBe(true);

    engine.dispose();
  });
});
