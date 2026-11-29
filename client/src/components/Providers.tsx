"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  RainbowKitProvider,
  connectorsForWallets,
  darkTheme,
} from "@rainbow-me/rainbowkit";
import {
  coinbaseWallet,
  injectedWallet,
  metaMaskWallet,
  walletConnectWallet,
} from "@rainbow-me/rainbowkit/wallets";
import "@rainbow-me/rainbowkit/styles.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { io, type Socket } from "socket.io-client";
import { http } from "viem";
import {
  WagmiProvider,
  createConfig,
  useAccount,
  usePublicClient,
  useSignMessage,
} from "wagmi";
import { baseSepolia, foundry } from "wagmi/chains";
import {
  ANVIL_RPC_URL,
  BASE_SEPOLIA_RPC_URL,
  DEFAULT_CHAIN_ID,
  MOCK_USDC_ADDRESS,
  POKER_ESCROW_ABI,
  POKER_ESCROW_ADDRESS,
  SERVER_URL,
} from "@/lib/contracts";
import type {
  Card,
  LobbyTableSummary,
  PayoutVoucherView,
  PlayerActionType,
  PublicTableView,
} from "@/types/poker";

const walletConnectProjectId =
  process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID || "";

const walletList = walletConnectProjectId
  ? [injectedWallet, metaMaskWallet, coinbaseWallet, walletConnectWallet]
  : [injectedWallet, metaMaskWallet, coinbaseWallet];

const connectors = connectorsForWallets(
  [{ groupName: "Wallets", wallets: walletList }],
  {
    appName: "ChainHold'em Poker",
    projectId: walletConnectProjectId || "00000000000000000000000000000000",
  }
);

const chains =
  DEFAULT_CHAIN_ID === baseSepolia.id
    ? ([baseSepolia, foundry] as const)
    : ([foundry, baseSepolia] as const);

export const wagmiConfig = createConfig({
  connectors,
  chains,
  transports: {
    [foundry.id]: http(ANVIL_RPC_URL),
    [baseSepolia.id]: http(BASE_SEPOLIA_RPC_URL),
  },
  ssr: true,
});

export type SocketAuthStatus =
  | "disconnected"
  | "unauthenticated"
  | "signing"
  | "authenticated"
  | "error";

export interface ServerConfigInfo {
  chainId: number;
  escrowAddress: `0x${string}` | "";
  serverSigner: `0x${string}` | "";
  chainBypass: boolean;
}

export interface CreateTableRequest {
  id?: string;
  onChainTableId?: `0x${string}`;
  name: string;
  mode: "cash" | "bounty" | "tournament";
  buyIn: string;
  maxPlayers: number;
  smallBlind?: string;
  bigBlind?: string;
  startingStack?: string;
  blindIntervalSeconds?: number;
  paidPositions?: number;
  payoutPercentages?: number[];
  bountyPercentPerElim?: number;
}

interface PokerSessionContextValue {
  socketConnected: boolean;
  authStatus: SocketAuthStatus;
  authError: string | null;
  authedAddress: `0x${string}` | null;
  serverConfig: ServerConfigInfo;
  effectiveEscrowAddress: `0x${string}` | "";
  effectiveUsdcAddress: `0x${string}` | "";
  lobbyTables: LobbyTableSummary[];
  activeTable: PublicTableView | null;
  holeCards: Card[];
  vouchers: PayoutVoucherView[];
  claimedVoucherKeys: Record<string, boolean>;
  statusMessage: string;
  authenticateSocket: () => Promise<boolean>;
  refreshLobby: (filter?: {
    mode?: string;
    minBuyIn?: string;
    maxBuyIn?: string;
  }) => Promise<LobbyTableSummary[]>;
  refreshVouchers: (player?: `0x${string}`) => Promise<void>;
  markVoucherClaimed: (key: string) => void;
  subscribeTable: (tableId: string) => Promise<PublicTableView>;
  leaveTableView: () => void;
  createTable: (payload: CreateTableRequest) => Promise<PublicTableView>;
  joinTableOnServer: (payload: {
    tableId: string;
    amount: string;
    seatIndex?: number;
    txHash?: `0x${string}`;
  }) => Promise<PublicTableView>;
  startTable: (tableId: string) => Promise<PublicTableView>;
  sendAction: (
    tableId: string,
    action: PlayerActionType,
    amount?: string
  ) => Promise<PublicTableView>;
  cashoutTable: (tableId: string) => Promise<{
    immediate: boolean;
    amount: string;
    voucher: PayoutVoucherView | null;
  }>;
  announce: (message: string) => void;
}

