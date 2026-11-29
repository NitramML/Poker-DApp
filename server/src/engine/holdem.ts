import { getAddress, type Address } from "viem";
import {
  computeSeedCommitment,
  generateServerSeed,
  shuffleDeckWithSeed,
} from "./cards.js";
import { evaluateBestHand } from "./evaluator.js";
import {
  assignSimultaneousRanksAndPrizes,
  computeBountyBreakdown,
  computePrizeSchedule,
  resolveEliminatorsAndBountySplit,
} from "./payouts.js";
import { calculateSidePots, distributePots } from "./pots.js";
import type {
  Card,
  EvaluatedHand,
  HandCommitReveal,
  HandResultSummary,
  PlayerActionType,
  PotWinSummary,
  PublicSeatView,
  PublicTableView,
  SeatPlayer,
  SidePot,
  TableConfig,
  TableState,
} from "../types/poker.js";

export interface TablePayoutEvent {
  tableId: `0x${string}`;
  player: Address;
  amount: bigint;
  reason: "cashout" | "bounty" | "tournament" | "bounty_and_prize";
}

export interface EngineCallbacks {
  onStateChange?: (table: PublicTableView) => void;
  onHandCommitment?: (tableId: string, commitment: HandCommitReveal) => void;
  onHoleCards?: (tableId: string, player: Address, holeCards: Card[]) => void;
  onHandReveal?: (tableId: string, reveal: HandCommitReveal) => void;
  onHandResult?: (tableId: string, result: HandResultSummary) => void;
  onBlindLevelUp?: (
    tableId: string,
    blindLevel: number,
    smallBlind: bigint,
    bigBlind: bigint
  ) => void;
  onPayoutReady?: (tableId: string, payout: TablePayoutEvent) => void;
  onPlayerEliminated?: (
    tableId: string,
    player: Address,
    finishRank: number,
    eliminatedBy: Address[]
  ) => void;
}

export class PokerTableEngine {
  public readonly state: TableState;
  private readonly callbacks: EngineCallbacks;
  private turnTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pendingTopUps = new Map<Address, bigint>();
  private readonly pendingCashouts = new Set<Address>();
  private initialRosterCount = 0;

  constructor(config: TableConfig, callbacks: EngineCallbacks = {}) {
    if (config.maxPlayers < 2 || config.maxPlayers > 7) {
      throw new Error(`maxPlayers must be between 2 and 7, got ${config.maxPlayers}`);
    }
    this.callbacks = callbacks;
    this.state = {
      config: { ...config },
      status: "waiting",
      street: "waiting",
      handNumber: 0,
      dealerSeat: null,
      smallBlindSeat: null,
      bigBlindSeat: null,
      activeSeat: null,
      turnDeadline: null,
      currentBet: 0n,
      lastRaiseSize: config.bigBlind,
      minFullRaiseTo: config.bigBlind,
      communityCards: [],
      deck: [],
      deckCursor: 0,
      seats: Array.from({ length: config.maxPlayers }, () => null),
      eliminationOrder: [],
      totalBuyInPool: 0n,
      blindLevel: 1,
      nextBlindIncreaseAt: null,
      currentCommit: null,
      lastReveal: null,
      lastHandResult: null,
      createdAt: Date.now(),
    };
  }

  public dispose(): void {
    this.clearTurnTimer();
  }

  public getSeatedCount(): number {
    return this.state.seats.filter((s) => s !== null).length;
  }

  public getActiveCount(): number {
    return this.state.seats.filter((s) => s !== null && !s.eliminated && s.chips > 0n).length;
  }

  public getSeat(address: Address): SeatPlayer | null {
    const norm = getAddress(address);
    return this.state.seats.find((s) => s?.address === norm) ?? null;
  }

  public setPlayerConnected(address: Address, connected: boolean): void {
    const seat = this.getSeat(address);
    if (!seat) return;
    seat.connected = connected;
    this.emitState();
  }

