"use client";

import { useEffect, useState } from "react";
import { useAccount, usePublicClient, useWriteContract } from "wagmi";
import {
  POKER_ESCROW_ABI,
  formatUsdc,
  shortAddress,
} from "@/lib/contracts";
import type { PayoutVoucherView } from "@/types/poker";
import { ModalDialog } from "./ModalDialog";
import { usePokerSession } from "./Providers";

interface PayoutsModalProps {
  open: boolean;
  onClose: () => void;
}

const REASON_LABELS: Record<PayoutVoucherView["reason"], string> = {
  cashout: "Cash Table Exit",
  bounty: "KO Bounty",
  tournament: "Tournament Prize",
  bounty_and_prize: "Batched KO Bounties + Prize",
};

export function PayoutsModal({ open, onClose }: PayoutsModalProps) {
  const { address } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const {
    vouchers,
    claimedVoucherKeys,
    markVoucherClaimed,
    effectiveEscrowAddress,
    serverConfig,
    refreshVouchers,
    announce,
  } = usePokerSession();

  const [claimingKey, setClaimingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const voucherKey = (v: PayoutVoucherView) =>
    `${v.tableId.toLowerCase()}:${v.player.toLowerCase()}:${v.nonce}`;

  useEffect(() => {
    if (open) {
      void refreshVouchers();
    }
  }, [open, refreshVouchers]);

  const handleClaim = async (v: PayoutVoucherView) => {
    setError(null);
    if (!effectiveEscrowAddress) {
      setError("PokerEscrow address is not configured.");
      return;
    }
    const key = voucherKey(v);
    setClaimingKey(key);
    try {
      const hash = await writeContractAsync({
        address: effectiveEscrowAddress,
        abi: POKER_ESCROW_ABI,
        functionName: "claimPayout",
        args: [
          v.tableId,
          v.player,
          BigInt(v.amount),
          BigInt(v.nonce),
          v.signature,
        ],
      });
      if (publicClient) {
        await publicClient.waitForTransactionReceipt({ hash });
      }
      markVoucherClaimed(key);
      announce(`Claimed $${formatUsdc(v.amount)} USDC on-chain.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "claimPayout failed");
    } finally {
      setClaimingKey(null);
    }
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="Unclaimed Payouts & EIP-712 Vouchers"
      subtitle={
        address
          ? `Signed vouchers for ${shortAddress(address)}`
          : "Connect a wallet to view signed vouchers."
      }
    >
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-slate-400">
            Redeem vouchers on-chain via{" "}
            <code className="text-emerald-300">PokerEscrow.claimPayout()</code>.
          </p>
          <button
            type="button"
            onClick={() => {
              void refreshVouchers();
            }}
            className="min-h-[34px] rounded-md border border-slate-700 px-3 text-xs font-semibold text-slate-300 hover:border-slate-500"
          >
            Refresh
          </button>
        </div>

        {error ? (
          <div
            role="alert"
            className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200"
          >
            {error}
          </div>
        ) : null}

        {vouchers.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-700 bg-slate-900/60 p-6 text-center text-sm text-slate-400">
            No signed payout vouchers yet. Cash out from a Cash table, score KO
            bounties, or finish in paid Tournament positions to receive vouchers.
          </div>
        ) : (
          <ul className="space-y-3">
            {vouchers.map((v) => {
              const key = voucherKey(v);
              const claimed = claimedVoucherKeys[key] ?? false;
              const isClaiming = claimingKey === key;

              return (
                <li
                  key={key}
                  className="flex flex-col justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/90 p-4 sm:flex-row sm:items-center"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-base font-bold text-emerald-300">
                        ${formatUsdc(v.amount)} USDC
                      </span>
                      <span className="rounded-full border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
                        {REASON_LABELS[v.reason]}
                      </span>
                      {claimed ? (
                        <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                          Claimed
                        </span>
                      ) : (
                        <span className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-300">
                          Claimable
                        </span>
                      )}
                    </div>
                    <p className="font-mono text-xs text-slate-400">
                      Table {shortAddress(v.tableId)} · Nonce #{v.nonce}
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={claimed || isClaiming || serverConfig.chainBypass}
                    onClick={() => void handleClaim(v)}
                    className="min-h-[40px] shrink-0 rounded-lg bg-emerald-500 px-4 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
                  >
                    {claimed
                      ? "Claimed On-Chain"
                      : isClaiming
                        ? "Confirming…"
                        : serverConfig.chainBypass
                          ? "Chain Bypass Active"
                          : `Claim $${formatUsdc(v.amount)}`}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </ModalDialog>
  );
}
