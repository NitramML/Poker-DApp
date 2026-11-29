import { randomUUID } from "node:crypto";
import { createServer, type Server as HttpServer } from "node:http";
import cors from "cors";
import express, { type Express } from "express";
import { Server as SocketIOServer, type Socket } from "socket.io";
import { getAddress, keccak256, toBytes, type Address, type Hex } from "viem";
import { SocketAuthService } from "../auth/socketAuth.js";
import type { IChainService } from "../chain/chainService.js";
import type { VoucherSigner } from "../chain/voucherSigner.js";
import { PokerTableEngine, type TablePayoutEvent } from "../engine/holdem.js";
import {
  validateBountyConfiguration,
  validatePayoutPercentages,
} from "../engine/payouts.js";
import {
  InMemoryTableStore,
  InMemoryVoucherStore,
  type ITableStore,
  type IVoucherStore,
} from "../store/tableStore.js";
import type {
  GameMode,
  PayoutVoucher,
  PlayerActionType,
  TableConfig,
} from "../types/poker.js";

export interface CreateTableInput {
  id?: string;
  onChainTableId?: Hex;
  name?: string;
  mode: GameMode;
  buyIn: string;
  maxPlayers?: number;
  smallBlind?: string;
  bigBlind?: string;
  startingStack?: string;
  blindIntervalSeconds?: number;
  paidPositions?: number;
  payoutPercentages?: number[];
  bountyPercentPerElim?: number;
  turnTimeoutMs?: number;
}

export interface PokerServerDependencies {
  clientOrigin: string;
  chainService: IChainService;
  voucherSigner: VoucherSigner;
  tableStore?: ITableStore;
  voucherStore?: IVoucherStore;
  authService?: SocketAuthService;
  defaultTurnTimeoutMs?: number;
  betweenHandsDelayMs?: number;
}

interface AuthedSocketData {
  walletAddress?: Address;
}

type AckFn = (response: Record<string, unknown>) => void;

const GAME_MODE_TO_ENUM: Record<GameMode, number> = {
  cash: 0,
  bounty: 1,
  tournament: 2,
};

export class PokerServerApp {
  public readonly app: Express;
  public readonly httpServer: HttpServer;
  public readonly io: SocketIOServer;
  public readonly tableStore: ITableStore;
  public readonly voucherStore: IVoucherStore;
  public readonly authService: SocketAuthService;
  public readonly chainService: IChainService;
  public readonly voucherSigner: VoucherSigner;

  private readonly playerSockets = new Map<Address, Set<string>>();
  private readonly pendingVoucherJobs = new Map<string, Promise<PayoutVoucher>>();
  private readonly nextHandTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly defaultTurnTimeoutMs: number;
  private readonly betweenHandsDelayMs: number;

  constructor(deps: PokerServerDependencies) {
    this.tableStore = deps.tableStore ?? new InMemoryTableStore();
    this.voucherStore = deps.voucherStore ?? new InMemoryVoucherStore();
    this.authService = deps.authService ?? new SocketAuthService();
    this.chainService = deps.chainService;
    this.voucherSigner = deps.voucherSigner;
    this.defaultTurnTimeoutMs = deps.defaultTurnTimeoutMs ?? 30_000;
    this.betweenHandsDelayMs = deps.betweenHandsDelayMs ?? 3_000;

    this.app = express();
    this.app.use(cors({ origin: deps.clientOrigin }));
    this.app.use(express.json());

    this.httpServer = createServer(this.app);
    this.io = new SocketIOServer(this.httpServer, {
      cors: {
        origin: deps.clientOrigin,
        methods: ["GET", "POST"],
      },
    });

    this.registerHttpRoutes();
    this.registerSocketHandlers();
  }

  public start(port: number, host: string = "127.0.0.1"): Promise<number> {
    this.chainService.start({
      onPlayerJoined: () => {
        this.broadcastLobby();
      },
      onPayoutClaimed: () => {
        this.broadcastLobby();
      },
    });

    return new Promise((resolve) => {
      this.httpServer.listen(port, host, () => {
        const addr = this.httpServer.address();
        const boundPort = typeof addr === "object" && addr ? addr.port : port;
        resolve(boundPort);
      });
    });
  }