  public joinSeat(
    playerAddress: Address,
    depositUsdc: bigint,
    preferredSeatIndex?: number
  ): SeatPlayer {
    const address = getAddress(playerAddress);
    if (depositUsdc <= 0n) {
      throw new Error("Deposit must be positive");
    }

    const existing = this.getSeat(address);
    if (existing) {
      if (this.state.config.mode !== "cash") {
        throw new Error("Player already joined this fixed-entry table");
      }
      if (this.state.street === "waiting") {
        existing.chips += depositUsdc;
      } else {
        this.pendingTopUps.set(address, (this.pendingTopUps.get(address) ?? 0n) + depositUsdc);
      }
      existing.depositedUsdc += depositUsdc;
      this.state.totalBuyInPool += depositUsdc;
      this.emitState();
      return existing;
    }

    if (this.state.config.mode !== "cash" && this.state.status !== "waiting") {
      throw new Error("Cannot join tournament/bounty table after it has started");
    }

    if (this.state.config.mode === "cash") {
      if (depositUsdc < this.state.config.buyIn) {
        throw new Error(
          `Cash buy-in must be at least ${this.state.config.buyIn.toString()}`
        );
      }
    } else if (depositUsdc !== this.state.config.buyIn) {
      throw new Error(
        `Buy-in must strictly equal ${this.state.config.buyIn.toString()}`
      );
    }

    let targetIndex = -1;
    if (
      preferredSeatIndex !== undefined &&
      preferredSeatIndex >= 0 &&
      preferredSeatIndex < this.state.seats.length &&
      this.state.seats[preferredSeatIndex] === null
    ) {
      targetIndex = preferredSeatIndex;
    } else {
      targetIndex = this.state.seats.findIndex((s) => s === null);
    }

    if (targetIndex === -1) {
      throw new Error("Table is full");
    }

    const initialChips =
      this.state.config.mode === "cash" ? depositUsdc : this.state.config.startingStack;

    const seat: SeatPlayer = {
      address,
      seatIndex: targetIndex,
      chips: initialChips,
      startingHandChips: initialChips,
      handBet: 0n,
      streetBet: 0n,
      folded: false,
      allIn: false,
      hasActed: false,
      eliminated: false,
      finishRank: null,
      earnedBounty: 0n,
      connected: true,
      sittingOut: false,
      holeCards: [],
      depositedUsdc: depositUsdc,
    };

    this.state.seats[targetIndex] = seat;
    this.state.totalBuyInPool += depositUsdc;
    this.emitState();
    return seat;
  }

  /**
   * Cash mode exit: can execute immediately between hands (street === "waiting") or queue for end of current hand.
   */
  public requestCashout(playerAddress: Address): { immediate: boolean; amount: bigint } {
    if (this.state.config.mode !== "cash") {
      throw new Error("Manual cashout is only available in Cash mode");
    }
    const address = getAddress(playerAddress);
    const seat = this.getSeat(address);
    if (!seat) {
      throw new Error("Player is not seated at this table");
    }

    if (this.state.street !== "waiting") {
      this.pendingCashouts.add(address);
      seat.sittingOut = true;
      this.emitState();
      return { immediate: false, amount: 0n };
    }

    return this.executeCashoutNow(seat);
  }

  private executeCashoutNow(seat: SeatPlayer): { immediate: boolean; amount: bigint } {
    const pendingTop = this.pendingTopUps.get(seat.address) ?? 0n;
    this.pendingTopUps.delete(seat.address);
    this.pendingCashouts.delete(seat.address);

    const amount = seat.chips + pendingTop;
    this.state.seats[seat.seatIndex] = null;

    if (this.getSeatedCount() < 2) {
      this.state.status = "waiting";
    }

    if (amount > 0n) {
      this.callbacks.onPayoutReady?.(this.state.config.id, {
        tableId: this.state.config.onChainTableId,
        player: seat.address,
        amount,
        reason: "cashout",
      });
    }

    this.emitState();
    return { immediate: true, amount };
  }

