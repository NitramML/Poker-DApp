export type Suit = "c" | "d" | "h" | "s";
export type Rank = 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14;

export interface Card {
  rank: Rank;
  suit: Suit;
  code: string;
}

export type GameMode = "cash" | "bounty" | "tournament";
export type TableStatus = "waiting" | "running" | "finished";
export type Street = "waiting" | "preflop" | "flop" | "turn" | "river" | "showdown";
export type PlayerActionType = "fold" | "check" | "call" | "bet" | "raise" | "allin";

export interface HandCommitReveal {
  handNumber: number;
  seedCommitment: `0x${string}`;
  serverSeed?: `0x${string}`;
  deckOrder?: string[];
}

export interface PublicSeatView {
  seatIndex: number;
  address: `0x${string}`;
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
  onChainTableId: `0x${string}`;
  name: string;
  mode: GameMode;
  creator: `0x${string}`;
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
  sidePots: Array<{ amount: string; eligiblePlayers: `0x${string}`[] }>;
  communityCards: Card[];
  dealerSeat: number | null;
  smallBlindSeat: number | null;
  bigBlindSeat: number | null;
  activeSeat: number | null;
  turnDeadline: number | null;
  currentBet: string;
  minRaiseTo: string;
  seats: Array<PublicSeatView | null>;
  seedCommitment: `0x${string}` | null;
  lastReveal: HandCommitReveal | null;
  lastHandResult: {
    handNumber: number;
    reason: "fold" | "showdown";
    pots: Array<{
      potIndex: number;
      amount: string;
      winners: Array<{
        address: `0x${string}`;
        share: string;
        handDescription?: string;
        bestFive?: Card[];
      }>;
    }>;
    revealedHands: Array<{
      address: `0x${string}`;
      holeCards: Card[];
      handDescription?: string;
    }>;
    eliminatedPlayers: Array<{
      address: `0x${string}`;
      eliminatedBy: `0x${string}`[];
      bountyPerElim: string;
      finishRank: number;
    }>;
  } | null;
}

export interface LobbyTableSummary {
  id: string;
  onChainTableId: `0x${string}`;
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

export interface PayoutVoucherView {
  tableId: `0x${string}`;
  player: `0x${string}`;
  amount: string;
  nonce: string;
  signature: `0x${string}`;
  reason: "cashout" | "bounty" | "tournament" | "bounty_and_prize";
  createdAt: number;
}
