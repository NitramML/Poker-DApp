import type { Address, Hex } from "viem";

export type Suit = "c" | "d" | "h" | "s";
export type Rank = 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14;

export interface Card {
  rank: Rank;
  suit: Suit;
  code: string;
}

export enum HandCategory {
  HighCard = 0,
  OnePair = 1,
  TwoPair = 2,
  ThreeOfAKind = 3,
  Straight = 4,
  Flush = 5,
  FullHouse = 6,
  FourOfAKind = 7,
  StraightFlush = 8,
}

export interface EvaluatedHand {
  category: HandCategory;
  categoryName: string;
  description: string;
  tiebreakers: number[];
  score: number;
  bestFive: Card[];
}

export type GameMode = "cash" | "bounty" | "tournament";

export type TableStatus = "waiting" | "running" | "finished";

export type Street = "waiting" | "preflop" | "flop" | "turn" | "river" | "showdown";

export type PlayerActionType = "fold" | "check" | "call" | "bet" | "raise" | "allin";

export interface SeatPlayer {
  address: Address;
  seatIndex: number;
  chips: bigint;
  startingHandChips: bigint;
  handBet: bigint;
  streetBet: bigint;
  folded: boolean;
  allIn: boolean;
  hasActed: boolean;
  eliminated: boolean;
  finishRank: number | null;
  earnedBounty: bigint;
  connected: boolean;
  sittingOut: boolean;
  holeCards: Card[];
  depositedUsdc: bigint;
}

export interface SidePot {
  amount: bigint;
  eligiblePlayers: Address[];
}

export interface HandCommitReveal {
  handNumber: number;
  seedCommitment: Hex;
  serverSeed?: Hex;
  deckOrder?: string[];
}

export interface PayoutVoucher {
  tableId: Hex;
  player: Address;
  amount: bigint;
  nonce: bigint;
  signature: Hex;
  reason: "cashout" | "bounty" | "tournament" | "bounty_and_prize";
  createdAt: number;
}

export interface TableConfig {
  id: string;
  onChainTableId: Hex;
  name: string;
  mode: GameMode;
  creator: Address;
  buyIn: bigint; // 6-decimal USDC base units
  maxPlayers: number; // 2..7
  smallBlind: bigint;
  bigBlind: bigint;
  startingStack: bigint;
  blindIntervalSeconds: number; // Tournament escalating blind interval
  paidPositions: number; // Tournament paid ranks
  payoutPercentages: number[]; // Must sum to 100
  bountyPercentPerElim: number; // Bounty % of total pool per elimination
  turnTimeoutMs: number;
}

export interface TableState {
  config: TableConfig;
  status: TableStatus;
  street: Street;
  handNumber: number;
  dealerSeat: number | null;
  smallBlindSeat: number | null;
  bigBlindSeat: number | null;
  activeSeat: number | null;
  turnDeadline: number | null;
  currentBet: bigint;
  lastRaiseSize: bigint;
  minFullRaiseTo: bigint;
  communityCards: Card[];
  deck: Card[];
  deckCursor: number;
  seats: Array<SeatPlayer | null>; // fixed length = maxPlayers (up to 7)
  eliminationOrder: Address[];
  totalBuyInPool: bigint;
  blindLevel: number;
  nextBlindIncreaseAt: number | null;
  currentCommit: HandCommitReveal | null;
  lastReveal: HandCommitReveal | null;
  lastHandResult: HandResultSummary | null;
  createdAt: number;
}

export interface PotWinSummary {
  potIndex: number;
  amount: bigint;
  winners: Array<{
    address: Address;
    share: bigint;
    handDescription?: string;
    bestFive?: Card[];
  }>;
}

export interface HandResultSummary {
  handNumber: number;
  reason: "fold" | "showdown";
  pots: PotWinSummary[];
  revealedHands: Array<{
    address: Address;
    holeCards: Card[];
    evaluation?: EvaluatedHand;
  }>;
  eliminatedPlayers: Array<{
    address: Address;
    eliminatedBy: Address[];
    bountyPerElim: bigint;
    finishRank: number;
  }>;
  reveal: HandCommitReveal;
}

export interface PublicSeatView {
  seatIndex: number;
  address: Address;
  chips: string;
  streetBet: string;
  handBet: string;
  folded: boolean;
  allIn: boolean;
  eliminated: boolean;
  finishRank: number | null;
  earnedBounty: string;
  connected: boolean;
  sittingOut: boolean;
  hasCards: boolean;
}

export interface PublicTableView {
  id: string;
  onChainTableId: Hex;
  name: string;
  mode: GameMode;
  creator: Address;
  status: TableStatus;
  street: Street;
  handNumber: number;
  buyIn: string;
  maxPlayers: number;
  currentPlayers: number;
  smallBlind: string;
  bigBlind: string;
  startingStack: string;
  blindLevel: number;
  blindIntervalSeconds: number;
  nextBlindIncreaseAt: number | null;
  paidPositions: number;
  payoutPercentages: number[];
  bountyPercentPerElim: number;
  totalBuyInPool: string;
  potTotal: string;
  sidePots: Array<{ amount: string; eligiblePlayers: Address[] }>;
  communityCards: Card[];
  dealerSeat: number | null;
  smallBlindSeat: number | null;
  bigBlindSeat: number | null;
  activeSeat: number | null;
  turnDeadline: number | null;
  currentBet: string;
  minRaiseTo: string;
  seats: Array<PublicSeatView | null>;
  seedCommitment: Hex | null;
  lastReveal: HandCommitReveal | null;
  lastHandResult: {
    handNumber: number;
    reason: "fold" | "showdown";
    pots: Array<{
      potIndex: number;
      amount: string;
      winners: Array<{
        address: Address;
        share: string;
        handDescription?: string;
        bestFive?: Card[];
      }>;
    }>;
    revealedHands: Array<{
      address: Address;
      holeCards: Card[];
      handDescription?: string;
    }>;
    eliminatedPlayers: Array<{
      address: Address;
      eliminatedBy: Address[];
      bountyPerElim: string;
      finishRank: number;
    }>;
  } | null;
}

export interface LobbyTableSummary {
  id: string;
  onChainTableId: Hex;
  name: string;
  mode: GameMode;
  status: TableStatus;
  buyIn: string;
  smallBlind: string;
  bigBlind: string;
  currentPlayers: number;
  maxPlayers: number;
  paidPositions: number;
  payoutPercentages: number[];
  bountyPercentPerElim: number;
  createdAt: number;
}
