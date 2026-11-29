import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { parseCard } from "../src/engine/cards.js";
import { evaluateBestHand } from "../src/engine/evaluator.js";
import { calculateSidePots, distributePots } from "../src/engine/pots.js";

const ALICE = "0x1111111111111111111111111111111111111111" as Address;
const BOB = "0x2222222222222222222222222222222222222222" as Address;
const CAROL = "0x3333333333333333333333333333333333333333" as Address;
const DAVE = "0x4444444444444444444444444444444444444444" as Address;

const cards = (codes: string[]) => codes.map(parseCard);

describe("Side-Pot Calculator & Distributor", () => {
  it("calculates main and multiple side pots accurately including folded bets and uncalled excess", () => {
    const pots = calculateSidePots([
      { address: ALICE, handBet: 100n, folded: false },
      { address: BOB, handBet: 250n, folded: true },
      { address: CAROL, handBet: 400n, folded: false },
      { address: DAVE, handBet: 700n, folded: false },
    ]);

    // Main pot: 4 * 100 = 400 (eligible: Alice, Carol, Dave)
    // Side pot 1: (250-100)*3 + (400-250)*2 = 450 + 300 = 750 (eligible: Carol, Dave)
    // Uncalled excess: (700-400) = 300 (eligible: Dave only)
    expect(pots).toHaveLength(3);
    expect(pots[0]).toEqual({
      amount: 400n,
      eligiblePlayers: [ALICE, CAROL, DAVE].sort(),
    });
    expect(pots[1]).toEqual({
      amount: 750n,
      eligiblePlayers: [CAROL, DAVE].sort(),
    });
    expect(pots[2]).toEqual({
      amount: 300n,
      eligiblePlayers: [DAVE],
    });
  });

  it("awards main pot to shortest stack and side pot to second-best hand", () => {
    const board = cards(["Kh", "7d", "2c", "9s", "4h"]);
    const evals = new Map([
      [ALICE, evaluateBestHand([...cards(["As", "Ac"]), ...board])], // Pair of Aces (wins main pot)
      [CAROL, evaluateBestHand([...cards(["Kd", "Qc"]), ...board])], // Pair of Kings (wins side pot 1)
      [DAVE, evaluateBestHand([...cards(["Jh", "Td"]), ...board])], // Jack high (gets uncalled excess back)
    ]);

    const pots = calculateSidePots([
      { address: ALICE, handBet: 100n, folded: false },
      { address: BOB, handBet: 250n, folded: true },
      { address: CAROL, handBet: 400n, folded: false },
      { address: DAVE, handBet: 700n, folded: false },
    ]);

    const { payouts } = distributePots(pots, evals, [ALICE, BOB, CAROL, DAVE]);
    expect(payouts.get(ALICE)).toBe(400n);
    expect(payouts.get(CAROL)).toBe(750n);
    expect(payouts.get(DAVE)).toBe(300n);
    expect(payouts.get(BOB)).toBeUndefined();
  });

  it("allocates odd chip remainder clockwise from left of dealer on split pots", () => {
    const board = cards(["As", "Kd", "Qc", "Jh", "Ts"]);
    const evals = new Map([
      [ALICE, evaluateBestHand([...cards(["2c", "3d"]), ...board])],
      [CAROL, evaluateBestHand([...cards(["4h", "5s"]), ...board])],
    ]);

    const pots = [{ amount: 101n, eligiblePlayers: [ALICE, CAROL] }];
    // Carol sits closer clockwise to the left of dealer than Alice
    const { payouts } = distributePots(pots, evals, [CAROL, ALICE]);
    expect(payouts.get(CAROL)).toBe(51n);
    expect(payouts.get(ALICE)).toBe(50n);
  });
});