  public startHand(now: number = Date.now()): void {
    if (this.state.street !== "waiting") {
      throw new Error("A hand is already in progress");
    }
    if (this.state.status === "finished") {
      throw new Error("Table has already finished");
    }

    this.applyPendingCashTopUps();

    const contenders = this.getContenderSeats();
    if (contenders.length < 2) {
      throw new Error("At least 2 active players with chips are required to start a hand");
    }

    if (this.state.status === "waiting") {
      this.state.status = "running";
      if (this.state.config.mode !== "cash") {
        this.initialRosterCount = contenders.length;
        if (this.state.config.mode === "tournament") {
          this.state.nextBlindIncreaseAt = now + this.state.config.blindIntervalSeconds * 1000;
        }
      }
    }

    this.maybeEscalateBlinds(now);

    this.state.handNumber += 1;
    this.state.communityCards = [];
    this.state.currentBet = 0n;
    this.state.lastRaiseSize = this.state.config.bigBlind;
    this.state.minFullRaiseTo = this.state.config.bigBlind;
    this.state.lastHandResult = null;

    // Provably fair Commit-Reveal shuffle
    const serverSeed = generateServerSeed();
    const seedCommitment = computeSeedCommitment(serverSeed);
    this.state.deck = shuffleDeckWithSeed(serverSeed);
    this.state.deckCursor = 0;
    this.state.currentCommit = {
      handNumber: this.state.handNumber,
      seedCommitment,
      serverSeed,
    };

    this.callbacks.onHandCommitment?.(this.state.config.id, {
      handNumber: this.state.handNumber,
      seedCommitment,
    });

    // Rotate dealer button clockwise among active contenders
    this.state.dealerSeat = this.findNextContenderSeat(this.state.dealerSeat);

    const activeSeats = this.getOrderedContenderSeatsFrom(this.state.dealerSeat);
    if (activeSeats.length === 2) {
      // Heads-up rule: dealer posts small blind and acts first pre-flop
      this.state.smallBlindSeat = this.state.dealerSeat;
      this.state.bigBlindSeat = activeSeats[1].seatIndex;
    } else {
      this.state.smallBlindSeat = this.findNextContenderSeat(this.state.dealerSeat);
      this.state.bigBlindSeat = this.findNextContenderSeat(this.state.smallBlindSeat);
    }

    for (const seat of this.state.seats) {
      if (!seat) continue;
      seat.startingHandChips = seat.chips;
      seat.handBet = 0n;
      seat.streetBet = 0n;
      seat.folded = seat.eliminated || seat.sittingOut || seat.chips === 0n;
      seat.allIn = false;
      seat.hasActed = false;
      seat.holeCards = [];
    }

    // Post blinds
    const sbSeat = this.state.seats[this.state.smallBlindSeat!]!;
    const bbSeat = this.state.seats[this.state.bigBlindSeat!]!;
    const sbPosted = this.postForcedBet(sbSeat, this.state.config.smallBlind);
    const bbPosted = this.postForcedBet(bbSeat, this.state.config.bigBlind);

    this.state.currentBet = sbPosted > bbPosted ? sbPosted : bbPosted;
    this.state.lastRaiseSize = this.state.config.bigBlind;
    this.state.minFullRaiseTo = this.state.currentBet + this.state.lastRaiseSize;

    // Deal 2 hole cards clockwise starting from small blind (1 per pass)
    const dealOrder = this.getOrderedContenderSeatsFrom(this.state.smallBlindSeat!, true);
    for (let pass = 0; pass < 2; pass++) {
      for (const player of dealOrder) {
        player.holeCards.push(this.drawCard());
      }
    }

    for (const player of dealOrder) {
      this.callbacks.onHoleCards?.(this.state.config.id, player.address, [...player.holeCards]);
    }

    this.state.street = "preflop";

    const firstActor =
      activeSeats.length === 2
        ? this.findNextActorSeat(this.state.bigBlindSeat!) // Heads-up: SB/BTN acts first preflop
        : this.findNextActorSeat(this.state.bigBlindSeat!);

    if (this.shouldRunoutRemainingStreets()) {
      this.runoutToShowdown();
      return;
    }

    this.setActiveSeat(firstActor, now);
    this.emitState();
  }

