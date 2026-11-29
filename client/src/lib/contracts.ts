import { formatUnits, keccak256, parseUnits, toBytes } from "viem";
import type { GameMode } from "@/types/poker";

export const SERVER_URL =
  process.env.NEXT_PUBLIC_SERVER_URL ?? "http://127.0.0.1:3001";

export const DEFAULT_CHAIN_ID = Number(
  process.env.NEXT_PUBLIC_CHAIN_ID ?? "31337"
);

export const ANVIL_RPC_URL =
  process.env.NEXT_PUBLIC_ANVIL_RPC_URL ?? "http://127.0.0.1:8545";

export const BASE_SEPOLIA_RPC_URL =
  process.env.NEXT_PUBLIC_BASE_SEPOLIA_RPC_URL ?? "https://sepolia.base.org";

export const POKER_ESCROW_ADDRESS = (process.env.NEXT_PUBLIC_POKER_ESCROW_ADDRESS ||
  "") as `0x${string}` | "";

export const MOCK_USDC_ADDRESS = (process.env.NEXT_PUBLIC_MOCK_USDC_ADDRESS ||
  "") as `0x${string}` | "";

export const MOCK_USDC_ABI = [
  {
    type: "function",
    name: "decimals",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint8" }],
  },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "allowance",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "value", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "faucet",
    stateMutability: "nonpayable",
    inputs: [],
    outputs: [],
  },
  {
    type: "function",
    name: "faucetAmount",
    stateMutability: "nonpayable",
    inputs: [{ name: "amount", type: "uint256" }],
    outputs: [],
  },
] as const;

export const POKER_ESCROW_ABI = [
  {
    type: "function",
    name: "createTable",
    stateMutability: "nonpayable",
    inputs: [
      { name: "tableId", type: "bytes32" },
      { name: "mode", type: "uint8" },
      { name: "buyIn", type: "uint256" },
      { name: "maxPlayers", type: "uint8" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "joinTable",
    stateMutability: "nonpayable",
    inputs: [
      { name: "tableId", type: "bytes32" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "createAndJoinTable",
    stateMutability: "nonpayable",
    inputs: [
      { name: "tableId", type: "bytes32" },
      { name: "mode", type: "uint8" },
      { name: "buyIn", type: "uint256" },
      { name: "maxPlayers", type: "uint8" },
      { name: "joinAmount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "claimPayout",
    stateMutability: "nonpayable",
    inputs: [
      { name: "tableId", type: "bytes32" },
      { name: "player", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "nonce", type: "uint256" },
      { name: "signature", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "emergencyWithdraw",
    stateMutability: "nonpayable",
    inputs: [{ name: "tableId", type: "bytes32" }],
    outputs: [],
  },
  {
    type: "function",
    name: "usedNonces",
    stateMutability: "view",
    inputs: [
      { name: "tableId", type: "bytes32" },
      { name: "player", type: "address" },
      { name: "nonce", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "playerDeposits",
    stateMutability: "view",
    inputs: [
      { name: "tableId", type: "bytes32" },
      { name: "player", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "canEmergencyWithdraw",
    stateMutability: "view",
    inputs: [
      { name: "tableId", type: "bytes32" },
      { name: "player", type: "address" },
    ],
    outputs: [
      { name: "eligible", type: "bool" },
      { name: "unlockTime", type: "uint256" },
      { name: "estimatedRefund", type: "uint256" },
    ],
  },
  {
    type: "function",
    name: "getTable",
    stateMutability: "view",
    inputs: [{ name: "tableId", type: "bytes32" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "exists", type: "bool" },
          { name: "settled", type: "bool" },
          { name: "emergencyMode", type: "bool" },
          { name: "mode", type: "uint8" },
          { name: "maxPlayers", type: "uint8" },
          { name: "currentPlayers", type: "uint8" },
          { name: "creator", type: "address" },
          { name: "buyIn", type: "uint256" },
          { name: "escrowBalance", type: "uint256" },
          { name: "activeDeposits", type: "uint256" },
          { name: "emergencyEscrowSnapshot", type: "uint256" },
          { name: "emergencyDepositsSnapshot", type: "uint256" },
          { name: "createdAt", type: "uint256" },
          { name: "lastActivityAt", type: "uint256" },
        ],
      },
    ],
  },
] as const;

export const GAME_MODE_TO_UINT8: Record<GameMode, number> = {
  cash: 0,
  bounty: 1,
  tournament: 2,
};

export function formatUsdc(raw: string | bigint, maxDecimals = 2): string {
  const value = typeof raw === "string" ? BigInt(raw || "0") : raw;
  const str = formatUnits(value, 6);
  const [whole, frac = ""] = str.split(".");
  const trimmedFrac = frac.slice(0, maxDecimals).replace(/0+$/, "");
  const formattedWhole = Number(whole).toLocaleString("en-US");
  return trimmedFrac ? `${formattedWhole}.${trimmedFrac}` : formattedWhole;
}

export function parseUsdc(input: string): bigint {
  const cleaned = input.trim();
  if (!cleaned) return 0n;
  return parseUnits(cleaned, 6);
}

export function formatChips(raw: string | bigint, mode: GameMode): string {
  const value = typeof raw === "string" ? BigInt(raw || "0") : raw;
  if (mode === "cash") {
    return `$${formatUsdc(value, 2)}`;
  }
  return value.toLocaleString("en-US");
}

export function shortAddress(address?: string | null): string {
  if (!address) return "";
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

export function deriveOnChainTableId(tableUuid: string): `0x${string}` {
  return keccak256(toBytes(tableUuid));
}