  public async stop(): Promise<void> {
    this.chainService.stop();
    for (const timer of this.nextHandTimers.values()) {
      clearTimeout(timer);
    }
    this.nextHandTimers.clear();
    for (const engine of this.tableStore.list()) {
      engine.dispose();
    }
    await new Promise<void>((resolve) => {
      this.io.close(() => resolve());
    });
  }

  private registerHttpRoutes(): void {
    this.app.get("/health", (_req, res) => {
      res.json({
        status: "ok",
        chainBypass: this.chainService.isBypassed,
        serverSigner: this.voucherSigner.signerAddress,
        activeTables: this.tableStore.list().length,
      });
    });

    this.app.get("/api/config", (_req, res) => {
      res.json({
        chainId: this.voucherSigner.domain.chainId,
        escrowAddress: this.voucherSigner.domain.verifyingContract,
        serverSigner: this.voucherSigner.signerAddress,
        chainBypass: this.chainService.isBypassed,
      });
    });

    this.app.get("/api/tables", (req, res) => {
      const mode = typeof req.query.mode === "string" ? req.query.mode : undefined;
      const minBuyIn =
        typeof req.query.minBuyIn === "string" ? BigInt(req.query.minBuyIn) : undefined;
      const maxBuyIn =
        typeof req.query.maxBuyIn === "string" ? BigInt(req.query.maxBuyIn) : undefined;
      res.json({
        tables: this.tableStore.listLobbySummaries({ mode, minBuyIn, maxBuyIn }),
      });
    });

    this.app.get("/api/tables/:tableId", (req, res) => {
      const engine = this.tableStore.get(req.params.tableId);
      if (!engine) {
        res.status(404).json({ error: "Table not found" });
        return;
      }
      res.json({ table: engine.getPublicView() });
    });

    this.app.get("/api/vouchers/:player", (req, res) => {
      try {
        const player = getAddress(req.params.player);
        const rawVouchers = this.voucherStore.getAllPlayerVouchers(player);
        res.json({
          vouchers: rawVouchers.map(serializeVoucher),
        });
      } catch {
        res.status(400).json({ error: "Invalid player address" });
      }
    });
  }