  public act(
    playerAddress: Address,
    action: PlayerActionType,
    amount?: bigint,
    now: number = Date.now()
  ): void {
    if (this.state.status !== "running" || this.state.street === "waiting" || this.state.street === "showdown") {
      throw new Error("No active betting round");
    }
    if (this.state.activeSeat === null) {
      throw new Error("No active player turn");
    }

    const address = getAddress(playerAddress);
    const player = this.state.seats[this.state.activeSeat];
    if (!player || player.address !== address) {
      throw new Error("It is not this player's turn");
    }

    this.clearTurnTimer();

    const toCall =
      this.state.currentBet > player.streetBet
        ? this.state.currentBet - player.streetBet
        : 0n;

    switch (action) {
      case "fold": {
        player.folded = true;
        player.hasActed = true;
        break;
      }

      case "check": {
        if (toCall !== 0n) {
          throw new Error(`Cannot check; must call ${toCall.toString()} or fold`);
        }
        player.hasActed = true;
        break;
      }

      case "call": {
        if (toCall === 0n) {
          throw new Error("Nothing to call; use check instead");
        }
        const paid = player.chips <= toCall ? player.chips : toCall;
        player.chips -= paid;
        player.streetBet += paid;
        player.handBet += paid;
        if (player.chips === 0n) {
          player.allIn = true;
        }
        player.hasActed = true;
        break;
      }

      case "bet": {
        if (this.state.currentBet !== 0n) {
          throw new Error("Cannot bet when facing an existing bet; use raise instead");
        }
        if (amount === undefined || amount <= 0n) {
          throw new Error("Bet amount must be positive");
        }
        const paid = amount >= player.chips ? player.chips : amount;
        const isAllIn = paid === player.chips;
        if (!isAllIn && paid < this.state.config.bigBlind) {
          throw new Error(
            `Minimum bet is ${this.state.config.bigBlind.toString()}`
          );
        }

        player.chips -= paid;
        player.streetBet += paid;
        player.handBet += paid;
        if (isAllIn) {
          player.allIn = true;
        }

        this.state.currentBet = player.streetBet;
        if (paid >= this.state.config.bigBlind) {
          this.state.lastRaiseSize = paid;
          this.state.minFullRaiseTo = this.state.currentBet + this.state.lastRaiseSize;
          this.reopenActionExcept(player.seatIndex);
        } else {
          this.state.minFullRaiseTo = this.state.currentBet + this.state.config.bigBlind;
        }
        player.hasActed = true;
        break;
      }

      case "raise": {
        if (this.state.currentBet === 0n) {
          throw new Error("Cannot raise when no bet is open; use bet instead");
        }
        if (amount === undefined || amount <= this.state.currentBet || amount <= player.streetBet) {
          throw new Error("Raise target must exceed currentBet");
        }

        const needed = amount - player.streetBet;
        const paid = needed >= player.chips ? player.chips : needed;
        const isAllIn = paid === player.chips;
        const newStreetBet = player.streetBet + paid;

        if (!isAllIn && newStreetBet < this.state.minFullRaiseTo) {
          throw new Error(
            `Raise must be at least ${this.state.minFullRaiseTo.toString()}`
          );
        }

        player.chips -= paid;
        player.streetBet = newStreetBet;
        player.handBet += paid;
        if (isAllIn) {
          player.allIn = true;
        }

        const raiseDelta = newStreetBet - this.state.currentBet;
        this.state.currentBet = newStreetBet;

        if (raiseDelta >= this.state.lastRaiseSize) {
          this.state.lastRaiseSize = raiseDelta;
          this.state.minFullRaiseTo = this.state.currentBet + this.state.lastRaiseSize;
          this.reopenActionExcept(player.seatIndex);
        } else {
          this.state.minFullRaiseTo = this.state.currentBet + this.state.lastRaiseSize;
        }
        player.hasActed = true;
        break;
      }

      case "allin": {
        if (player.chips === 0n) {
          throw new Error("Player has no chips to go all-in");
        }
        const paid = player.chips;
        const newStreetBet = player.streetBet + paid;
        player.chips = 0n;
        player.streetBet = newStreetBet;
        player.handBet += paid;
        player.allIn = true;
        player.hasActed = true;

        if (newStreetBet > this.state.currentBet) {
          const raiseDelta = newStreetBet - this.state.currentBet;
          this.state.currentBet = newStreetBet;
          if (raiseDelta >= this.state.lastRaiseSize) {
            this.state.lastRaiseSize = raiseDelta;
            this.state.minFullRaiseTo = this.state.currentBet + this.state.lastRaiseSize;
            this.reopenActionExcept(player.seatIndex);
          } else {
            this.state.minFullRaiseTo = this.state.currentBet + this.state.lastRaiseSize;
          }
        }
        break;
      }
    }

    // Check if everyone else folded
    const nonFolded = this.getNonFoldedSeats();
    if (nonFolded.length === 1) {
      this.resolveFoldWin(nonFolded[0]);
      return;
    }

    const nextActor = this.findNextActorSeat(player.seatIndex);
    if (nextActor !== null) {
      this.setActiveSeat(nextActor, now);
      this.emitState();
      return;
    }

    // Betting round finished
    this.advanceStreetOrShowdown(now);
  }

