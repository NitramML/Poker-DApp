import type { Address } from "viem";
import type { PotWinSummary } from "../types/poker.js";

export function validatePayoutPercentages(
  paidPositions: number,
  payoutPercentages: number[]
): void {
  if (paidPositions < 1) {
    throw new Error("paidPositions must be at least 1");
  }
  if (payoutPercentages.length !== paidPositions) {
    throw new Error(
      `payoutPercentages length (${payoutPercentages.length}) must match paidPositions (${paidPositions})`
    );
  }
  let sum = 0;
  for (const pct of payoutPercentages) {
    if (!Number.isInteger(pct) || pct <= 0) {
      throw new Error(`Invalid payout percentage: ${pct}`);
    }
    sum += pct;
  }
  if (sum !== 100) {
    throw new Error(`payoutPercentages must sum to 100, got ${sum}`);
  }
}

export function validateBountyConfiguration(
  playerCount: number,
  bountyPercentPerElim: number
): void {
  if (playerCount < 2) {
    throw new Error("At least 2 players required");
  }
  if (bountyPercentPerElim <= 0 || !Number.isFinite(bountyPercentPerElim)) {
    throw new Error(`Invalid bountyPercentPerElim: ${bountyPercentPerElim}`);
  }
  const maxBountyTotalPct = (playerCount - 1) * bountyPercentPerElim;
  if (maxBountyTotalPct > 100) {
    throw new Error(
      `Total bounty pool (${maxBountyTotalPct}%) exceeds 100% for ${playerCount} players`
    );
  }
}

/**
 * Splits a pool across paid positions [1..paidPositions] with 0 rounding dust lost
 * (any remainder micro-USDC is assigned to 1st place).
 */
export function computePrizeSchedule(
  prizePool: bigint,
  paidPositions: number,
  payoutPercentages: number[]
): Map<number, bigint> {
  validatePayoutPercentages(paidPositions, payoutPercentages);

  const schedule = new Map<number, bigint>();
  if (prizePool === 0n) {
    for (let rank = 1; rank <= paidPositions; rank++) {
      schedule.set(rank, 0n);
    }
    return schedule;
  }

  let distributed = 0n;
  for (let i = 1; i < payoutPercentages.length; i++) {
    const rank = i + 1;
    const share = (prizePool * BigInt(payoutPercentages[i])) / 100n;
    schedule.set(rank, share);
    distributed += share;
  }

  // 1st place absorbs any integer truncation remainder so sum(prizes) === prizePool
  schedule.set(1, prizePool - distributed);
  return schedule;
}

export interface BountyPoolBreakdown {
  totalPool: bigint;
  bountyPerElim: bigint;
  totalBountyReserve: bigint;
  placementPool: bigint;
}

export function computeBountyBreakdown(
  totalPool: bigint,
  playerCount: number,
  bountyPercentPerElim: number
): BountyPoolBreakdown {
  validateBountyConfiguration(playerCount, bountyPercentPerElim);

  // Convert percentage (supports decimals up to 2 decimal places via bps)
  const bps = BigInt(Math.round(bountyPercentPerElim * 100));
  const bountyPerElim = (totalPool * bps) / 10_000n;
  const totalBountyReserve = bountyPerElim * BigInt(playerCount - 1);
  const placementPool = totalPool - totalBountyReserve;

  return {
    totalPool,
    bountyPerElim,
    totalBountyReserve,
    placementPool,
  };
}

export interface EliminatedCandidate {
  address: Address;
  startingHandChips: bigint;
  handBet: bigint;
}

/**
 * Orders simultaneously eliminated players by starting-hand chip stack ascending
 * (smallest initial stack busts first -> worse finishing rank; identical stacks tie).
 * Returns grouped ranks and exact rank-assigned placement prizes.
 */
export function assignSimultaneousRanksAndPrizes(
  eliminated: EliminatedCandidate[],
  survivingCount: number,
  prizeSchedule: Map<number, bigint>
): Array<{ address: Address; finishRank: number; placementPrize: bigint }> {
  if (eliminated.length === 0) return [];

  // Sort ascending by startingHandChips so smallest stack gets lowest finishing rank (largest rank number)
  const sorted = [...eliminated].sort((a, b) =>
    a.startingHandChips < b.startingHandChips
      ? -1
      : a.startingHandChips > b.startingHandChips
        ? 1
        : 0
  );

  // Assign ranks from worst (survivingCount + sorted.length) down to best (survivingCount + 1)
  const results: Array<{ address: Address; finishRank: number; placementPrize: bigint }> = [];
  let idx = 0;
  while (idx < sorted.length) {
    let tieEnd = idx + 1;
    while (
      tieEnd < sorted.length &&
      sorted[tieEnd].startingHandChips === sorted[idx].startingHandChips
    ) {
      tieEnd++;
    }

    const tieGroupSize = tieEnd - idx;
    const bestRankInTie = survivingCount + sorted.length - (tieEnd - 1);

    let combinedPrize = 0n;
    for (let offset = 0; offset < tieGroupSize; offset++) {
      const rank = survivingCount + sorted.length - (idx + offset);
      combinedPrize += prizeSchedule.get(rank) ?? 0n;
    }

    const basePrize = combinedPrize / BigInt(tieGroupSize);
    let remainder = combinedPrize % BigInt(tieGroupSize);

    for (let k = idx; k < tieEnd; k++) {
      const odd = remainder > 0n ? 1n : 0n;
      if (remainder > 0n) remainder -= 1n;
      results.push({
        address: sorted[k].address,
        finishRank: bestRankInTie,
        placementPrize: basePrize + odd,
      });
    }

    idx = tieEnd;
  }

  return results;
}

/**
 * Finds the eliminator(s) for a busted player from pot win summaries and splits `bountyPerElim`.
 * The eliminator(s) are the winner(s) of the last (highest) pot the busted player contributed to.
 */
export function resolveEliminatorsAndBountySplit(
  bustedPlayer: Address,
  potWins: PotWinSummary[],
  eligibleByPot: Address[][],
  bountyPerElim: bigint,
  clockwiseOrderFromLeftOfDealer: Address[]
): { eliminators: Address[]; shares: Map<Address, bigint> } {
  let targetPotIndex = -1;
  for (let i = eligibleByPot.length - 1; i >= 0; i--) {
    if (eligibleByPot[i].includes(bustedPlayer)) {
      targetPotIndex = i;
      break;
    }
  }

  const targetSummary =
    potWins.find((p) => p.potIndex === targetPotIndex) ?? potWins[potWins.length - 1];
  const rawWinners = targetSummary
    ? targetSummary.winners.map((w) => w.address).filter((addr) => addr !== bustedPlayer)
    : [];

  const ordered = clockwiseOrderFromLeftOfDealer.filter((addr) => rawWinners.includes(addr));
  const eliminators = ordered.length === rawWinners.length ? ordered : rawWinners;

  const shares = new Map<Address, bigint>();
  if (eliminators.length === 0 || bountyPerElim <= 0n) {
    return { eliminators, shares };
  }

  const count = BigInt(eliminators.length);
  const base = bountyPerElim / count;
  let remainder = bountyPerElim % count;

  for (const winner of eliminators) {
    const odd = remainder > 0n ? 1n : 0n;
    if (remainder > 0n) remainder -= 1n;
    shares.set(winner, (shares.get(winner) ?? 0n) + base + odd);
  }

  return { eliminators, shares };
}