  private registerSocketHandlers(): void {
    this.io.on("connection", (socket: Socket) => {
      socket.on("auth:challenge", (payload: { address?: string }, ack?: AckFn) => {
        try {
          if (!payload?.address) {
            throw new Error("Wallet address is required");
          }
          const challenge = this.authService.createChallenge(payload.address);
          ack?.({ ok: true, challenge });
        } catch (err) {
          ack?.({ ok: false, error: getErrorMessage(err) });
        }
      });

      socket.on(
        "auth:verify",
        async (
          payload: { address?: string; signature?: Hex; nonce?: string },
          ack?: AckFn
        ) => {
          try {
            if (!payload?.address || !payload?.signature || !payload?.nonce) {
              throw new Error("address, signature, and nonce are required");
            }
            const verifiedAddress = await this.authService.verifyChallenge({
              address: payload.address,
              signature: payload.signature,
              nonce: payload.nonce,
            });
            (socket.data as AuthedSocketData).walletAddress = verifiedAddress;
            this.trackPlayerSocket(verifiedAddress, socket.id);

            // Reconnect recovery: update connection status and resend private hole cards / vouchers
            for (const engine of this.tableStore.list()) {
              const seat = engine.getSeat(verifiedAddress);
              if (seat) {
                engine.setPlayerConnected(verifiedAddress, true);
                socket.join(this.tableRoom(engine.state.config.id));
                if (seat.holeCards.length === 2) {
                  socket.emit("hand:holeCards", {
                    tableId: engine.state.config.id,
                    handNumber: engine.state.handNumber,
                    holeCards: seat.holeCards,
                  });
                }
              }
            }

            const existingVouchers = this.voucherStore
              .getAllPlayerVouchers(verifiedAddress)
              .map(serializeVoucher);
            if (existingVouchers.length > 0) {
              socket.emit("payout:vouchers", { vouchers: existingVouchers });
            }

            ack?.({ ok: true, address: verifiedAddress });
          } catch (err) {
            ack?.({ ok: false, error: getErrorMessage(err) });
          }
        }
      );

      socket.on(
        "lobby:list",
        (
          filter: { mode?: string; minBuyIn?: string; maxBuyIn?: string } | undefined,
          ack?: AckFn
        ) => {
          try {
            const tables = this.tableStore.listLobbySummaries({
              mode: filter?.mode,
              minBuyIn: filter?.minBuyIn ? BigInt(filter.minBuyIn) : undefined,
              maxBuyIn: filter?.maxBuyIn ? BigInt(filter.maxBuyIn) : undefined,
            });
            ack?.({ ok: true, tables });
          } catch (err) {
            ack?.({ ok: false, error: getErrorMessage(err) });
          }
        }
      );

      socket.on("table:subscribe", (payload: { tableId?: string }, ack?: AckFn) => {
        try {
          const engine = this.requireTable(payload?.tableId);
          socket.join(this.tableRoom(engine.state.config.id));
          ack?.({ ok: true, table: engine.getPublicView() });
        } catch (err) {
          ack?.({ ok: false, error: getErrorMessage(err) });
        }
      });

      socket.on("table:create", async (payload: CreateTableInput, ack?: AckFn) => {
        try {
          const wallet = this.requireAuth(socket);
          const engine = await this.createTable(wallet, payload);
          socket.join(this.tableRoom(engine.state.config.id));
          ack?.({ ok: true, table: engine.getPublicView() });
        } catch (err) {
          ack?.({ ok: false, error: getErrorMessage(err) });
        }
      });

      socket.on(
        "table:join",
        async (
          payload: {
            tableId?: string;
            amount?: string;
            seatIndex?: number;
            txHash?: Hex;
          },
          ack?: AckFn
        ) => {
          try {
            const wallet = this.requireAuth(socket);
            const engine = this.requireTable(payload?.tableId);
            const requestedAmount = payload?.amount ? BigInt(payload.amount) : undefined;
            const deposit = await this.chainService.verifyAndConsumeDeposit(
              engine.state.config.onChainTableId,
              wallet,
              requestedAmount,
              payload?.txHash
            );

            const seat = engine.joinSeat(wallet, deposit, payload?.seatIndex);
            socket.join(this.tableRoom(engine.state.config.id));
            this.broadcastLobby();

            // Auto-start Sit & Go / Bounty once full, or keep manual start available
            if (
              engine.state.config.mode !== "cash" &&
              engine.state.status === "waiting" &&
              engine.getSeatedCount() === engine.state.config.maxPlayers
            ) {
              engine.startHand();
            }

            ack?.({
              ok: true,
              seatIndex: seat.seatIndex,
              table: engine.getPublicView(),
            });
          } catch (err) {
            ack?.({ ok: false, error: getErrorMessage(err) });
          }
        }
      );

      socket.on("table:start", (payload: { tableId?: string }, ack?: AckFn) => {
        try {
          const wallet = this.requireAuth(socket);
          const engine = this.requireTable(payload?.tableId);
          if (
            engine.state.config.creator !== wallet &&
            !engine.getSeat(wallet)
          ) {
            throw new Error("Only a seated player or table creator can start the hand");
          }
          engine.startHand();
          ack?.({ ok: true, table: engine.getPublicView() });
        } catch (err) {
          ack?.({ ok: false, error: getErrorMessage(err) });
        }
      });

      socket.on(
        "player:action",
        (
          payload: { tableId?: string; action?: PlayerActionType; amount?: string },
          ack?: AckFn
        ) => {
          try {
            const wallet = this.requireAuth(socket);
            const engine = this.requireTable(payload?.tableId);
            if (!payload?.action) {
              throw new Error("Action is required");
            }
            const amount = payload.amount !== undefined ? BigInt(payload.amount) : undefined;
            engine.act(wallet, payload.action, amount);
            ack?.({ ok: true, table: engine.getPublicView() });
          } catch (err) {
            ack?.({ ok: false, error: getErrorMessage(err) });
          }
        }
      );

      socket.on("table:cashout", async (payload: { tableId?: string }, ack?: AckFn) => {
        try {
          const wallet = this.requireAuth(socket);
          const engine = this.requireTable(payload?.tableId);
          const result = engine.requestCashout(wallet);

          let voucher: PayoutVoucher | undefined;
          if (result.immediate && result.amount > 0n) {
            const jobKey = `${engine.state.config.id}:${wallet}`;
            const pending = this.pendingVoucherJobs.get(jobKey);
            if (pending) {
              voucher = await pending;
            }
            this.chainService.resetCreditedDeposit(
              engine.state.config.onChainTableId,
              wallet
            );
          }

          this.broadcastLobby();
          ack?.({
            ok: true,
            immediate: result.immediate,
            amount: result.amount.toString(),
            voucher: voucher ? serializeVoucher(voucher) : null,
            table: engine.getPublicView(),
          });
        } catch (err) {
          ack?.({ ok: false, error: getErrorMessage(err) });
        }
      });

      socket.on("disconnect", () => {
        const wallet = (socket.data as AuthedSocketData).walletAddress;
        if (!wallet) return;
        const set = this.playerSockets.get(wallet);
        if (set) {
          set.delete(socket.id);
          if (set.size === 0) {
            this.playerSockets.delete(wallet);
            for (const engine of this.tableStore.list()) {
              if (engine.getSeat(wallet)) {
                engine.setPlayerConnected(wallet, false);
              }
            }
          }
        }
      });
    });
  }

