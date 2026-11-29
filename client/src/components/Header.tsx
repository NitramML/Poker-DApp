"use client";

import { ConnectButton } from "@rainbow-me/rainbowkit";
import { useState } from "react";
import {
  useAccount,
  usePublicClient,
  useReadContract,
  useWriteContract,
} from "wagmi";
import {
  MOCK_USDC_ABI,
  formatUsdc,
} from "@/lib/contracts";
import { usePokerSession } from "./Providers";

interface HeaderProps {
  onOpenPayouts: () => void;
  unclaimedCount: number;
}

export function Header({ onOpenPayouts, unclaimedCount }: HeaderProps) {
  const { address, isConnected } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const {
    authStatus,
    authError,
    socketConnected,
    effectiveUsdcAddress,
    serverConfig,
    authenticateSocket,
    announce,
  } = usePokerSession();

  const [faucetPending, setFaucetPending] = useState(false);
  const [faucetFeedback, setFaucetFeedback] = useState<string | null>(null);

  const {
    data: usdcBalance,
    refetch: refetchBalance,
  } = useReadContract({
    address: effectiveUsdcAddress || undefined,
    abi: MOCK_USDC_ABI,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: {
      enabled: Boolean(isConnected && address && effectiveUsdcAddress),
      refetchInterval: 6_000,
    },
  });

  const handleFaucet = async () => {
    if (!effectiveUsdcAddress || !address) return;
    setFaucetPending(true);
    setFaucetFeedback(null);
    try {
      const hash = await writeContractAsync({
        address: effectiveUsdcAddress,
        abi: MOCK_USDC_ABI,
        functionName: "faucet",
      });
      if (publicClient) {
        await publicClient.waitForTransactionReceipt({ hash });
      }
      await refetchBalance();
      setFaucetFeedback("+10,000 USDC minted");
      announce("Minted 10,000 Mock USDC from testnet faucet.");
      setTimeout(() => setFaucetFeedback(null), 4000);
    } catch (err) {
      setFaucetFeedback(
        err instanceof Error ? err.message.slice(0, 80) : "Faucet failed"
      );
    } finally {
      setFaucetPending(false);
    }
  };

  return (
    <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-md">
      <a
        href="#main-content"
        className="visually-hidden fixed left-3 top-3 z-50 rounded-md bg-emerald-500 px-3 py-2 text-sm font-semibold text-slate-950"
      >
        Skip to content
      </a>

      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-emerald-500/40 bg-emerald-500/15 text-emerald-400 shadow-inner">
            <span aria-hidden="true" className="text-xl font-bold">
              ♠
            </span>
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-base font-bold tracking-tight text-slate-100">
                ChainHold&apos;em
              </span>
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                7-Max Hybrid L2
              </span>
              {serverConfig.chainBypass ? (
                <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                  DEV_BYPASS_CHAIN
                </span>
              ) : null}
            </div>
            <p className="text-xs text-slate-400">
              Trustless USDC Escrow · Commit-Reveal Shuffling
            </p>
          </div>
        </div>

        <nav
          aria-label="Primary"
          className="flex flex-wrap items-center gap-2.5"
        >
          {/* Socket & EIP-191 Auth Status */}
          <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/90 px-3 py-1.5 text-xs">
            <span
              aria-hidden="true"
              className={`h-2 w-2 rounded-full ${
                authStatus === "authenticated"
                  ? "bg-emerald-400 shadow-[0_0_8px_#34d399]"
                  : socketConnected
                    ? "bg-amber-400"
                    : "bg-rose-500"
              }`}
            />
            <span className="text-slate-300">
              {authStatus === "authenticated"
                ? "Session Verified"
                : authStatus === "signing"
                  ? "Sign Auth…"
                  : socketConnected
                    ? "Unauthenticated"
                    : "Server Offline"}
            </span>
            {isConnected &&
            socketConnected &&
            authStatus !== "authenticated" &&
            authStatus !== "signing" ? (
              <button
                type="button"
                onClick={() => void authenticateSocket()}
                className="rounded bg-emerald-500/20 px-2 py-0.5 font-semibold text-emerald-300 transition hover:bg-emerald-500/30"
              >
                Sign In
              </button>
            ) : null}
          </div>

          {/* Live USDC Balance + MockUSDC Faucet */}
          {isConnected ? (
            <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/90 px-3 py-1.5 text-xs">
              <span className="text-slate-400">USDC:</span>
              <span className="font-mono font-semibold text-slate-100">
                {effectiveUsdcAddress && usdcBalance !== undefined
                  ? `$${formatUsdc(usdcBalance)}`
                  : "—"}
              </span>
              {effectiveUsdcAddress ? (
                <button
                  type="button"
                  disabled={faucetPending}
                  onClick={() => void handleFaucet()}
                  className="rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 font-semibold text-emerald-300 transition hover:bg-emerald-500/25 disabled:opacity-50"
                >
                  {faucetPending ? "Minting…" : "+10k Faucet"}
                </button>
              ) : null}
            </div>
          ) : null}

          {/* Unclaimed Payouts Drawer Trigger */}
          <button
            type="button"
            onClick={onOpenPayouts}
            className="relative inline-flex min-h-[38px] items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-emerald-500/50 hover:text-white"
          >
            <span>Payouts</span>
            {unclaimedCount > 0 ? (
              <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-emerald-500 px-1.5 text-[11px] font-bold text-slate-950">
                {unclaimedCount}
              </span>
            ) : null}
          </button>

          <ConnectButton
            showBalance={false}
            chainStatus="icon"
            accountStatus="address"
          />
        </nav>
      </div>

      {authError || faucetFeedback ? (
        <div className="border-t border-slate-800/70 bg-slate-900/80 px-4 py-1.5 text-center text-xs">
          {authError ? (
            <span className="text-rose-300">Auth notice: {authError}</span>
          ) : null}
          {faucetFeedback ? (
            <span className="ml-3 text-emerald-300">{faucetFeedback}</span>
          ) : null}
        </div>
      ) : null}
    </header>
  );
}
