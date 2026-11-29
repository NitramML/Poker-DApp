"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useAccount } from "wagmi";
import { formatChips, formatUsdc, shortAddress } from "@/lib/contracts";
import { verifyShuffleClient } from "@/lib/fairness";
import type { LobbyTableSummary, PublicSeatView } from "@/types/poker";
import { PlayingCard } from "./PlayingCard";
import { usePokerSession } from "./Providers";

interface PokerTableViewProps {
  onBackToLobby: () => void;
  onOpenTopUp: (table: LobbyTableSummary) => void;
  onOpenPayouts: () => void;
  onOpenEmergency: (onChainTableId: `0x${string}`) => void;
}

// Clockwise oval seat coordinates starting from bottom-center hero (index 0)
const OVAL_POSITIONS = [
  "md:left-1/2 md:bottom-2 md:-translate-x-1/2", // 0: Hero (bottom center)
  "md:left-3 md:bottom-12", // 1: Bottom-left
  "md:left-2 md:top-14", // 2: Top-left
  "md:left-[28%] md:top-2 md:-translate-x-1/2", // 3: Upper-left
  "md:right-[28%] md:top-2 md:translate-x-1/2", // 4: Upper-right
  "md:right-2 md:top-14", // 5: Top-right
  "md:right-3 md:bottom-12", // 6: Bottom-right
] as const;

