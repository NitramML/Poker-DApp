import type { Address, Hex } from "viem";
import type { PokerTableEngine } from "../engine/holdem.js";
import type { LobbyTableSummary, PayoutVoucher } from "../types/poker.js";

export interface AuthChallenge {
  nonce: string;
  address: Address;
  message: string;
  expiresAt: number;
}

/**
 * Clean state-store abstraction structured so InMemory stores can be swapped for Redis.
 */
export interface ITableStore {
  get(tableId: string): PokerTableEngine | undefined;
  getByOnChainId(onChainTableId: Hex): PokerTableEngine | undefined;
  set(table: PokerTableEngine): void;
  delete(tableId: string): boolean;
  list(): PokerTableEngine[];
  listLobbySummaries(filter?: {
    mode?: string;
    minBuyIn?: bigint;
    maxBuyIn?: bigint;
  }): LobbyTableSummary[];
}

export class InMemoryTableStore implements ITableStore {
  private readonly tables = new Map<string, PokerTableEngine>();
  private readonly onChainIndex = new Map<string, string>();

  public get(tableId: string): PokerTableEngine | undefined {
    return this.tables.get(tableId);
  }

  public getByOnChainId(onChainTableId: Hex): PokerTableEngine | undefined {
    const id = this.onChainIndex.get(onChainTableId.toLowerCase());
    return id ? this.tables.get(id) : undefined;
  }

  public set(table: PokerTableEngine): void {
    this.tables.set(table.state.config.id, table);
    this.onChainIndex.set(
      table.state.config.onChainTableId.toLowerCase(),
      table.state.config.id
    );
  }

  public delete(tableId: string): boolean {
    const existing = this.tables.get(tableId);
    if (!existing) return false;
    existing.dispose();
    this.onChainIndex.delete(existing.state.config.onChainTableId.toLowerCase());
    return this.tables.delete(tableId);
  }

  public list(): PokerTableEngine[] {
    return Array.from(this.tables.values());
  }

  public listLobbySummaries(filter?: {
    mode?: string;
    minBuyIn?: bigint;
    maxBuyIn?: bigint;
  }): LobbyTableSummary[] {
    return this.list()
      .filter((engine) => {
        const cfg = engine.state.config;
        if (filter?.mode && cfg.mode !== filter.mode) return false;
        if (filter?.minBuyIn !== undefined && cfg.buyIn < filter.minBuyIn) return false;
        if (filter?.maxBuyIn !== undefined && cfg.buyIn > filter.maxBuyIn) return false;
        return true;
      })
      .map((engine) => {
        const cfg = engine.state.config;
        return {
          id: cfg.id,
          onChainTableId: cfg.onChainTableId,
          name: cfg.name,
          mode: cfg.mode,
          status: engine.state.status,
          buyIn: cfg.buyIn.toString(),
          smallBlind: cfg.smallBlind.toString(),
          bigBlind: cfg.bigBlind.toString(),
          currentPlayers: engine.getSeatedCount(),
          maxPlayers: cfg.maxPlayers,
          paidPositions: cfg.paidPositions,
          payoutPercentages: [...cfg.payoutPercentages],
          bountyPercentPerElim: cfg.bountyPercentPerElim,
          createdAt: engine.state.createdAt,
        };
      })
      .sort((a, b) => b.createdAt - a.createdAt);
  }
}

export interface IVoucherStore {
  nextNonce(tableId: Hex, player: Address): bigint;
  saveVoucher(voucher: PayoutVoucher): void;
  getVouchers(tableId: Hex, player: Address): PayoutVoucher[];
  getAllPlayerVouchers(player: Address): PayoutVoucher[];
}

export class InMemoryVoucherStore implements IVoucherStore {
  private readonly nonces = new Map<string, bigint>();
  private readonly vouchers = new Map<string, PayoutVoucher[]>();

  private key(tableId: Hex, player: Address): string {
    return `${tableId.toLowerCase()}:${player.toLowerCase()}`;
  }

  public nextNonce(tableId: Hex, player: Address): bigint {
    const k = this.key(tableId, player);
    const current = this.nonces.get(k) ?? 0n;
    const next = current + 1n;
    this.nonces.set(k, next);
    return next;
  }

  public saveVoucher(voucher: PayoutVoucher): void {
    const k = this.key(voucher.tableId, voucher.player);
    const list = this.vouchers.get(k) ?? [];
    list.push(voucher);
    this.vouchers.set(k, list);
  }

  public getVouchers(tableId: Hex, player: Address): PayoutVoucher[] {
    return [...(this.vouchers.get(this.key(tableId, player)) ?? [])];
  }

  public getAllPlayerVouchers(player: Address): PayoutVoucher[] {
    const suffix = `:${player.toLowerCase()}`;
    const result: PayoutVoucher[] = [];
    for (const [k, list] of this.vouchers.entries()) {
      if (k.endsWith(suffix)) {
        result.push(...list);
      }
    }
    return result.sort((a, b) => b.createdAt - a.createdAt);
  }
}