  public getPublicView(): PublicTableView {
    const potTotal = this.state.seats.reduce(
      (sum, seat) => sum + (seat ? seat.handBet : 0n),
      0n
    );
    const sidePots = calculateSidePots(
      this.state.seats
        .filter((s): s is SeatPlayer => s !== null && s.handBet > 0n)
        .map((s) => ({
          address: s.address,
          handBet: s.handBet,
          folded: s.folded,
        }))
    );

    const seats: Array<PublicSeatView | null> = this.state.seats.map((seat) => {
      if (!seat) return null;
      return {
        seatIndex: seat.seatIndex,
        address: seat.address,
        chips: seat.chips.toString(),
        streetBet: seat.streetBet.toString(),
        handBet: seat.handBet.toString(),
        folded: seat.folded,
        allIn: seat.allIn,
        eliminated: seat.eliminated,
        finishRank: seat.finishRank,
        earnedBounty: seat.earnedBounty.toString(),
        connected: seat.connected,
        sittingOut: seat.sittingOut,
        hasCards: seat.holeCards.length === 2,
      };
    });

    const lastResult = this.state.lastHandResult
      ? {
          handNumber: this.state.lastHandResult.handNumber,
          reason: this.state.lastHandResult.reason,
          pots: this.state.lastHandResult.pots.map((p) => ({
            potIndex: p.potIndex,
            amount: p.amount.toString(),
            winners: p.winners.map((w) => ({
              address: w.address,
              share: w.share.toString(),
              handDescription: w.handDescription,
              bestFive: w.bestFive,
            })),
          })),
          revealedHands: this.state.lastHandResult.revealedHands.map((h) => ({
            address: h.address,
            holeCards: h.holeCards,
            handDescription: h.evaluation?.description,
          })),
          eliminatedPlayers: this.state.lastHandResult.eliminatedPlayers.map((e) => ({
            address: e.address,
            eliminatedBy: e.eliminatedBy,
            bountyPerElim: e.bountyPerElim.toString(),
            finishRank: e.finishRank,
          })),
        }
      : null;

    return {
      id: this.state.config.id,
      onChainTableId: this.state.config.onChainTableId,
      name: this.state.config.name,
      mode: this.state.config.mode,
      creator: this.state.config.creator,
      status: this.state.status,
      street: this.state.street,
      handNumber: this.state.handNumber,
      buyIn: this.state.config.buyIn.toString(),
      maxPlayers: this.state.config.maxPlayers,
      currentPlayers: this.getSeatedCount(),
      smallBlind: this.state.config.smallBlind.toString(),
      bigBlind: this.state.config.bigBlind.toString(),
      startingStack: this.state.config.startingStack.toString(),
      blindLevel: this.state.blindLevel,
      blindIntervalSeconds: this.state.config.blindIntervalSeconds,
      nextBlindIncreaseAt: this.state.nextBlindIncreaseAt,
      paidPositions: this.state.config.paidPositions,
      payoutPercentages: [...this.state.config.payoutPercentages],
      bountyPercentPerElim: this.state.config.bountyPercentPerElim,
      totalBuyInPool: this.state.totalBuyInPool.toString(),
      potTotal: potTotal.toString(),
      sidePots: sidePots.map((sp) => ({
        amount: sp.amount.toString(),
        eligiblePlayers: sp.eligiblePlayers,
      })),
      communityCards: [...this.state.communityCards],
      dealerSeat: this.state.dealerSeat,
      smallBlindSeat: this.state.smallBlindSeat,
      bigBlindSeat: this.state.bigBlindSeat,
      activeSeat: this.state.activeSeat,
      turnDeadline: this.state.turnDeadline,
      currentBet: this.state.currentBet.toString(),
      minRaiseTo: this.state.minFullRaiseTo.toString(),
      seats,
      seedCommitment: this.state.currentCommit?.seedCommitment ?? null,
      lastReveal: this.state.lastReveal,
      lastHandResult: lastResult,
    };
  }

  private postForcedBet(seat: SeatPlayer, required: bigint): bigint {
    const posted = seat.chips <= required ? seat.chips : required;
    seat.chips -= posted;
    seat.streetBet += posted;
    seat.handBet += posted;
    if (seat.chips === 0n) {
      seat.allIn = true;
    }
    return posted;
  }

  private drawCard(): Card {
    if (this.state.deckCursor >= this.state.deck.length) {
      throw new Error("Deck exhausted");
    }
    return this.state.deck[this.state.deckCursor++];
  }

  private maybeEscalateBlinds(now: number): void {
    if (this.state.config.mode !== "tournament" || this.state.nextBlindIncreaseAt === null) {
      return;
    }
    const intervalMs = this.state.config.blindIntervalSeconds * 1000;
    if (intervalMs <= 0) return;

    let escalated = false;
    while (now >= this.state.nextBlindIncreaseAt) {
      this.state.config.smallBlind *= 2n;
      this.state.config.bigBlind *= 2n;
      this.state.blindLevel += 1;
      this.state.nextBlindIncreaseAt += intervalMs;
      escalated = true;
    }

    if (escalated) {
      this.callbacks.onBlindLevelUp?.(
        this.state.config.id,
        this.state.blindLevel,
        this.state.config.smallBlind,
        this.state.config.bigBlind
      );
    }
  }

  private advanceStreetOrShowdown(now: number): void {
    if (this.state.street === "river") {
      this.resolveShowdown();
      return;
    }

    if (this.shouldRunoutRemainingStreets()) {
      this.runoutToShowdown();
      return;
    }

    this.resetStreetBettingState();

    if (this.state.street === "preflop") {
      this.state.street = "flop";
      this.state.communityCards.push(this.drawCard(), this.drawCard(), this.drawCard());
    } else if (this.state.street === "flop") {
      this.state.street = "turn";
      this.state.communityCards.push(this.drawCard());
    } else if (this.state.street === "turn") {
      this.state.street = "river";
      this.state.communityCards.push(this.drawCard());
    }

    const firstActor = this.findNextActorSeat(this.state.dealerSeat!);
    if (firstActor === null) {
      this.runoutToShowdown();
      return;
    }

    this.setActiveSeat(firstActor, now);
    this.emitState();
  }

