import { randomBytes } from "node:crypto";
import { encodePacked, keccak256, type Hex } from "viem";
import type { Card, Rank, Suit } from "../types/poker.js";

const SUITS: readonly Suit[] = ["c", "d", "h", "s"];
const RANKS: readonly Rank[] = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];

const RANK_CHARS: Record<Rank, string> = {
  2: "2",
  3: "3",
  4: "4",
  5: "5",
  6: "6",
  7: "7",
  8: "8",
  9: "9",
  10: "T",
  11: "J",
  12: "Q",
  13: "K",
  14: "A",
};

const CHAR_TO_RANK: Record<string, Rank> = {
  "2": 2,
  "3": 3,
  "4": 4,
  "5": 5,
  "6": 6,
  "7": 7,
  "8": 8,
  "9": 9,
  T: 10,
  J: 11,
  Q: 12,
  K: 13,
  A: 14,
};

export function formatCardCode(rank: Rank, suit: Suit): string {
  return `${RANK_CHARS[rank]}${suit}`;
}

export function parseCard(code: string): Card {
  if (code.length !== 2) {
    throw new Error(`Invalid card code: ${code}`);
  }
  const rankChar = code[0].toUpperCase();
  const suitChar = code[1].toLowerCase() as Suit;
  const rank = CHAR_TO_RANK[rankChar];
  if (!rank || !SUITS.includes(suitChar)) {
    throw new Error(`Invalid card code: ${code}`);
  }
  return { rank, suit: suitChar, code: `${rankChar}${suitChar}` };
}

export function createStandardDeck(): Card[] {
  const deck: Card[] = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      deck.push({
        rank,
        suit,
        code: formatCardCode(rank, suit),
      });
    }
  }
  return deck;
}

export function generateServerSeed(): Hex {
  return `0x${randomBytes(32).toString("hex")}`;
}

export function computeSeedCommitment(serverSeed: Hex): Hex {
  return keccak256(serverSeed);
}

/**
 * Deterministically shuffles a fresh 52-card deck using Fisher-Yates seeded by
 * keccak256(abi.encodePacked(serverSeed, uint256(i))).
 */
export function shuffleDeckWithSeed(serverSeed: Hex): Card[] {
  const deck = createStandardDeck();
  for (let i = deck.length - 1; i > 0; i--) {
    const entropy = keccak256(encodePacked(["bytes32", "uint256"], [serverSeed, BigInt(i)]));
    const j = Number(BigInt(entropy) % BigInt(i + 1));
    const tmp = deck[i];
    deck[i] = deck[j];
    deck[j] = tmp;
  }
  return deck;
}

/**
 * Verifies a commit-reveal shuffle post-hand:
 * 1. Confirms keccak256(serverSeed) === expectedCommitment
 * 2. Recomputes the deck from serverSeed and compares every card position.
 */
export function verifyShuffle(
  serverSeed: Hex,
  expectedCommitment: Hex,
  observedDeckOrder: string[]
): boolean {
  if (computeSeedCommitment(serverSeed).toLowerCase() !== expectedCommitment.toLowerCase()) {
    return false;
  }
  const recomputed = shuffleDeckWithSeed(serverSeed);
  if (recomputed.length !== observedDeckOrder.length) {
    return false;
  }
  for (let i = 0; i < recomputed.length; i++) {
    if (recomputed[i].code !== observedDeckOrder[i]) {
      return false;
    }
  }
  return true;
}
