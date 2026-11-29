import {
  createPublicClient,
  getAddress,
  http,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
} from "viem";
import { baseSepolia, foundry } from "viem/chains";
import { POKER_ESCROW_ABI } from "./abi.js";

export interface OnChainTableInfo {
  exists: boolean;
  settled: boolean;
  emergencyMode: boolean;
  mode: number;
  maxPlayers: number;
  currentPlayers: number;
  buyIn: bigint;
  escrowBalance: bigint;
}

export interface ChainWatcherCallbacks {
  onTableCreated?: (event: {
    tableId: Hex;
    creator: Address;
    mode: number;
    buyIn: bigint;
    maxPlayers: number;
  }) => void;
  onPlayerJoined?: (event: {
    tableId: Hex;
    player: Address;
    amount: bigint;
    currentPlayers: number;
    escrowBalance: bigint;
  }) => void;
  onPayoutClaimed?: (event: {
    tableId: Hex;
    player: Address;
    amount: bigint;
    nonce: bigint;
  }) => void;
}

export interface IChainService {
  readonly isBypassed: boolean;
  start(callbacks?: ChainWatcherCallbacks): void;
  stop(): void;
  verifyTableExists(onChainTableId: Hex): Promise<OnChainTableInfo>;
  verifyAndConsumeDeposit(
    onChainTableId: Hex,
    player: Address,
    requestedAmount?: bigint,
    txHash?: Hex
  ): Promise<bigint>;
  resetCreditedDeposit(onChainTableId: Hex, player: Address): void;
}

function resolveChain(chainId: number): Chain {
  if (chainId === baseSepolia.id) return baseSepolia;
  return { ...foundry, id: chainId };
}

export class ViemChainService implements IChainService {
  public readonly isBypassed = false;
  private readonly publicClient: PublicClient;
  private readonly escrowAddress: Address;
  private readonly creditedDeposits = new Map<string, bigint>();
  private unwatchers: Array<() => void> = [];

  constructor(config: {
    rpcUrl: string;
    chainId: number;
    escrowAddress: Address;
    publicClient?: PublicClient;
  }) {
    this.escrowAddress = getAddress(config.escrowAddress);
    this.publicClient =
      config.publicClient ??
      createPublicClient({
        chain: resolveChain(config.chainId),
        transport: http(config.rpcUrl),
      });
  }

  private depositKey(tableId: Hex, player: Address): string {
    return `${tableId.toLowerCase()}:${player.toLowerCase()}`;
  }

  public start(callbacks: ChainWatcherCallbacks = {}): void {
    this.stop();

    const unwatchCreated = this.publicClient.watchContractEvent({
      address: this.escrowAddress,
      abi: POKER_ESCROW_ABI,
      eventName: "TableCreated",
      onLogs: (logs) => {
        for (const log of logs) {
          const args = log.args;
          if (!args.tableId || !args.creator || args.mode === undefined || args.buyIn === undefined || args.maxPlayers === undefined) {
            continue;
          }
          callbacks.onTableCreated?.({
            tableId: args.tableId,
            creator: getAddress(args.creator),
            mode: Number(args.mode),
            buyIn: args.buyIn,
            maxPlayers: Number(args.maxPlayers),
          });
        }
      },
    });

    const unwatchJoined = this.publicClient.watchContractEvent({
      address: this.escrowAddress,
      abi: POKER_ESCROW_ABI,
      eventName: "PlayerJoined",
      onLogs: (logs) => {
        for (const log of logs) {
          const args = log.args;
          if (
            !args.tableId ||
            !args.player ||
            args.amount === undefined ||
            args.currentPlayers === undefined ||
            args.escrowBalance === undefined
          ) {
            continue;
          }
          callbacks.onPlayerJoined?.({
            tableId: args.tableId,
            player: getAddress(args.player),
            amount: args.amount,
            currentPlayers: Number(args.currentPlayers),
            escrowBalance: args.escrowBalance,
          });
        }
      },
    });

    const unwatchClaimed = this.publicClient.watchContractEvent({
      address: this.escrowAddress,
      abi: POKER_ESCROW_ABI,
      eventName: "PayoutClaimed",
      onLogs: (logs) => {
        for (const log of logs) {
          const args = log.args;
          if (!args.tableId || !args.player || args.amount === undefined || args.nonce === undefined) {
            continue;
          }
          const player = getAddress(args.player);
          this.resetCreditedDeposit(args.tableId, player);
          callbacks.onPayoutClaimed?.({
            tableId: args.tableId,
            player,
            amount: args.amount,
            nonce: args.nonce,
          });
        }
      },
    });

    this.unwatchers = [unwatchCreated, unwatchJoined, unwatchClaimed];
  }