  private runoutToShowdown(): void {
    while (this.state.communityCards.length < 5) {
      this.state.communityCards.push(this.drawCard());
    }
    this.state.street = "river";
    this.resolveShowdown();
  }

  private resetStreetBettingState(): void {
    this.state.currentBet = 0n;
    this.state.lastRaiseSize = this.state.config.bigBlind;
    this.state.minFullRaiseTo = this.state.config.bigBlind;
    for (const seat of this.state.seats) {
      if (!seat) continue;
      seat.streetBet = 0n;
      seat.hasActed = false;
    }
  }

  private resolveFoldWin(winner: SeatPlayer): void {
    this.clearTurnTimer();
    const totalPot = this.state.seats.reduce((acc, s) => acc + (s ? s.handBet : 0n), 0n);
    winner.chips += totalPot;

    const sidePots: SidePot[] =
      totalPot > 0n ? [{ amount: totalPot, eligiblePlayers: [winner.address] }] : [];
    const potWins: PotWinSummary[] =
      totalPot > 0n
        ? [
            {
              potIndex: 0,
              amount: totalPot,
              winners: [{ address: winner.address, share: totalPot }],
            },
          ]
        : [];

    this.finalizeHand("fold", potWins, sidePots, new Map());
  }

  private resolveShowdown(): void {
    this.clearTurnTimer();
    this.state.street = "showdown";

    const nonFolded = this.getNonFoldedSeats();
    const evaluations = new Map<Address, EvaluatedHand>();
    for (const seat of nonFolded) {
      evaluations.set(
        seat.address,
        evaluateBestHand([...seat.holeCards, ...this.state.communityCards])
      );
    }

    const contributions = this.state.seats
      .filter((s): s is SeatPlayer => s !== null && s.handBet > 0n)
      .map((s) => ({
        address: s.address,
        handBet: s.handBet,
        folded: s.folded,
      }));

    const sidePots = calculateSidePots(contributions);
    const clockwiseFromDealer = this.getClockwiseAddressesFromDealerLeft();
    const { payouts, potWinners } = distributePots(sidePots, evaluations, clockwiseFromDealer);

    for (const [addr, amount] of payouts.entries()) {
      const seat = this.getSeat(addr);
      if (seat) {
        seat.chips += amount;
      }
    }

    const potWinSummaries: PotWinSummary[] = potWinners.map((pw) => ({
      potIndex: pw.potIndex,
      amount: pw.amount,
      winners: pw.winners.map((w) => ({
        address: w.address,
        share: w.share,
        handDescription: w.handDescription,
        bestFive: evaluations.get(w.address)?.bestFive,
      })),
    }));

    this.finalizeHand("showdown", potWinSummaries, sidePots, evaluations);
  }

  private finalizeHand(
    reason: "fold" | "showdown",
    potWins: PotWinSummary[],
    sidePots: SidePot[],
    evaluations: Map<Address, EvaluatedHand>
  ): void {
    const eliminatedReport = this.processEliminations(potWins, sidePots);

    const revealedHands =
      reason === "showdown"
        ? this.getNonFoldedSeats().map((seat) => ({
            address: seat.address,
            holeCards: [...seat.holeCards],
            evaluation: evaluations.get(seat.address),
          }))
        : [];

    const reveal: HandCommitReveal = {
      handNumber: this.state.handNumber,
      seedCommitment: this.state.currentCommit!.seedCommitment,
      serverSeed: this.state.currentCommit!.serverSeed,
      deckOrder: this.state.deck.map((c) => c.code),
    };

    this.state.lastReveal = reveal;
    this.state.currentCommit = null;
    this.state.activeSeat = null;
    this.state.turnDeadline = null;
    this.state.street = "waiting";

    for (const seat of this.state.seats) {
      if (!seat) continue;
      seat.handBet = 0n;
      seat.streetBet = 0n;
      seat.hasActed = false;
      seat.allIn = false;
      seat.holeCards = [];
    }

    this.applyPendingCashTopUps();
    this.applyPendingCashouts();

    const summary: HandResultSummary = {
      handNumber: this.state.handNumber,
      reason,
      pots: potWins,
      revealedHands,
      eliminatedPlayers: eliminatedReport,
      reveal,
    };

    this.state.lastHandResult = summary;
    this.callbacks.onHandReveal?.(this.state.config.id, reveal);
    this.callbacks.onHandResult?.(this.state.config.id, summary);
    this.emitState();
  }

