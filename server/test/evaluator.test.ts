import { describe, expect, it } from "vitest";
import { parseCard } from "../src/engine/cards.js";
import { compareEvaluatedHands, evaluateBestHand } from "../src/engine/evaluator.js";
import { HandCategory } from "../src/types/poker.js";

const hand = (codes: string[]) => codes.map(parseCard);

describe("Texas Hold'em Hand Evaluator", () => {
  it("correctly identifies all 9 hand categories in descending rank order", () => {
    const royalFlush = evaluateBestHand(hand(["As", "Ks", "Qs", "Js", "Ts", "2c", "3d"]));
    const steelWheel = evaluateBestHand(hand(["5h", "4h", "3h", "2h", "Ah", "Kd", "Qs"]));
    const quads = evaluateBestHand(hand(["9c", "9d", "9h", "9s", "As", "2d", "3c"]));
    const fullHouse = evaluateBestHand(hand(["Kc", "Kd", "Kh", "Tc", "Td", "2s", "4h"]));
    const flush = evaluateBestHand(hand(["Ad", "Jd", "8d", "5d", "3d", "Kh", "Qc"]));
    const broadwayStraight = evaluateBestHand(hand(["As", "Kd", "Qc", "Jh", "Ts", "2d", "3c"]));
    const wheelStraight = evaluateBestHand(hand(["Ah", "2d", "3c", "4s", "5h", "Kc", "9d"]));
    const trips = evaluateBestHand(hand(["Qc", "Qd", "Qh", "As", "8d", "3c", "2s"]));
    const twoPair = evaluateBestHand(hand(["Ac", "Ad", "Js", "Jh", "9c", "4d", "2s"]));
    const onePair = evaluateBestHand(hand(["Tc", "Td", "As", "Kd", "7h", "3c", "2s"]));
    const highCard = evaluateBestHand(hand(["As", "Kd", "Jc", "9h", "6s", "4d", "2c"]));

    expect(royalFlush.category).toBe(HandCategory.StraightFlush);
    expect(royalFlush.description).toBe("Royal Flush");
    expect(steelWheel.category).toBe(HandCategory.StraightFlush);
    expect(quads.category).toBe(HandCategory.FourOfAKind);
    expect(fullHouse.category).toBe(HandCategory.FullHouse);
    expect(flush.category).toBe(HandCategory.Flush);
    expect(broadwayStraight.category).toBe(HandCategory.Straight);
    expect(wheelStraight.category).toBe(HandCategory.Straight);
    expect(trips.category).toBe(HandCategory.ThreeOfAKind);
    expect(twoPair.category).toBe(HandCategory.TwoPair);
    expect(onePair.category).toBe(HandCategory.OnePair);
    expect(highCard.category).toBe(HandCategory.HighCard);

    const ordered = [
      royalFlush,
      steelWheel,
      quads,
      fullHouse,
      flush,
      broadwayStraight,
      wheelStraight,
      trips,
      twoPair,
      onePair,
      highCard,
    ];

    for (let i = 0; i < ordered.length - 1; i++) {
      expect(compareEvaluatedHands(ordered[i], ordered[i + 1])).toBeGreaterThan(0);
    }
  });

  it("breaks ties accurately via kickers and recognizes chopped board plays", () => {
    const acePairKingKicker = evaluateBestHand(hand(["As", "Ad", "Kh", "9c", "7d", "4s", "2c"]));
    const acePairQueenKicker = evaluateBestHand(hand(["Ac", "Ah", "Qd", "9s", "7c", "4h", "2d"]));
    expect(compareEvaluatedHands(acePairKingKicker, acePairQueenKicker)).toBeGreaterThan(0);

    // Both players play the board straight (T-J-Q-K-A)
    const p1 = evaluateBestHand(hand(["2c", "3d", "As", "Kh", "Qd", "Jc", "Ts"]));
    const p2 = evaluateBestHand(hand(["4h", "5s", "As", "Kh", "Qd", "Jc", "Ts"]));
    expect(compareEvaluatedHands(p1, p2)).toBe(0);
  });

  it("ignores lower pair when choosing best 5 of 7 with three pairs on board+hand", () => {
    const threePairs = evaluateBestHand(hand(["As", "Ad", "Ks", "Kd", "Qc", "Qh", "2s"]));
    expect(threePairs.category).toBe(HandCategory.TwoPair);
    expect(threePairs.tiebreakers).toEqual([14, 13, 12]);
  });
});