  public async createTable(
    creator: Address,
    input: CreateTableInput
  ): Promise<PokerTableEngine> {
    const id = input.id ?? randomUUID();
    if (this.tableStore.get(id)) {
      throw new Error(`Table ${id} already exists`);
    }

    const onChainTableId = input.onChainTableId ?? keccak256(toBytes(id));
    const buyIn = BigInt(input.buyIn);
    if (buyIn <= 0n) {
      throw new Error("buyIn must be positive");
    }

    const maxPlayers = input.maxPlayers ?? 7;
    if (maxPlayers < 2 || maxPlayers > 7) {
      throw new Error("maxPlayers must be between 2 and 7");
    }

    const paidPositions =
      input.paidPositions ?? (input.mode === "tournament" ? (maxPlayers >= 5 ? 3 : 2) : 1);
    const payoutPercentages =
      input.payoutPercentages ??
      (paidPositions === 1
        ? [100]
        : paidPositions === 2
          ? [65, 35]
          : [50, 30, 20]);
    validatePayoutPercentages(paidPositions, payoutPercentages);

    const bountyPercentPerElim = input.bountyPercentPerElim ?? 10;
    if (input.mode === "bounty") {
      validateBountyConfiguration(maxPlayers, bountyPercentPerElim);
    }

    if (!this.chainService.isBypassed) {
      const chainTable = await this.chainService.verifyTableExists(onChainTableId);
      if (chainTable.mode !== GAME_MODE_TO_ENUM[input.mode]) {
        throw new Error("On-chain table mode mismatch");
      }
      if (chainTable.buyIn !== buyIn) {
        throw new Error("On-chain table buyIn mismatch");
      }
      if (chainTable.maxPlayers !== maxPlayers) {
        throw new Error("On-chain table maxPlayers mismatch");
      }
    }

    const defaultCashSb = buyIn / 200n > 0n ? buyIn / 200n : 1n;
    const defaultCashBb = defaultCashSb * 2n;
    const startingStack = input.startingStack
      ? BigInt(input.startingStack)
      : input.mode === "cash"
        ? buyIn
        : 10_000n;
    const smallBlind = input.smallBlind
      ? BigInt(input.smallBlind)
      : input.mode === "cash"
        ? defaultCashSb
        : 50n;
    const bigBlind = input.bigBlind
      ? BigInt(input.bigBlind)
      : input.mode === "cash"
        ? defaultCashBb
        : 100n;

    const config: TableConfig = {
      id,
      onChainTableId,
      name: input.name?.trim() || `${input.mode.toUpperCase()} #${id.slice(0, 6)}`,
      mode: input.mode,
      creator: getAddress(creator),
      buyIn,
      maxPlayers,
      smallBlind,
      bigBlind,
      startingStack,
      blindIntervalSeconds: input.blindIntervalSeconds ?? 300,
      paidPositions,
      payoutPercentages,
      bountyPercentPerElim,
      turnTimeoutMs: input.turnTimeoutMs ?? this.defaultTurnTimeoutMs,
    };

    const engine = new PokerTableEngine(config, {
      onStateChange: (view) => {
        this.io.to(this.tableRoom(id)).emit("table:state", { table: view });
      },
      onHandCommitment: (tableId, commitment) => {
        this.io.to(this.tableRoom(tableId)).emit("hand:commitment", {
          tableId,
          ...commitment,
        });
      },
      onHoleCards: (tableId, player, holeCards) => {
        this.emitToPlayer(player, "hand:holeCards", {
          tableId,
          handNumber: engine.state.handNumber,
          holeCards,
        });
      },
      onHandReveal: (tableId, reveal) => {
        this.io.to(this.tableRoom(tableId)).emit("hand:reveal", {
          tableId,
          ...reveal,
        });
      },
      onHandResult: (tableId, result) => {
        this.io.to(this.tableRoom(tableId)).emit("hand:result", {
          tableId,
          result: engine.getPublicView().lastHandResult,
        });
        this.scheduleNextHandIfApplicable(engine);
      },
      onBlindLevelUp: (tableId, blindLevel, sb, bb) => {
        this.io.to(this.tableRoom(tableId)).emit("blind:levelUp", {
          tableId,
          blindLevel,
          smallBlind: sb.toString(),
          bigBlind: bb.toString(),
        });
      },
      onPlayerEliminated: (tableId, player, finishRank, eliminatedBy) => {
        this.io.to(this.tableRoom(tableId)).emit("player:eliminated", {
          tableId,
          player,
          finishRank,
          eliminatedBy,
        });
      },
      onPayoutReady: (tableId, payout) => {
        const job = this.issueSignedVoucher(tableId, payout);
        this.pendingVoucherJobs.set(`${tableId}:${payout.player}`, job);
      },
    });

    this.tableStore.set(engine);
    this.broadcastLobby();
    return engine;
  }