function formatCountdownMs(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${sec.toString().padStart(2, "0")}`;
}

export function PokerTableView({
  onBackToLobby,
  onOpenTopUp,
  onOpenPayouts,
  onOpenEmergency,
}: PokerTableViewProps) {
  const { address } = useAccount();
  const {
    activeTable,
    holeCards,
    startTable,
    sendAction,
    cashoutTable,
    announce,
  } = usePokerSession();

  const fairnessPopoverId = useId();
  const raiseSliderId = useId();
  const fairnessTriggerRef = useRef<HTMLButtonElement>(null);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [betTarget, setBetTarget] = useState<string>("0");
  const [actionBusy, setActionBusy] = useState(false);
  const [tableError, setTableError] = useState<string | null>(null);
  const [verifyStatus, setVerifyStatus] = useState<{
    valid: boolean;
    reason: string;
  } | null>(null);

  // Smooth tick for 30s turn countdown & Tournament blind timer
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 200);
    return () => clearInterval(id);
  }, []);

  const mySeat = useMemo(() => {
    if (!activeTable || !address) return null;
    return (
      activeTable.seats.find(
        (s) => s && s.address.toLowerCase() === address.toLowerCase()
      ) ?? null
    );
  }, [activeTable, address]);

  const rotatedSeats = useMemo(() => {
    if (!activeTable) return [];
    const max = activeTable.maxPlayers;
    const anchor = mySeat ? mySeat.seatIndex : 0;
    return Array.from({ length: max }, (_, visualSlot) => {
      const seatIdx = (anchor + visualSlot) % max;
      return {
        visualSlot,
        seatIdx,
        seat: activeTable.seats[seatIdx],
      };
    });
  }, [activeTable, mySeat]);

  const isMyTurn = Boolean(
    activeTable &&
      mySeat &&
      activeTable.activeSeat === mySeat.seatIndex &&
      activeTable.street !== "waiting"
  );

  const bettingBounds = useMemo(() => {
    if (!activeTable || !mySeat) {
      return {
        toCall: 0n,
        minTarget: 0n,
        maxTarget: 0n,
        currentBet: 0n,
        myChips: 0n,
        myStreetBet: 0n,
      };
    }
    const currentBet = BigInt(activeTable.currentBet);
    const minRaiseTo = BigInt(activeTable.minRaiseTo);
    const myStreetBet = BigInt(mySeat.streetBet);
    const myChips = BigInt(mySeat.chips);
    const toCall = currentBet > myStreetBet ? currentBet - myStreetBet : 0n;
    const maxTarget = myStreetBet + myChips;
    const rawMin = currentBet === 0n ? BigInt(activeTable.bigBlind) : minRaiseTo;
    const minTarget = rawMin > maxTarget ? maxTarget : rawMin;

    return {
      toCall,
      minTarget,
      maxTarget,
      currentBet,
      myChips,
      myStreetBet,
    };
  }, [activeTable, mySeat]);

  // Keep raise slider default synced to valid minTarget on turn changes
  useEffect(() => {
    setBetTarget(bettingBounds.minTarget.toString());
  }, [activeTable?.activeSeat, activeTable?.street, bettingBounds.minTarget]);

  // Clear stale verification banner when a new reveal arrives
  useEffect(() => {
    setVerifyStatus(null);
  }, [activeTable?.lastReveal?.handNumber]);

  if (!activeTable) return null;

  const { toCall, minTarget, maxTarget, currentBet, myChips } = bettingBounds;
  const parsedBetTarget = BigInt(betTarget || "0");
  const sliderPct =
    maxTarget > minTarget
      ? Number(((parsedBetTarget - minTarget) * 100n) / (maxTarget - minTarget))
      : 100;

  const potBig = BigInt(activeTable.potTotal);
  const canRaise = maxTarget > currentBet && myChips > toCall;
  const canStartHand =
    activeTable.street === "waiting" &&
    activeTable.status !== "finished" &&
    activeTable.seats.filter((s) => s && !s.eliminated && BigInt(s.chips) > 0n)
      .length >= 2;

  const handleAction = async (
    action: "fold" | "check" | "call" | "bet" | "raise" | "allin",
    amount?: string
  ) => {
    setTableError(null);
    setActionBusy(true);
    try {
      await sendAction(activeTable.id, action, amount);
    } catch (err) {
      setTableError(err instanceof Error ? err.message : "Action failed");
    } finally {
      setActionBusy(false);
    }
  };

  const handleStart = async () => {
    setTableError(null);
    setActionBusy(true);
    try {
      await startTable(activeTable.id);
    } catch (err) {
      setTableError(err instanceof Error ? err.message : "Failed to start hand");
    } finally {
      setActionBusy(false);
    }
  };

  const handleCashout = async () => {
    setTableError(null);
    setActionBusy(true);
    try {
      const res = await cashoutTable(activeTable.id);
      if (res.immediate) {
        announce("Cashout voucher signed. Open Payouts to claim USDC on-chain.");
        onOpenPayouts();
      } else {
        announce("Cashout queued: voucher will be issued after this hand ends.");
      }
    } catch (err) {
      setTableError(err instanceof Error ? err.message : "Cashout failed");
    } finally {
      setActionBusy(false);
    }
  };

  const handleVerifyLastDeck = () => {
    const rev = activeTable.lastReveal;
    if (!rev?.serverSeed || !rev.deckOrder) return;
    setVerifyStatus(
      verifyShuffleClient(rev.serverSeed, rev.seedCommitment, rev.deckOrder)
    );
  };

  const showDownMap = new Map(
    (activeTable.lastHandResult?.revealedHands ?? []).map((h) => [
      h.address.toLowerCase(),
      h,
    ])
  );

  const asLobbySummary: LobbyTableSummary = {
    id: activeTable.id,
    onChainTableId: activeTable.onChainTableId,
    name: activeTable.name,
    mode: activeTable.mode,
    status: activeTable.status,
    buyIn: activeTable.buyIn,
    smallBlind: activeTable.smallBlind,
    bigBlind: activeTable.bigBlind,
    currentPlayers: activeTable.currentPlayers,
    maxPlayers: activeTable.maxPlayers,
    paidPositions: activeTable.paidPositions,
    payoutPercentages: activeTable.payoutPercentages,
    bountyPercentPerElim: activeTable.bountyPercentPerElim,
    createdAt: Date.now(),
  };

  return (
    <section aria-labelledby="table-heading" className="space-y-4">
      {/* Top Table Info & Mode-Specific HUD */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/80 px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onBackToLobby}
            className="min-h-[38px] rounded-lg border border-slate-700 bg-slate-950 px-3 text-xs font-semibold text-slate-200 hover:border-slate-500"
          >
            ← Lobby
          </button>
          <div>
            <h1 id="table-heading" className="text-lg font-bold text-slate-100">
              {activeTable.name}
            </h1>
            <p className="text-xs text-slate-400">
              {activeTable.mode.toUpperCase()} · Hand #{activeTable.handNumber} ·
              Blinds {formatChips(activeTable.smallBlind, activeTable.mode)}/
              {formatChips(activeTable.bigBlind, activeTable.mode)}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Tournament Blind Timer & Paid Positions HUD */}
          {activeTable.mode === "tournament" ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-1.5 text-xs text-sky-200">
              <span className="font-semibold">
                Lvl {activeTable.blindLevel}
              </span>
              {activeTable.nextBlindIncreaseAt ? (
                <span className="font-mono">
                  Next: {formatCountdownMs(activeTable.nextBlindIncreaseAt - nowMs)}
                </span>
              ) : null}
              <span className="text-sky-300/80">
                · Pays {activeTable.payoutPercentages.join("% / ")}%
              </span>
            </div>
          ) : null}

          {/* Bounty KO HUD */}
          {activeTable.mode === "bounty" ? (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200">
              Pool: ${formatUsdc(activeTable.totalBuyInPool)} · KO Bounty:{" "}
              {activeTable.bountyPercentPerElim}% / elim
            </div>
          ) : null}

          {/* Cash HUD Controls */}
          {activeTable.mode === "cash" && mySeat ? (
            <>
              <button
                type="button"
                onClick={() => onOpenTopUp(asLobbySummary)}
                className="min-h-[38px] rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25"
              >
                + Top Up
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleCashout()}
                className="min-h-[38px] rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 text-xs font-semibold text-rose-200 hover:bg-rose-500/25"
              >
                {activeTable.street === "waiting"
                  ? "Leave / Cash Out"
                  : "Cash Out After Hand"}
              </button>
            </>
          ) : null}

          {/* Provably Fair Native Popover */}
          <button
            ref={fairnessTriggerRef}
            type="button"
            popoverTarget={fairnessPopoverId}
            className="min-h-[38px] rounded-lg border border-slate-700 bg-slate-950 px-3 text-xs font-semibold text-slate-200 hover:border-emerald-500/50"
          >
            Provably Fair
          </button>

          <button
            type="button"
            onClick={() => onOpenEmergency(activeTable.onChainTableId)}
            className="min-h-[38px] rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 text-xs font-semibold text-amber-300 hover:bg-amber-500/20"
          >
            24h Safety
          </button>
        </div>
      </div>

      {/* Native Popover for Commit-Reveal Verification */}
      <div
        id={fairnessPopoverId}
        popover="auto"
        className="m-auto w-[min(92vw,28rem)] rounded-2xl border border-slate-700 bg-slate-900 p-5 text-slate-100 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-emerald-300">
              Provably Fair Commit-Reveal
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Deck order is fixed before dealing via{" "}
              <code>keccak256(serverSeed)</code>.
            </p>
          </div>
          <button
            type="button"
            popoverTarget={fairnessPopoverId}
            popoverTargetAction="hide"
            onClick={() => {
              requestAnimationFrame(() => fairnessTriggerRef.current?.focus());
            }}
            className="rounded-md border border-slate-700 px-2 py-1 text-xs text-slate-300 hover:border-slate-500"
          >
            Close
          </button>
        </div>

        <div className="mt-4 space-y-3 text-xs">
          <div className="rounded-lg border border-slate-800 bg-slate-950 p-3">
            <div className="text-slate-400">Current Hand Commitment:</div>
            <div className="mt-1 break-all font-mono text-[11px] text-emerald-300">
              {activeTable.seedCommitment ?? "Waiting for next hand"}
            </div>
          </div>

          {activeTable.lastReveal ? (
            <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950 p-3">
              <div className="text-slate-400">
                Hand #{activeTable.lastReveal.handNumber} Revealed Seed:
              </div>
              <div className="break-all font-mono text-[11px] text-slate-200">
                {activeTable.lastReveal.serverSeed}
              </div>
              <button
                type="button"
                onClick={handleVerifyLastDeck}
                className="min-h-[34px] w-full rounded-lg bg-emerald-500/20 font-semibold text-emerald-300 hover:bg-emerald-500/30"
              >
                Verify Last 52-Card Shuffle in Browser
              </button>
              {verifyStatus ? (
                <div
                  className={`rounded p-2 ${
                    verifyStatus.valid
                      ? "bg-emerald-500/15 text-emerald-300"
                      : "bg-rose-500/15 text-rose-300"
                  }`}
                >
                  {verifyStatus.reason}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {/* 7-Max Oval Poker Table */}
      <div className="relative mx-auto min-h-[540px] w-full rounded-3xl border border-slate-800 bg-slate-950/95 p-4 md:h-[580px] md:p-8">
        {/* Felt Oval */}
        <div className="flex flex-col items-center justify-center rounded-[40px] border-[10px] border-slate-800 bg-[radial-gradient(ellipse_at_center,#065f46_0%,#064e3b_55%,#022c22_100%)] p-6 shadow-[inset_0_0_60px_rgba(0,0,0,0.65)] md:absolute md:inset-x-24 md:inset-y-20 md:rounded-[999px]">
          {/* Pot & Side Pots */}
          <div className="mb-4 text-center">
            <div className="inline-flex items-center gap-2 rounded-full border border-emerald-400/30 bg-slate-950/75 px-4 py-1 text-sm font-bold text-amber-300 shadow">
              <span>Pot:</span>
              <span className="font-mono">
                {formatChips(activeTable.potTotal, activeTable.mode)}
              </span>
            </div>
            {activeTable.sidePots.length > 1 ? (
              <div className="mt-1.5 flex flex-wrap justify-center gap-1.5 text-[11px] text-emerald-100/80">
                {activeTable.sidePots.map((sp, i) => (
                  <span
                    key={i}
                    className="rounded-full bg-slate-950/60 px-2 py-0.5 font-mono"
                  >
                    {i === 0 ? "Main" : `Side ${i}`}:{" "}
                    {formatChips(sp.amount, activeTable.mode)}
                  </span>
                ))}
              </div>
            ) : null}
          </div>

          {/* 5 Community Cards */}
          <div
            aria-label="Community cards"
            className="flex min-h-[68px] items-center justify-center gap-2"
          >
            {Array.from({ length: 5 }, (_, idx) => {
              const card = activeTable.communityCards[idx];
              return card ? (
                <PlayingCard key={card.code} card={card} size="md" />
              ) : (
                <div
                  key={idx}
                  aria-hidden="true"
                  className="h-16 w-12 rounded-lg border border-dashed border-emerald-300/20 bg-slate-950/25"
                />
              );
            })}
          </div>

          {/* Start Hand / Last Hand Summary / Finished Banner */}
          <div className="mt-4 text-center">
            {activeTable.status === "finished" ? (
              <div className="rounded-xl border border-amber-400/40 bg-slate-950/85 px-4 py-2 text-xs text-amber-200">
                Table finished! Open <strong>Payouts</strong> to claim your
                signed USDC voucher(s).
              </div>
            ) : canStartHand ? (
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleStart()}
                className="min-h-[42px] rounded-xl bg-amber-400 px-5 text-sm font-bold text-slate-950 shadow-lg transition hover:bg-amber-300 disabled:opacity-50"
              >
                {activeTable.handNumber === 0 ? "Deal First Hand" : "Deal Next Hand"}
              </button>
            ) : activeTable.street === "waiting" ? (
              <p className="text-xs text-emerald-100/75">
                Waiting for at least 2 seated players to start…
              </p>
            ) : null}

            {activeTable.lastHandResult && activeTable.street === "waiting" ? (
              <div className="mt-2 rounded-lg bg-slate-950/75 px-3 py-1.5 text-xs text-emerald-200">
                Hand #{activeTable.lastHandResult.handNumber}:{" "}
                {activeTable.lastHandResult.pots
                  .map((p) =>
                    p.winners
                      .map(
                        (w) =>
                          `${shortAddress(w.address)} won ${formatChips(
                            w.share,
                            activeTable.mode
                          )}${w.handDescription ? ` (${w.handDescription})` : ""}`
                      )
                      .join(", ")
                  )
                  .join(" · ")}
              </div>
            ) : null}
          </div>
        </div>

        {/* 7 Seat Pods */}
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 md:mt-0 md:block">
          {rotatedSeats.map(({ visualSlot, seatIdx, seat }) => {
            const posClass = OVAL_POSITIONS[visualSlot % OVAL_POSITIONS.length];
            const isHero =
              seat &&
              address &&
              seat.address.toLowerCase() === address.toLowerCase();
            const isTurn =
              seat &&
              activeTable.activeSeat === seatIdx &&
              activeTable.street !== "waiting";
            const turnRemainingMs =
              isTurn && activeTable.turnDeadline
                ? Math.max(0, activeTable.turnDeadline - nowMs)
                : 0;
            const turnPct = Math.min(100, (turnRemainingMs / 30_000) * 100);

            const showdownHand = seat
              ? showDownMap.get(seat.address.toLowerCase())
              : undefined;

            return (
              <SeatPod
                key={seatIdx}
                seat={seat}
                seatIdx={seatIdx}
                posClass={posClass}
                isHero={Boolean(isHero)}
                isDealer={activeTable.dealerSeat === seatIdx}
                isSB={activeTable.smallBlindSeat === seatIdx}
                isBB={activeTable.bigBlindSeat === seatIdx}
                isTurn={Boolean(isTurn)}
                turnPct={turnPct}
                turnSec={Math.ceil(turnRemainingMs / 1000)}
                mode={activeTable.mode}
                heroHoleCards={isHero ? holeCards : []}
                showdownCards={showdownHand?.holeCards}
              />
            );
          })}
        </div>
      </div>

      {tableError ? (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-sm text-rose-200"
        >
          {tableError}
        </div>
      ) : null}

      {/* Player Action Bar (enabled strictly on player's turn) */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={!isMyTurn || actionBusy}
              onClick={() => void handleAction("fold")}
              className="min-h-[44px] rounded-xl border border-rose-500/40 bg-rose-500/15 px-5 text-sm font-bold text-rose-200 transition hover:bg-rose-500/25 disabled:cursor-not-allowed disabled:opacity-35"
            >
              Fold
            </button>

            {toCall === 0n ? (
              <button
                type="button"
                disabled={!isMyTurn || actionBusy}
                onClick={() => void handleAction("check")}
                className="min-h-[44px] rounded-xl border border-slate-600 bg-slate-800 px-5 text-sm font-bold text-slate-100 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-35"
              >
                Check
              </button>
            ) : (
              <button
                type="button"
                disabled={!isMyTurn || actionBusy}
                onClick={() => void handleAction("call")}
                className="min-h-[44px] rounded-xl border border-sky-500/40 bg-sky-500/20 px-5 text-sm font-bold text-sky-200 transition hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-35"
              >
                Call{" "}
                {formatChips(
                  myChips < toCall ? myChips : toCall,
                  activeTable.mode
                )}
              </button>
            )}
          </div>

          {/* Bet / Raise Slider & Presets */}
          <div className="flex flex-1 flex-wrap items-center gap-3 lg:justify-end">
            <div className="flex items-center gap-1.5">
              {[
                { label: "Min", val: minTarget },
                {
                  label: "½ Pot",
                  val: clampBigInt(
                    currentBet + (potBig > 0n ? potBig / 2n : minTarget),
                    minTarget,
                    maxTarget
                  ),
                },
                {
                  label: "Pot",
                  val: clampBigInt(
                    currentBet + (potBig > 0n ? potBig : minTarget),
                    minTarget,
                    maxTarget
                  ),
                },
                { label: "All-In", val: maxTarget },
              ].map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  disabled={!isMyTurn || !canRaise || actionBusy}
                  onClick={() => setBetTarget(preset.val.toString())}
                  className="min-h-[34px] rounded-lg border border-slate-700 bg-slate-950 px-2.5 text-xs font-semibold text-slate-300 hover:border-emerald-500/50 disabled:cursor-not-allowed disabled:opacity-35"
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div className="flex min-w-[180px] flex-1 items-center gap-3 sm:max-w-xs">
              <label htmlFor={raiseSliderId} className="visually-hidden">
                Bet or raise amount
              </label>
              <input
                id={raiseSliderId}
                type="range"
                disabled={!isMyTurn || !canRaise || actionBusy}
                min={minTarget.toString()}
                max={maxTarget.toString()}
                step="1"
                value={clampBigInt(parsedBetTarget, minTarget, maxTarget).toString()}
                onChange={(e) => setBetTarget(e.target.value)}
                style={
                  { "--progress": `${sliderPct}%` } as React.CSSProperties
                }
                className="w-full cursor-pointer accent-emerald-500 disabled:cursor-not-allowed disabled:opacity-35"
              />
            </div>

            <button
              type="button"
              disabled={!isMyTurn || !canRaise || actionBusy}
              onClick={() => {
                const target = clampBigInt(parsedBetTarget, minTarget, maxTarget);
                if (target === maxTarget) {
                  void handleAction("allin");
                } else {
                  void handleAction(
                    currentBet === 0n ? "bet" : "raise",
                    target.toString()
                  );
                }
              }}
              className="min-h-[44px] min-w-[140px] rounded-xl bg-emerald-500 px-5 text-sm font-bold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
            >
              {parsedBetTarget >= maxTarget
                ? `All-In ${formatChips(maxTarget, activeTable.mode)}`
                : currentBet === 0n
                  ? `Bet ${formatChips(
                      clampBigInt(parsedBetTarget, minTarget, maxTarget),
                      activeTable.mode
                    )}`
                  : `Raise to ${formatChips(
                      clampBigInt(parsedBetTarget, minTarget, maxTarget),
                      activeTable.mode
                    )}`}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

function clampBigInt(val: bigint, min: bigint, max: bigint): bigint {
  if (val < min) return min;
  if (val > max) return max;
  return val;
}

interface SeatPodProps {
  seat: PublicSeatView | null;
  seatIdx: number;
  posClass: string;
  isHero: boolean;
  isDealer: boolean;
  isSB: boolean;
  isBB: boolean;
  isTurn: boolean;
  turnPct: number;
  turnSec: number;
  mode: "cash" | "bounty" | "tournament";
  heroHoleCards: ReturnType<typeof usePokerSession>["holeCards"];
  showdownCards?: ReturnType<typeof usePokerSession>["holeCards"];
}

function SeatPod({
  seat,
  seatIdx,
  posClass,
  isHero,
  isDealer,
  isSB,
  isBB,
  isTurn,
  turnPct,
  turnSec,
  mode,
  heroHoleCards,
  showdownCards,
}: SeatPodProps) {
  if (!seat) {
    return (
      <div
        className={`md:absolute ${posClass} flex h-20 w-full items-center justify-center rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 px-3 text-xs text-slate-600 md:w-44`}
      >
        Seat {seatIdx + 1} · Open
      </div>
    );
  }

  const displayedCards =
    heroHoleCards.length === 2
      ? heroHoleCards
      : showdownCards && showdownCards.length === 2
        ? showdownCards
        : null;

  return (
    <div
      className={`md:absolute ${posClass} relative w-full rounded-2xl border px-3 py-2.5 backdrop-blur-md transition md:w-48 ${
        isTurn
          ? "border-amber-400 bg-slate-900/95 shadow-[0_0_24px_rgba(251,191,36,0.3)]"
          : isHero
            ? "border-emerald-500/60 bg-slate-900/95"
            : "border-slate-700/80 bg-slate-900/90"
      } ${seat.folded || seat.eliminated ? "opacity-55" : ""}`}
    >
      {/* Cards floating above seat */}
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <div className="flex gap-1">
          {displayedCards ? (
            displayedCards.map((c) => (
              <PlayingCard
                key={c.code}
                card={c}
                size="sm"
                highlight={isHero}
              />
            ))
          ) : seat.hasCards && !seat.folded ? (
            <>
              <PlayingCard faceDown size="sm" />
              <PlayingCard faceDown size="sm" />
            </>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-1">
          {isDealer ? (
            <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-amber-400 text-[10px] font-black text-slate-950">
              D
            </span>
          ) : null}
          {isSB ? (
            <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-bold text-sky-300">
              SB
            </span>
          ) : null}
          {isBB ? (
            <span className="rounded bg-purple-500/20 px-1.5 py-0.5 text-[10px] font-bold text-purple-300">
              BB
            </span>
          ) : null}
        </div>
      </div>

      <div className="flex items-center justify-between gap-1 text-xs">
        <div className="flex items-center gap-1.5 truncate font-mono font-semibold text-slate-100">
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-full ${
              seat.connected ? "bg-emerald-400" : "bg-slate-500"
            }`}
          />
          <span>{isHero ? "You" : shortAddress(seat.address)}</span>
        </div>
        <span className="font-mono font-bold text-emerald-300">
          {formatChips(seat.chips, mode)}
        </span>
      </div>

      <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400">
        <span>
          {seat.eliminated
            ? `Out #${seat.finishRank}`
            : seat.allIn
              ? "ALL-IN"
              : seat.folded
                ? "Folded"
                : BigInt(seat.streetBet) > 0n
                  ? `Bet ${formatChips(seat.streetBet, mode)}`
                  : "Ready"}
        </span>
        {mode === "bounty" && BigInt(seat.earnedBounty) > 0n ? (
          <span className="font-mono font-semibold text-amber-300">
            KO ${formatUsdc(seat.earnedBounty)}
          </span>
        ) : null}
      </div>

      {/* 30s Active Turn Countdown Bar */}
      {isTurn ? (
        <div className="mt-1.5 space-y-0.5">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full bg-amber-400 transition-[width] duration-200"
              style={{ width: `${turnPct}%` }}
            />
          </div>
          <div className="text-right font-mono text-[10px] text-amber-300">
            {turnSec}s
          </div>
        </div>
      ) : null}
    </div>
  );
}
