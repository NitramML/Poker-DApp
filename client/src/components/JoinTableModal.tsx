"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { useAccount } from "wagmi";
import { useEscrowDeposit } from "@/hooks/useEscrowDeposit";
import { formatUsdc, parseUsdc } from "@/lib/contracts";
import type { LobbyTableSummary } from "@/types/poker";
import { ModalDialog } from "./ModalDialog";
import { usePokerSession } from "./Providers";

interface JoinTableModalProps {
  table: LobbyTableSummary | null;
  isTopUp?: boolean;
  onClose: () => void;
  onJoined: (tableId: string) => void;
}

export function JoinTableModal({
  table,
  isTopUp = false,
  onClose,
  onJoined,
}: JoinTableModalProps) {
  const { isConnected } = useAccount();
  const {
    authStatus,
    authenticateSocket,
    joinTableOnServer,
    announce,
  } = usePokerSession();
  const { step, error, setError, reset, ensureAllowanceAndDeposit } =
    useEscrowDeposit();

  const amountId = useId();
  const [amountInput, setAmountInput] = useState("100");

  useEffect(() => {
    if (table) {
      setAmountInput(formatUsdc(table.buyIn, 6).replace(/,/g, ""));
      reset();
    }
  }, [table]); // eslint-disable-line react-hooks/exhaustive-deps

  const busy = step !== "idle";

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!table) return;
    setError(null);

    try {
      if (!isConnected) {
        throw new Error("Connect your wallet first.");
      }
      if (authStatus !== "authenticated") {
        const authed = await authenticateSocket();
        if (!authed) return;
      }

      const minBuyIn = BigInt(table.buyIn);
      const depositAmount =
        table.mode === "cash" ? parseUsdc(amountInput) : minBuyIn;

      if (depositAmount <= 0n) {
        throw new Error("Deposit amount must be positive.");
      }
      if (!isTopUp && table.mode === "cash" && depositAmount < minBuyIn) {
        throw new Error(
          `Cash buy-in must be at least $${formatUsdc(minBuyIn)} USDC.`
        );
      }

      const { txHash } = await ensureAllowanceAndDeposit({
        kind: "join",
        onChainTableId: table.onChainTableId,
        depositAmount,
      });

      await joinTableOnServer({
        tableId: table.id,
        amount: depositAmount.toString(),
        txHash,
      });

      announce(
        isTopUp
          ? `Topped up $${formatUsdc(depositAmount)} USDC.`
          : `Joined ${table.name}.`
      );
      reset();
      onJoined(table.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to join table");
    }
  };

  return (
    <ModalDialog
      open={Boolean(table)}
      onClose={() => {
        if (!busy) {
          reset();
          onClose();
        }
      }}
      title={isTopUp ? "Top Up Cash Stack" : `Join ${table?.name ?? "Table"}`}
      subtitle={
        table
          ? `${table.mode.toUpperCase()} · Buy-In $${formatUsdc(table.buyIn)} USDC`
          : undefined
      }
    >
      {table ? (
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div>
            <label
              htmlFor={amountId}
              className="mb-1 block text-sm font-medium text-slate-200"
            >
              Deposit Amount (USDC)
            </label>
            <input
              id={amountId}
              name="depositAmount"
              type="text"
              inputMode="decimal"
              required
              readOnly={table.mode !== "cash"}
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value)}
              className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base text-slate-100 read-only:opacity-75"
            />
            <p className="mt-1 text-xs text-slate-400">
              {table.mode === "cash"
                ? isTopUp
                  ? "Adds USDC 1:1 to your table stack (applied before next hand if mid-hand)."
                  : `Minimum buy-in is $${formatUsdc(table.buyIn)} USDC. Chips map 1:1 to USDC.`
                : "Fixed buy-in mode: exact buy-in amount required."}
            </p>
          </div>

          {busy ? (
            <div
              role="status"
              aria-live="polite"
              className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-200"
            >
              {step === "checking" && "Checking MockUSDC allowance…"}
              {step === "approving" &&
                "Step 1/2: Confirm USDC approval in your wallet…"}
              {step === "depositing" &&
                "Step 2/2: Confirm PokerEscrow.joinTable() deposit…"}
              {step === "syncing" && "Verifying on-chain deposit & seating you…"}
            </div>
          ) : null}

          {error ? (
            <div
              role="alert"
              className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200"
            >
              {error}
            </div>
          ) : null}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                reset();
                onClose();
              }}
              className="min-h-[44px] rounded-lg border border-slate-700 px-4 text-sm font-semibold text-slate-300 hover:border-slate-500"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="min-h-[44px] rounded-lg bg-emerald-500 px-5 text-sm font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
            >
              {busy ? "Processing…" : "Approve & Join Table"}
            </button>
          </div>
        </form>
      ) : null}
    </ModalDialog>
  );
}