const PokerSessionContext = createContext<PokerSessionContextValue | null>(
  null
);

function mergeVouchers(
  existing: PayoutVoucherView[],
  incoming: PayoutVoucherView[]
): PayoutVoucherView[] {
  const map = new Map<string, PayoutVoucherView>();
  for (const v of [...existing, ...incoming]) {
    const key = `${v.tableId.toLowerCase()}:${v.player.toLowerCase()}:${v.nonce}`;
    map.set(key, v);
  }
  return Array.from(map.values()).sort((a, b) => b.createdAt - a.createdAt);
}

function PokerSessionProvider({ children }: { children: ReactNode }) {
  const { address, isConnected } = useAccount();
  const publicClient = usePublicClient();
  const { signMessageAsync } = useSignMessage();

  const socketRef = useRef<Socket | null>(null);
  const activeTableIdRef = useRef<string | null>(null);
  const autoPromptedAddressRef = useRef<string | null>(null);

  const [socketConnected, setSocketConnected] = useState(false);
  const [authStatus, setAuthStatus] =
    useState<SocketAuthStatus>("disconnected");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authedAddress, setAuthedAddress] = useState<`0x${string}` | null>(
    null
  );
  const [serverConfig, setServerConfig] = useState<ServerConfigInfo>({
    chainId: DEFAULT_CHAIN_ID,
    escrowAddress: POKER_ESCROW_ADDRESS,
    serverSigner: "",
    chainBypass: false,
  });
  const [lobbyTables, setLobbyTables] = useState<LobbyTableSummary[]>([]);
  const [activeTable, setActiveTable] = useState<PublicTableView | null>(null);
  const [holeCardsMap, setHoleCardsMap] = useState<Record<string, Card[]>>({});
  const [vouchers, setVouchers] = useState<PayoutVoucherView[]>([]);
  const [claimedVoucherKeys, setClaimedVoucherKeys] = useState<
    Record<string, boolean>
  >({});
  const [statusMessage, setStatusMessage] = useState("");

  const announce = useCallback((message: string) => {
    setStatusMessage(message);
  }, []);

  const emitAck = useCallback(
    <T extends Record<string, unknown>>(
      event: string,
      payload?: unknown
    ): Promise<T> => {
      return new Promise((resolve, reject) => {
        const socket = socketRef.current;
        if (!socket || !socket.connected) {
          reject(new Error("WebSocket is not connected to the game server"));
          return;
        }
        socket.emit(event, payload, (res: T & { ok?: boolean; error?: string }) => {
          if (!res?.ok) {
            reject(new Error(res?.error || `Request ${event} failed`));
            return;
          }
          resolve(res);
        });
      });
    },
    []
  );

  // Fetch server config & initial lobby via HTTP
  useEffect(() => {
    let cancelled = false;
    fetch(`${SERVER_URL}/api/config`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data) {
          setServerConfig({
            chainId: Number(data.chainId ?? DEFAULT_CHAIN_ID),
            escrowAddress: (data.escrowAddress ||
              POKER_ESCROW_ADDRESS) as `0x${string}` | "",
            serverSigner: (data.serverSigner || "") as `0x${string}` | "",
            chainBypass: Boolean(data.chainBypass),
          });
        }
      })
      .catch(() => {});

    fetch(`${SERVER_URL}/api/tables`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && Array.isArray(data?.tables)) {
          setLobbyTables(data.tables);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, []);

  const refreshVouchers = useCallback(
    async (player?: `0x${string}`) => {
      const target = player ?? address;
      if (!target) return;
      try {
        const res = await fetch(`${SERVER_URL}/api/vouchers/${target}`);
        if (!res.ok) return;
        const data = (await res.json()) as { vouchers?: PayoutVoucherView[] };
        if (Array.isArray(data.vouchers)) {
          setVouchers((prev) => mergeVouchers(prev, data.vouchers!));
        }
      } catch {
        // Ignore network errors on background poll
      }
    },
    [address]
  );

  // Connect Socket.io lifecycle
  useEffect(() => {
    const socket = io(SERVER_URL, {
      transports: ["websocket", "polling"],
      autoConnect: true,
    });
    socketRef.current = socket;

    socket.on("connect", () => {
      setSocketConnected(true);
      setAuthStatus("unauthenticated");
      setAuthedAddress(null);
      socket.emit(
        "lobby:list",
        undefined,
        (res: { ok?: boolean; tables?: LobbyTableSummary[] }) => {
          if (res?.ok && res.tables) {
            setLobbyTables(res.tables);
          }
        }
      );
      if (activeTableIdRef.current) {
        socket.emit(
          "table:subscribe",
          { tableId: activeTableIdRef.current },
          (res: { ok?: boolean; table?: PublicTableView }) => {
            if (res?.ok && res.table) {
              setActiveTable(res.table);
            }
          }
        );
      }
    });

    socket.on("disconnect", () => {
      setSocketConnected(false);
      setAuthStatus("disconnected");
      setAuthedAddress(null);
    });

    socket.on("lobby:tables", (data: { tables?: LobbyTableSummary[] }) => {
      if (Array.isArray(data?.tables)) {
        setLobbyTables(data.tables);
      }
    });

    socket.on("table:state", (data: { table?: PublicTableView }) => {
      if (!data?.table) return;
      if (
        !activeTableIdRef.current ||
        activeTableIdRef.current === data.table.id
      ) {
        setActiveTable((prev) => {
          if (prev && prev.id === data.table!.id && data.table!.street === "waiting") {
            // Clear stale hole cards once hand finishes
          }
          return data.table!;
        });
        if (data.table.street === "waiting") {
          setHoleCardsMap((prev) => {
            const next = { ...prev };
            delete next[data.table!.id];
            return next;
          });
        }
      }
    });

    socket.on(
      "hand:holeCards",
      (data: { tableId: string; handNumber: number; holeCards: Card[] }) => {
        if (data?.tableId && Array.isArray(data.holeCards)) {
          setHoleCardsMap((prev) => ({
            ...prev,
            [data.tableId]: data.holeCards,
          }));
        }
      }
    );

    socket.on(
      "payout:voucher",
      (data: { voucher?: PayoutVoucherView }) => {
        if (data?.voucher) {
          setVouchers((prev) => mergeVouchers(prev, [data.voucher!]));
          announce("New signed payout voucher ready to claim.");
        }
      }
    );

    socket.on(
      "payout:vouchers",
      (data: { vouchers?: PayoutVoucherView[] }) => {
        if (Array.isArray(data?.vouchers)) {
          setVouchers((prev) => mergeVouchers(prev, data.vouchers!));
        }
      }
    );

    socket.on(
      "blind:levelUp",
      (data: { blindLevel: number; smallBlind: string; bigBlind: string }) => {
        announce(
          `Blinds increased to level ${data.blindLevel} (${data.smallBlind}/${data.bigBlind}).`
        );
      }
    );

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [announce]);

  const authenticateSocket = useCallback(async (): Promise<boolean> => {
    if (!address || !isConnected) {
      setAuthError("Connect a wallet first");
      return false;
    }
    if (!socketRef.current?.connected) {
      setAuthError("Game server socket not connected");
      return false;
    }

    setAuthStatus("signing");
    setAuthError(null);

    try {
      const challengeRes = await emitAck<{
        ok: boolean;
        challenge: { nonce: string; message: string };
      }>("auth:challenge", { address });

      const signature = await signMessageAsync({
        message: challengeRes.challenge.message,
      });

      const verifyRes = await emitAck<{
        ok: boolean;
        address: `0x${string}`;
      }>("auth:verify", {
        address,
        signature,
        nonce: challengeRes.challenge.nonce,
      });

      setAuthedAddress(verifyRes.address);
      setAuthStatus("authenticated");
      announce("Wallet authenticated with poker server.");
      await refreshVouchers(verifyRes.address);
      return true;
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Wallet authentication failed";
      setAuthStatus("error");
      setAuthError(msg);
      return false;
    }
  }, [address, isConnected, emitAck, signMessageAsync, announce, refreshVouchers]);

  // Reset auth state and fetch vouchers whenever wallet address changes
  useEffect(() => {
    if (!isConnected || !address) {
      setAuthedAddress(null);
      setVouchers([]);
      setHoleCardsMap({});
      autoPromptedAddressRef.current = null;
      if (socketConnected) {
        setAuthStatus("unauthenticated");
      }
      return;
    }

    if (
      authedAddress &&
      authedAddress.toLowerCase() !== address.toLowerCase()
    ) {
      // Wallet switched: reconnect socket cleanly to unbind old wallet session
      setAuthedAddress(null);
      setHoleCardsMap({});
      setVouchers([]);
      autoPromptedAddressRef.current = null;
      socketRef.current?.disconnect();
      socketRef.current?.connect();
    }

    refreshVouchers(address);
  }, [address, isConnected, authedAddress, socketConnected, refreshVouchers]);

  // Prompt EIP-191 auth signature once when wallet connects and socket is ready
  useEffect(() => {
    if (
      isConnected &&
      address &&
      socketConnected &&
      authStatus === "unauthenticated" &&
      autoPromptedAddressRef.current?.toLowerCase() !== address.toLowerCase()
    ) {
      autoPromptedAddressRef.current = address;
      void authenticateSocket();
    }
  }, [isConnected, address, socketConnected, authStatus, authenticateSocket]);

  const refreshLobby = useCallback(
    async (filter?: { mode?: string; minBuyIn?: string; maxBuyIn?: string }) => {
      const res = await emitAck<{
        ok: boolean;
        tables: LobbyTableSummary[];
      }>("lobby:list", filter);
      setLobbyTables(res.tables);
      return res.tables;
    },
    [emitAck]
  );

  const subscribeTable = useCallback(
    async (tableId: string) => {
      activeTableIdRef.current = tableId;
      const res = await emitAck<{ ok: boolean; table: PublicTableView }>(
        "table:subscribe",
        { tableId }
      );
      setActiveTable(res.table);
      return res.table;
    },
    [emitAck]
  );

  const leaveTableView = useCallback(() => {
    activeTableIdRef.current = null;
    setActiveTable(null);
  }, []);

  const createTable = useCallback(
    async (payload: CreateTableRequest) => {
      const res = await emitAck<{ ok: boolean; table: PublicTableView }>(
        "table:create",
        payload
      );
      activeTableIdRef.current = res.table.id;
      setActiveTable(res.table);
      return res.table;
    },
    [emitAck]
  );

  const joinTableOnServer = useCallback(
    async (payload: {
      tableId: string;
      amount: string;
      seatIndex?: number;
      txHash?: `0x${string}`;
    }) => {
      const res = await emitAck<{ ok: boolean; table: PublicTableView }>(
        "table:join",
        payload
      );
      activeTableIdRef.current = res.table.id;
      setActiveTable(res.table);
      return res.table;
    },
    [emitAck]
  );

  const startTable = useCallback(
    async (tableId: string) => {
      const res = await emitAck<{ ok: boolean; table: PublicTableView }>(
        "table:start",
        { tableId }
      );
      setActiveTable(res.table);
      return res.table;
    },
    [emitAck]
  );

  const sendAction = useCallback(
    async (tableId: string, action: PlayerActionType, amount?: string) => {
      const res = await emitAck<{ ok: boolean; table: PublicTableView }>(
        "player:action",
        { tableId, action, amount }
      );
      setActiveTable(res.table);
      return res.table;
    },
    [emitAck]
  );

  const cashoutTable = useCallback(
    async (tableId: string) => {
      const res = await emitAck<{
        ok: boolean;
        immediate: boolean;
        amount: string;
        voucher: PayoutVoucherView | null;
        table: PublicTableView;
      }>("table:cashout", { tableId });
      setActiveTable(res.table);
      if (res.voucher) {
        setVouchers((prev) => mergeVouchers(prev, [res.voucher!]));
      }
      return {
        immediate: res.immediate,
        amount: res.amount,
        voucher: res.voucher,
      };
    },
    [emitAck]
  );

  const activeHoleCards = useMemo(() => {
    if (!activeTable) return [];
    return holeCardsMap[activeTable.id] ?? [];
  }, [activeTable, holeCardsMap]);

  const effectiveEscrowAddress =
    POKER_ESCROW_ADDRESS || serverConfig.escrowAddress;
  const effectiveUsdcAddress = MOCK_USDC_ADDRESS;

  const markVoucherClaimed = useCallback((key: string) => {
    setClaimedVoucherKeys((prev) => ({ ...prev, [key]: true }));
  }, []);

  useEffect(() => {
    if (
      !publicClient ||
      !effectiveEscrowAddress ||
      serverConfig.chainBypass ||
      vouchers.length === 0
    ) {
      return;
    }
    let cancelled = false;
    Promise.all(
      vouchers.map(async (v) => {
        const key = `${v.tableId.toLowerCase()}:${v.player.toLowerCase()}:${v.nonce}`;
        try {
          const used = await publicClient.readContract({
            address: effectiveEscrowAddress,
            abi: POKER_ESCROW_ABI,
            functionName: "usedNonces",
            args: [v.tableId, v.player, BigInt(v.nonce)],
          });
          return [key, Boolean(used)] as const;
        } catch {
          return [key, false] as const;
        }
      })
    ).then((entries) => {
      if (!cancelled) {
        setClaimedVoucherKeys(Object.fromEntries(entries));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [publicClient, effectiveEscrowAddress, serverConfig.chainBypass, vouchers]);

  const value: PokerSessionContextValue = {
    socketConnected,
    authStatus,
    authError,
    authedAddress,
    serverConfig,
    effectiveEscrowAddress,
    effectiveUsdcAddress,
    lobbyTables,
    activeTable,
    holeCards: activeHoleCards,
    vouchers,
    claimedVoucherKeys,
    statusMessage,
    authenticateSocket,
    refreshLobby,
    refreshVouchers,
    markVoucherClaimed,
    subscribeTable,
    leaveTableView,
    createTable,
    joinTableOnServer,
    startTable,
    sendAction,
    cashoutTable,
    announce,
  };

  return (
    <PokerSessionContext.Provider value={value}>
      {children}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="visually-hidden"
      >
        {statusMessage}
      </div>
    </PokerSessionContext.Provider>
  );
}

export function usePokerSession() {
  const ctx = useContext(PokerSessionContext);
  if (!ctx) {
    throw new Error("usePokerSession must be used inside Providers");
  }
  return ctx;
}

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());

  // Feature-detect native popover API and load polyfill only when missing
  useEffect(() => {
    if (
      typeof window !== "undefined" &&
      !Object.hasOwn(HTMLElement.prototype, "popover")
    ) {
      void import("@oddbird/popover-polyfill");
    }
  }, []);

  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <RainbowKitProvider
          theme={darkTheme({
            accentColor: "#10b981",
            accentColorForeground: "#022c22",
            borderRadius: "medium",
          })}
        >
          <PokerSessionProvider>{children}</PokerSessionProvider>
        </RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
