"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { useAccount, usePublicClient, useWriteContract } from "wagmi";
import { POKER_ESCROW_ABI, formatUsdc } from "@/lib/contracts";
import { ModalDialog } from "./ModalDialog";
import { usePokerSession } from "./Providers";

interface EmergencyWithdrawModalProps {
  open: boolean;
  initialOnChainTableId?: `0x${string}` | null;
  onClose: () => void;
}

interface EmergencyStatus {
  eligible: boolean;
  unlockTime: bigint;
  estimatedRefund: bigint;
  playerDeposit: bigint;
}

export function EmergencyWithdrawModal({
  open,
  initialOnChainTableId,
  onClose,
}: EmergencyWithdrawModalProps) {
  const { address } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const { lobbyTables, effectiveEscrowAddress, announce } = usePokerSession();

  const tableInputId = useId();
  const [tableIdInput, setTableIdInput] = useState("");
  const [status, setStatus] = useState<EmergencyStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [txSuccess, setTxSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (initialOnChainTableId) {
      setTableIdInput(initialOnChainTableId);
    } else if (!tableIdInput && lobbyTables[0]?.onChainTableId) {
      setTableIdInput(lobbyTables[0].onChainTableId);
    }
  }, [initialOnChainTableId, lobbyTables, tableIdInput]);

  const checkEligibility = useCallback(async () => {
    setError(null);
    setTxSuccess(null);
    if (!publicClient || !effectiveEscrowAddress || !address) return;
    if (!tableIdInput.startsWith("0x") || tableIdInput.length !== 66) {
      setStatus(null);
      return;
    }

    setLoading(true);
    try {
      const targetId = tableIdInput as `0x${string}`;
      const [res, deposit] = await Promise.all([
        publicClient.readContract({
          address: effectiveEscrowAddress,
          abi: POKER_ESCROW_ABI,
          functionName: "canEmergencyWithdraw",
          args: [targetId, address],
        }),
        publicClient.readContract({
          address: effectiveEscrowAddress,
          abi: POKER_ESCROW_ABI,
          functionName: "playerDeposits",
          args: [targetId, address],
        }),
      ]);
      setStatus({
        eligible: res[0],
        unlockTime: res[1],
        estimatedRefund: res[2],
        playerDeposit: deposit,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to inspect table");
    } finally {
      setLoading(false);
    }
  }, [publicClient, effectiveEscrowAddress, address, tableIdInput]);

  useEffect(() => {
    if (open) {
      void checkEligibility();
    }
  }, [open, checkEligibility]);

  const handleWithdraw = async () => {
    if (!effectiveEscrowAddress || !tableIdInput) return;
    setError(null);
    setSubmitting(true);
    try {
      const hash = await writeContractAsync({
        address: effectiveEscrowAddress,
        abi: POKER_ESCROW_ABI,
        functionName: "emergencyWithdraw",
        args: [tableIdInput as `0x${string}`],
      });
      if (publicClient) {
        await publicClient.waitForTransactionReceipt({ hash });
      }
      setTxSuccess("Emergency withdrawal confirmed on-chain.");
      announce("Emergency USDC refund confirmed.");
      await checkEligibility();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "emergencyWithdraw reverted"
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="Trustless 24h Emergency Withdraw"
      subtitle="Reclaim escrowed USDC directly from PokerEscrow if a table remains unsettled for 24 hours."
    >
      <div className="space-y-4">
        <div>
          <label
            htmlFor={tableInputId}
            className="mb-1 block text-sm font-medium text-slate-200"
          >
            On-Chain Table ID (bytes32)
          </label>
          <div className="flex gap-2">
            <input
              id={tableInputId}
              type="text"
              value={tableIdInput}
              onChange={(e) => setTableIdInput(e.target.value.trim())}
              placeholder="0x..."
              spellCheck={false}
              className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 font-mono text-xs text-slate-100"
            />
            <button
              type="button"
              onClick={() => void checkEligibility()}
              disabled={loading}
              className="min-h-[44px] shrink-0 rounded-lg border border-slate-700 px-3 text-xs font-semibold text-slate-200 hover:border-slate-500"
            >
              {loading ? "Checking…" : "Inspect"}
            </button>
          </div>
          {lobbyTables.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {lobbyTables.slice(0, 4).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTableIdInput(t.onChainTableId)}
                  className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:border-emerald-500/50"
                >
                  {t.name}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        {status ? (
          <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-900/80 p-4 text-xs">
            <div className="flex justify-between">
              <span className="text-slate-400">Your Escrow Deposit:</span>
              <span className="font-mono font-semibold text-slate-100">
                ${formatUsdc(status.playerDeposit)} USDC
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Estimated Refund:</span>
              <span className="font-mono font-semibold text-emerald-300">
                ${formatUsdc(status.estimatedRefund)} USDC
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">24h Safety Unlock:</span>
              <span className="text-slate-200">
                {status.unlockTime > 0n
                  ? new Date(Number(status.unlockTime) * 1000).toLocaleString()
                  : "No active deposit"}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Status:</span>
              <span
                className={
                  status.eligible ? "font-semibold text-emerald-300" : "text-amber-300"
                }
              >
                {status.eligible
                  ? "Eligible Now"
                  : status.playerDeposit === 0n
                    ? "No withdrawable deposit"
                    : "Locked until 24h timeout"}
              </span>
            </div>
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

        {txSuccess ? (
          <div
            role="status"
            className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-200"
          >
            {txSuccess}
          </div>
        ) : null}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] rounded-lg border border-slate-700 px-4 text-sm font-semibold text-slate-300 hover:border-slate-500"
          >
            Close
          </button>
          <button
            type="button"
            disabled={!status?.eligible || submitting}
            onClick={() => void handleWithdraw()}
            className="min-h-[44px] rounded-lg bg-amber-500 px-5 text-sm font-bold text-slate-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
          >
            {submitting ? "Withdrawing…" : "Execute Emergency Withdraw"}
          </button>
        </div>
      </div>
    </ModalDialog>
  );
}
