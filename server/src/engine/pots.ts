import type { Address } from "viem";
import type { EvaluatedHand, SidePot } from "../types/poker.js";

export interface PotContributionInput {
  address: Address;
  handBet: bigint;
  folded: boolean;
}

function sameEligibility(a: Address[], b: Address[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Computes main pot + side pots from all players' total contributions in the hand.
 * Contested layers with identical eligible non-folded contenders are merged.
 * Uncalled single-player excess bets also appear cleanly with 1 eligible player so they return 100% to that player.
 */
export function calculateSidePots(contributions: PotContributionInput[]): SidePot[] {
  const activeContribs = contributions.filter((c) => c.handBet > 0n);
  if (activeContribs.length === 0) {
    return [];
  }

  const levels = Array.from(new Set(activeContribs.map((c) => c.handBet))).sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0
  );

  const pots: SidePot[] = [];
  let previousLevel = 0n;

  for (const level of levels) {
    const slice = level - previousLevel;
    if (slice <= 0n) continue;

    let layerAmount = 0n;
    const eligible: Address[] = [];

    for (const player of activeContribs) {
      if (player.handBet >= level) {
        layerAmount += slice;
        if (!player.folded) {
          eligible.push(player.address);
        }
      }
    }

    previousLevel = level;
    if (layerAmount === 0n) continue;

    eligible.sort();

    if (eligible.length === 0) {
      // Edge case: folded player had highest contribution? Merge into previous pot if present.
      if (pots.length > 0) {
        pots[pots.length - 1].amount += layerAmount;
      }
      continue;
    }

    const lastPot = pots[pots.length - 1];
    if (lastPot && sameEligibility(lastPot.eligiblePlayers, eligible)) {
      lastPot.amount += layerAmount;
    } else {
      pots.push({
        amount: layerAmount,
        eligiblePlayers: eligible,
      });
    }
  }

  return pots;
}

export interface PotDistributionResult {
  payouts: Map<Address, bigint>;
  potWinners: Array<{
    potIndex: number;
    amount: bigint;
    winners: Array<{
      address: Address;
      share: bigint;
      handDescription?: string;
    }>;
  }>;
}

/**
 * Distributes each side pot among the eligible contenders with the highest EvaluatedHand score.
 * Remainder (odd chips / micro-USDC) goes in order starting from the first seat clockwise to the left of the dealer.
 */
export function distributePots(
  pots: SidePot[],
  evaluations: Map<Address, EvaluatedHand>,
  clockwiseOrderFromLeftOfDealer: Address[]
): PotDistributionResult {
  const payouts = new Map<Address, bigint>();
  const potWinners: PotDistributionResult["potWinners"] = [];

  for (let idx = 0; idx < pots.length; idx++) {
    const pot = pots[idx];
    if (pot.amount <= 0n || pot.eligiblePlayers.length === 0) continue;

    if (pot.eligiblePlayers.length === 1) {
      const solo = pot.eligiblePlayers[0];
      payouts.set(solo, (payouts.get(solo) ?? 0n) + pot.amount);
      potWinners.push({
        potIndex: idx,
        amount: pot.amount,
        winners: [
          {
            address: solo,
            share: pot.amount,
            handDescription: evaluations.get(solo)?.description,
          },
        ],
      });
      continue;
    }

    let bestScore = -1;
    let tiedWinners: Address[] = [];

    for (const addr of pot.eligiblePlayers) {
      const ev = evaluations.get(addr);
      if (!ev) continue;
      if (ev.score > bestScore) {
        bestScore = ev.score;
        tiedWinners = [addr];
      } else if (ev.score === bestScore) {
        tiedWinners.push(addr);
      }
    }

    // Order tied winners clockwise starting left of dealer for odd-chip allocation
    const orderedWinners = clockwiseOrderFromLeftOfDealer.filter((addr) =>
      tiedWinners.includes(addr)
    );
    const winners = orderedWinners.length === tiedWinners.length ? orderedWinners : tiedWinners;

    const count = BigInt(winners.length);
    const baseShare = pot.amount / count;
    let remainder = pot.amount % count;

    const summaryWinners: Array<{
      address: Address;
      share: bigint;
      handDescription?: string;
    }> = [];

    for (const winner of winners) {
      const odd = remainder > 0n ? 1n : 0n;
      if (remainder > 0n) remainder -= 1n;
      const totalShare = baseShare + odd;
      payouts.set(winner, (payouts.get(winner) ?? 0n) + totalShare);
      summaryWinners.push({
        address: winner,
        share: totalShare,
        handDescription: evaluations.get(winner)?.description,
      });
    }

    potWinners.push({
      potIndex: idx,
      amount: pot.amount,
      winners: summaryWinners,
    });
  }

  return { payouts, potWinners };
}