  private processEliminations(
    potWins: PotWinSummary[],
    sidePots: SidePot[]
  ): HandResultSummary["eliminatedPlayers"] {
    const busted = this.state.seats.filter(
      (s): s is SeatPlayer =>
        s !== null && !s.eliminated && s.startingHandChips > 0n && s.chips === 0n
    );

    if (this.state.config.mode === "cash") {
      return busted.map((b) => ({
        address: b.address,
        eliminatedBy: [],
        bountyPerElim: 0n,
        finishRank: 0,
      }));
    }

    if (busted.length === 0) {
      return [];
    }

    const surviving = this.state.seats.filter(
      (s): s is SeatPlayer => s !== null && !s.eliminated && s.chips > 0n
    );
    const totalPlayers = Math.max(2, this.initialRosterCount || this.getSeatedCount());

    let bountyPerElim = 0n;
    let placementSchedule: Map<number, bigint>;

    if (this.state.config.mode === "bounty") {
      const breakdown = computeBountyBreakdown(
        this.state.totalBuyInPool,
        totalPlayers,
        this.state.config.bountyPercentPerElim
      );
      bountyPerElim = breakdown.bountyPerElim;
      placementSchedule = computePrizeSchedule(
        breakdown.placementPool,
        this.state.config.paidPositions,
        this.state.config.payoutPercentages
      );
    } else {
      placementSchedule = computePrizeSchedule(
        this.state.totalBuyInPool,
        this.state.config.paidPositions,
        this.state.config.payoutPercentages
      );
    }

    const clockwiseFromDealer = this.getClockwiseAddressesFromDealerLeft();
    const eligibleByPot = sidePots.map((p) => p.eligiblePlayers);

    // 1. In Bounty mode, attribute and accumulate elimination bounties onto eliminators first
    const eliminatorMap = new Map<Address, Address[]>();
    for (const bustedSeat of busted) {
      if (this.state.config.mode === "bounty") {
        const { eliminators, shares } = resolveEliminatorsAndBountySplit(
          bustedSeat.address,
          potWins,
          eligibleByPot,
          bountyPerElim,
          clockwiseFromDealer
        );
        eliminatorMap.set(bustedSeat.address, eliminators);
        for (const [elimAddr, share] of shares.entries()) {
          const elimSeat = this.getSeat(elimAddr);
          if (elimSeat) {
            elimSeat.earnedBounty += share;
          }
        }
      } else {
        eliminatorMap.set(bustedSeat.address, []);
      }
    }

    // 2. Rank busted players and issue single combined vouchers (earnedBounty + placementPrize)
    const rankedBusted = assignSimultaneousRanksAndPrizes(
      busted.map((b) => ({
        address: b.address,
        startingHandChips: b.startingHandChips,
        handBet: b.handBet,
      })),
      surviving.length,
      placementSchedule
    );

    const report: HandResultSummary["eliminatedPlayers"] = [];
    for (const item of rankedBusted) {
      const seat = this.getSeat(item.address)!;
      seat.eliminated = true;
      seat.finishRank = item.finishRank;
      this.state.eliminationOrder.push(seat.address);

      const eliminators = eliminatorMap.get(seat.address) ?? [];
      report.push({
        address: seat.address,
        eliminatedBy: eliminators,
        bountyPerElim,
        finishRank: item.finishRank,
      });

      this.callbacks.onPlayerEliminated?.(
        this.state.config.id,
        seat.address,
        item.finishRank,
        eliminators
      );

      const totalPayout = seat.earnedBounty + item.placementPrize;
      if (totalPayout > 0n) {
        this.callbacks.onPayoutReady?.(this.state.config.id, {
          tableId: this.state.config.onChainTableId,
          player: seat.address,
          amount: totalPayout,
          reason:
            this.state.config.mode === "bounty" ? "bounty_and_prize" : "tournament",
        });
      }
    }

    // 3. If only 1 survivor remains, the Sit & Go / Bounty table has a champion!
    if (surviving.length === 1) {
      const winner = surviving[0];
      winner.finishRank = 1;
      this.state.status = "finished";

      const firstPrize = placementSchedule.get(1) ?? 0n;
      const totalWinnerPayout = winner.earnedBounty + firstPrize;

      if (totalWinnerPayout > 0n) {
        this.callbacks.onPayoutReady?.(this.state.config.id, {
          tableId: this.state.config.onChainTableId,
          player: winner.address,
          amount: totalWinnerPayout,
          reason:
            this.state.config.mode === "bounty" ? "bounty_and_prize" : "tournament",
        });
      }
    }

    return report;
  }

  private applyPendingCashTopUps(): void {
    if (this.state.config.mode !== "cash") return;
    for (const [address, amount] of this.pendingTopUps.entries()) {
      const seat = this.getSeat(address);
      if (seat) {
        seat.chips += amount;
      }
    }
    this.pendingTopUps.clear();
  }

