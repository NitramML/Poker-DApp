import { HandCategory, type Card, type EvaluatedHand } from "../types/poker.js";

const RANK_PLURAL: Record<number, string> = {
  2: "Twos",
  3: "Threes",
  4: "Fours",
  5: "Fives",
  6: "Sixes",
  7: "Sevens",
  8: "Eights",
  9: "Nines",
  10: "Tens",
  11: "Jacks",
  12: "Queens",
  13: "Kings",
  14: "Aces",
};

const RANK_SINGULAR: Record<number, string> = {
  2: "Two",
  3: "Three",
  4: "Four",
  5: "Five",
  6: "Six",
  7: "Seven",
  8: "Eight",
  9: "Nine",
  10: "Ten",
  11: "Jack",
  12: "Queen",
  13: "King",
  14: "Ace",
};

const CATEGORY_NAMES: Record<HandCategory, string> = {
  [HandCategory.HighCard]: "High Card",
  [HandCategory.OnePair]: "One Pair",
  [HandCategory.TwoPair]: "Two Pair",
  [HandCategory.ThreeOfAKind]: "Three of a Kind",
  [HandCategory.Straight]: "Straight",
  [HandCategory.Flush]: "Flush",
  [HandCategory.FullHouse]: "Full House",
  [HandCategory.FourOfAKind]: "Four of a Kind",
  [HandCategory.StraightFlush]: "Straight Flush",
};

function encodeScore(category: HandCategory, tiebreakers: number[]): number {
  const [t0 = 0, t1 = 0, t2 = 0, t3 = 0, t4 = 0] = tiebreakers;
  return (category << 20) | (t0 << 16) | (t1 << 12) | (t2 << 8) | (t3 << 4) | t4;
}

function getStraightHigh(sortedDescUniqueRanks: number[]): number | null {
  if (sortedDescUniqueRanks.length !== 5) {
    return null;
  }
  if (sortedDescUniqueRanks[0] - sortedDescUniqueRanks[4] === 4) {
    return sortedDescUniqueRanks[0];
  }
  // Wheel straight: A-5-4-3-2
  if (
    sortedDescUniqueRanks[0] === 14 &&
    sortedDescUniqueRanks[1] === 5 &&
    sortedDescUniqueRanks[2] === 4 &&
    sortedDescUniqueRanks[3] === 3 &&
    sortedDescUniqueRanks[4] === 2
  ) {
    return 5;
  }
  return null;
}

export function evaluate5Cards(cards: Card[]): EvaluatedHand {
  if (cards.length !== 5) {
    throw new Error(`evaluate5Cards requires exactly 5 cards, received ${cards.length}`);
  }

  const sorted = [...cards].sort((a, b) => b.rank - a.rank);
  const isFlush = sorted.every((c) => c.suit === sorted[0].suit);

  const freqMap = new Map<number, number>();
  for (const c of sorted) {
    freqMap.set(c.rank, (freqMap.get(c.rank) ?? 0) + 1);
  }

  const groups = Array.from(freqMap.entries())
    .map(([rank, count]) => ({ rank, count }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : b.rank - a.rank));

  const uniqueRanks = groups.length === 5 ? sorted.map((c) => c.rank) : [];
  const straightHigh = getStraightHigh(uniqueRanks);

  let category: HandCategory;
  let tiebreakers: number[];
  let description: string;

  if (isFlush && straightHigh !== null) {
    category = HandCategory.StraightFlush;
    tiebreakers = [straightHigh];
    description =
      straightHigh === 14 ? "Royal Flush" : `Straight Flush, ${RANK_SINGULAR[straightHigh]} high`;
  } else if (groups[0].count === 4) {
    category = HandCategory.FourOfAKind;
    tiebreakers = [groups[0].rank, groups[1].rank];
    description = `Four of a Kind, ${RANK_PLURAL[groups[0].rank]}`;
  } else if (groups[0].count === 3 && groups[1].count === 2) {
    category = HandCategory.FullHouse;
    tiebreakers = [groups[0].rank, groups[1].rank];
    description = `Full House, ${RANK_PLURAL[groups[0].rank]} full of ${RANK_PLURAL[groups[1].rank]}`;
  } else if (isFlush) {
    category = HandCategory.Flush;
    tiebreakers = sorted.map((c) => c.rank);
    description = `Flush, ${RANK_SINGULAR[sorted[0].rank]} high`;
  } else if (straightHigh !== null) {
    category = HandCategory.Straight;
    tiebreakers = [straightHigh];
    description = `Straight, ${RANK_SINGULAR[straightHigh]} high`;
  } else if (groups[0].count === 3) {
    category = HandCategory.ThreeOfAKind;
    tiebreakers = [groups[0].rank, groups[1].rank, groups[2].rank];
    description = `Three of a Kind, ${RANK_PLURAL[groups[0].rank]}`;
  } else if (groups[0].count === 2 && groups[1].count === 2) {
    category = HandCategory.TwoPair;
    tiebreakers = [groups[0].rank, groups[1].rank, groups[2].rank];
    description = `Two Pair, ${RANK_PLURAL[groups[0].rank]} & ${RANK_PLURAL[groups[1].rank]}`;
  } else if (groups[0].count === 2) {
    category = HandCategory.OnePair;
    tiebreakers = [groups[0].rank, groups[1].rank, groups[2].rank, groups[3].rank];
    description = `Pair of ${RANK_PLURAL[groups[0].rank]}`;
  } else {
    category = HandCategory.HighCard;
    tiebreakers = sorted.map((c) => c.rank);
    description = `High Card, ${RANK_SINGULAR[sorted[0].rank]}`;
  }

  return {
    category,
    categoryName: CATEGORY_NAMES[category],
    description,
    tiebreakers,
    score: encodeScore(category, tiebreakers),
    bestFive: sorted,
  };
}

/**
 * Evaluates the best 5-card Texas Hold'em hand from 5, 6, or 7 cards.
 */
export function evaluateBestHand(cards: Card[]): EvaluatedHand {
  if (cards.length < 5 || cards.length > 7) {
    throw new Error(`evaluateBestHand requires 5 to 7 cards, received ${cards.length}`);
  }
  if (cards.length === 5) {
    return evaluate5Cards(cards);
  }

  let best: EvaluatedHand | null = null;
  const n = cards.length;
  for (let a = 0; a < n - 4; a++) {
    for (let b = a + 1; b < n - 3; b++) {
      for (let c = b + 1; c < n - 2; c++) {
        for (let d = c + 1; d < n - 1; d++) {
          for (let e = d + 1; e < n; e++) {
            const evaluated = evaluate5Cards([cards[a], cards[b], cards[c], cards[d], cards[e]]);
            if (!best || evaluated.score > best.score) {
              best = evaluated;
            }
          }
        }
      }
    }
  }
  return best!;
}

export function compareEvaluatedHands(a: EvaluatedHand, b: EvaluatedHand): number {
  return a.score - b.score;
}
