import { encodePacked, keccak256, type Hex } from "viem";

const SUITS = ["c", "d", "h", "s"] as const;
const RANKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14] as const;

const RANK_CHARS: Record<number, string> = {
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

function createOrderedDeckCodes(): string[] {
  const codes: string[] = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      codes.push(`${RANK_CHARS[rank]}${suit}`);
    }
  }
  return codes;
}

/**
 * Client-side cryptographic verifier mirroring the server's commit-reveal shuffle:
 * 1. Verifies keccak256(serverSeed) === expectedCommitment
 * 2. Recomputes Fisher-Yates deck order from serverSeed and compares card-by-card.
 */
export function verifyShuffleClient(
  serverSeed: Hex,
  expectedCommitment: Hex,
  observedDeckOrder: string[]
): { valid: boolean; reason: string } {
  const computedCommitment = keccak256(serverSeed);
  if (computedCommitment.toLowerCase() !== expectedCommitment.toLowerCase()) {
    return {
      valid: false,
      reason: "Commitment hash mismatch: keccak256(serverSeed) != seedCommitment",
    };
  }

  const deck = createOrderedDeckCodes();
  for (let i = deck.length - 1; i > 0; i--) {
    const entropy = keccak256(
      encodePacked(["bytes32", "uint256"], [serverSeed, BigInt(i)])
    );
    const j = Number(BigInt(entropy) % BigInt(i + 1));
    const tmp = deck[i];
    deck[i] = deck[j];
    deck[j] = tmp;
  }

  if (deck.length !== observedDeckOrder.length) {
    return { valid: false, reason: "Deck length mismatch" };
  }

  for (let i = 0; i < deck.length; i++) {
    if (deck[i] !== observedDeckOrder[i]) {
      return {
        valid: false,
        reason: `Deck mismatch at card index ${i} (${deck[i]} != ${observedDeckOrder[i]})`,
      };
    }
  }

  return {
    valid: true,
    reason: "Verified: commitment matches serverSeed and all 52 deck positions match.",
  };
}