  public stop(): void {
    for (const unwatch of this.unwatchers) {
      try {
        unwatch();
      } catch {
        // Ignore teardown errors
      }
    }
    this.unwatchers = [];
  }

  public async verifyTableExists(onChainTableId: Hex): Promise<OnChainTableInfo> {
    const raw = await this.publicClient.readContract({
      address: this.escrowAddress,
      abi: POKER_ESCROW_ABI,
      functionName: "getTable",
      args: [onChainTableId],
    });

    if (!raw.exists) {
      throw new Error(`Table ${onChainTableId} does not exist in PokerEscrow`);
    }
    if (raw.settled || raw.emergencyMode) {
      throw new Error(`Table ${onChainTableId} is already settled or in emergency mode`);
    }

    return {
      exists: raw.exists,
      settled: raw.settled,
      emergencyMode: raw.emergencyMode,
      mode: Number(raw.mode),
      maxPlayers: Number(raw.maxPlayers),
      currentPlayers: Number(raw.currentPlayers),
      buyIn: raw.buyIn,
      escrowBalance: raw.escrowBalance,
    };
  }

  public async verifyAndConsumeDeposit(
    onChainTableId: Hex,
    playerAddress: Address,
    requestedAmount?: bigint,
    txHash?: Hex
  ): Promise<bigint> {
    const player = getAddress(playerAddress);

    if (txHash) {
      const receipt = await this.publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status !== "success") {
        throw new Error(`Deposit transaction ${txHash} reverted on-chain`);
      }
    }

    await this.verifyTableExists(onChainTableId);

    const onChainDeposit = await this.publicClient.readContract({
      address: this.escrowAddress,
      abi: POKER_ESCROW_ABI,
      functionName: "playerDeposits",
      args: [onChainTableId, player],
    });

    const key = this.depositKey(onChainTableId, player);
    const alreadyCredited = this.creditedDeposits.get(key) ?? 0n;
    const uncreditedDelta = onChainDeposit - alreadyCredited;

    if (uncreditedDelta <= 0n) {
      throw new Error(
        `No new on-chain USDC deposit found for ${player} on table ${onChainTableId}`
      );
    }

    if (requestedAmount !== undefined && uncreditedDelta < requestedAmount) {
      throw new Error(
        `On-chain deposit delta (${uncreditedDelta.toString()}) is less than requested (${requestedAmount.toString()})`
      );
    }

    this.creditedDeposits.set(key, onChainDeposit);
    return uncreditedDelta;
  }

  public resetCreditedDeposit(onChainTableId: Hex, player: Address): void {
    this.creditedDeposits.delete(this.depositKey(onChainTableId, getAddress(player)));
  }
}

/**
 * Bypass implementation used strictly when DEV_BYPASS_CHAIN=true (e.g. unit/integration tests).
 */
export class DevBypassChainService implements IChainService {
  public readonly isBypassed = true;

  public start(): void {}
  public stop(): void {}

  public async verifyTableExists(): Promise<OnChainTableInfo> {
    return {
      exists: true,
      settled: false,
      emergencyMode: false,
      mode: 0,
      maxPlayers: 7,
      currentPlayers: 0,
      buyIn: 0n,
      escrowBalance: 0n,
    };
  }

  public async verifyAndConsumeDeposit(
    _onChainTableId: Hex,
    _player: Address,
    requestedAmount?: bigint
  ): Promise<bigint> {
    if (requestedAmount === undefined || requestedAmount <= 0n) {
      throw new Error("Deposit amount is required in DEV_BYPASS_CHAIN mode");
    }
    return requestedAmount;
  }

  public resetCreditedDeposit(): void {}
}