  private applyPendingCashouts(): void {
    if (this.state.config.mode !== "cash") return;
    for (const address of Array.from(this.pendingCashouts)) {
      const seat = this.getSeat(address);
      if (seat) {
        this.executeCashoutNow(seat);
      }
    }
    this.pendingCashouts.clear();
  }

  private shouldRunoutRemainingStreets(): boolean {
    const nonFolded = this.getNonFoldedSeats();
    if (nonFolded.length <= 1) return false;
    const canAct = nonFolded.filter((s) => !s.allIn);
    if (canAct.length >= 2) return false;
    if (canAct.length === 0) return true;
    // Exactly 1 player not all-in: run out only if that player already matched currentBet
    return canAct[0].streetBet >= this.state.currentBet;
  }

  private reopenActionExcept(actingSeatIndex: number): void {
    for (const seat of this.state.seats) {
      if (!seat || seat.seatIndex === actingSeatIndex) continue;
      if (!seat.folded && !seat.allIn) {
        seat.hasActed = false;
      }
    }
  }

  private getContenderSeats(): SeatPlayer[] {
    return this.state.seats.filter(
      (s): s is SeatPlayer => s !== null && !s.eliminated && !s.sittingOut && s.chips > 0n
    );
  }

  private getNonFoldedSeats(): SeatPlayer[] {
    return this.state.seats.filter(
      (s): s is SeatPlayer => s !== null && !s.eliminated && !s.folded && s.holeCards.length === 2
    );
  }

  private getOrderedContenderSeatsFrom(
    startSeat: number,
    includeStart: boolean = true
  ): SeatPlayer[] {
    const result: SeatPlayer[] = [];
    const total = this.state.seats.length;
    for (let offset = includeStart ? 0 : 1; offset < total + (includeStart ? 0 : 1); offset++) {
      const idx = (startSeat + offset) % total;
      const seat = this.state.seats[idx];
      if (seat && !seat.eliminated && !seat.sittingOut && seat.chips > 0n) {
        result.push(seat);
      }
    }
    return result;
  }

  private getClockwiseAddressesFromDealerLeft(): Address[] {
    const start = this.state.dealerSeat ?? 0;
    const total = this.state.seats.length;
    const addresses: Address[] = [];
    for (let offset = 1; offset <= total; offset++) {
      const seat = this.state.seats[(start + offset) % total];
      if (seat) {
        addresses.push(seat.address);
      }
    }
    return addresses;
  }

  private findNextContenderSeat(fromSeat: number | null): number {
    const total = this.state.seats.length;
    const start = fromSeat === null ? 0 : (fromSeat + 1) % total;
    for (let i = 0; i < total; i++) {
      const idx = (start + i) % total;
      const seat = this.state.seats[idx];
      if (seat && !seat.eliminated && !seat.sittingOut && seat.chips > 0n) {
        return idx;
      }
    }
    throw new Error("No active contender seat found");
  }

  private findNextActorSeat(fromSeat: number): number | null {
    const total = this.state.seats.length;
    for (let offset = 1; offset <= total; offset++) {
      const idx = (fromSeat + offset) % total;
      const seat = this.state.seats[idx];
      if (
        seat &&
        !seat.eliminated &&
        !seat.folded &&
        !seat.allIn &&
        (!seat.hasActed || seat.streetBet < this.state.currentBet)
      ) {
        return idx;
      }
    }
    return null;
  }

  private setActiveSeat(seatIndex: number | null, now: number): void {
    this.clearTurnTimer();
    this.state.activeSeat = seatIndex;

    if (seatIndex === null) {
      this.state.turnDeadline = null;
      return;
    }

    const timeoutMs = this.state.config.turnTimeoutMs;
    this.state.turnDeadline = now + timeoutMs;

    const actor = this.state.seats[seatIndex];
    if (!actor) return;

    this.turnTimer = setTimeout(() => {
      try {
        if (this.state.activeSeat !== seatIndex || this.state.street === "waiting") {
          return;
        }
        const currentActor = this.state.seats[seatIndex];
        if (!currentActor || currentActor.address !== actor.address) return;
        const toCall =
          this.state.currentBet > currentActor.streetBet
            ? this.state.currentBet - currentActor.streetBet
            : 0n;
        this.act(currentActor.address, toCall === 0n ? "check" : "fold");
      } catch {
        // Ignore stale timeout transitions
      }
    }, timeoutMs);
  }

  private clearTurnTimer(): void {
    if (this.turnTimer) {
      clearTimeout(this.turnTimer);
      this.turnTimer = null;
    }
  }

  private emitState(): void {
    this.callbacks.onStateChange?.(this.getPublicView());
  }
}