  private async issueSignedVoucher(
    tableId: string,
    payout: TablePayoutEvent
  ): Promise<PayoutVoucher> {
    const nonce = this.voucherStore.nextNonce(payout.tableId, payout.player);
    const voucher = await this.voucherSigner.signPayoutVoucher({
      tableId: payout.tableId,
      player: payout.player,
      amount: payout.amount,
      nonce,
      reason: payout.reason,
    });
    this.voucherStore.saveVoucher(voucher);
    this.emitToPlayer(payout.player, "payout:voucher", {
      tableId,
      voucher: serializeVoucher(voucher),
    });
    return voucher;
  }

  private scheduleNextHandIfApplicable(engine: PokerTableEngine): void {
    if (this.betweenHandsDelayMs <= 0) return;
    const id = engine.state.config.id;
    const existing = this.nextHandTimers.get(id);
    if (existing) clearTimeout(existing);

    if (engine.state.status === "finished" || engine.getActiveCount() < 2) {
      this.broadcastLobby();
      return;
    }

    const timer = setTimeout(() => {
      this.nextHandTimers.delete(id);
      try {
        if (
          engine.state.status === "running" &&
          engine.state.street === "waiting" &&
          engine.getActiveCount() >= 2
        ) {
          engine.startHand();
        }
      } catch {
        // Ignore if players left during between-hands window
      }
    }, this.betweenHandsDelayMs);

    this.nextHandTimers.set(id, timer);
  }

  private requireAuth(socket: Socket): Address {
    const wallet = (socket.data as AuthedSocketData).walletAddress;
    if (!wallet) {
      throw new Error("AUTH_REQUIRED: Connect and sign wallet auth challenge first");
    }
    return wallet;
  }

  private requireTable(tableId?: string): PokerTableEngine {
    if (!tableId) {
      throw new Error("tableId is required");
    }
    const engine = this.tableStore.get(tableId);
    if (!engine) {
      throw new Error(`Table ${tableId} not found`);
    }
    return engine;
  }

  private trackPlayerSocket(address: Address, socketId: string): void {
    let set = this.playerSockets.get(address);
    if (!set) {
      set = new Set<string>();
      this.playerSockets.set(address, set);
    }
    set.add(socketId);
  }

  private emitToPlayer(address: Address, event: string, payload: unknown): void {
    const set = this.playerSockets.get(getAddress(address));
    if (!set) return;
    for (const socketId of set) {
      this.io.to(socketId).emit(event, payload);
    }
  }

  private tableRoom(tableId: string): string {
    return `table:${tableId}`;
  }

  private broadcastLobby(): void {
    this.io.emit("lobby:tables", {
      tables: this.tableStore.listLobbySummaries(),
    });
  }
}

export function serializeVoucher(v: PayoutVoucher) {
  return {
    tableId: v.tableId,
    player: v.player,
    amount: v.amount.toString(),
    nonce: v.nonce.toString(),
    signature: v.signature,
    reason: v.reason,
    createdAt: v.createdAt,
  };
}

function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
