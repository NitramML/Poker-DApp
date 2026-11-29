"use client";

import { useId, useState, type FormEvent } from "react";
import { useAccount } from "wagmi";
import { useEscrowDeposit } from "@/hooks/useEscrowDeposit";
import { deriveOnChainTableId, parseUsdc } from "@/lib/contracts";
import type { GameMode } from "@/types/poker";
import { ModalDialog } from "./ModalDialog";
import { usePokerSession } from "./Providers";

interface CreateTableModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (tableId: string) => void;
}

const PAYOUT_PRESETS: Record<number, number[]> = {
  1: [100],
  2: [65, 35],
  3: [50, 30, 20],
};

export function CreateTableModal({
  open,
  onClose,
  onCreated,
}: CreateTableModalProps) {
  const { isConnected } = useAccount();
  const {
    authStatus,
    authenticateSocket,
    createTable,
    joinTableOnServer,
    announce,
  } = usePokerSession();
  const { step, error, setError, reset, ensureAllowanceAndDeposit } =
    useEscrowDeposit();

  const nameId = useId();
  const buyInId = useId();
  const initialStackId = useId();
  const maxPlayersId = useId();
  const bountyPctId = useId();
  const blindIntId = useId();

  const [name, setName] = useState("Base High Stakes");
  const [mode, setMode] = useState<GameMode>("cash");
  const [buyInInput, setBuyInInput] = useState("100");
  const [initialBuyInInput, setInitialBuyInInput] = useState("100");
  const [maxPlayers, setMaxPlayers] = useState(7);
  const [bountyPercent, setBountyPercent] = useState(10);
  const [blindIntervalSeconds, setBlindIntervalSeconds] = useState(300);
  const [paidPositions, setPaidPositions] = useState(2);

  const busy = step !== "idle";

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    try {
      if (!isConnected) {
        throw new Error("Connect your wallet first.");
      }
      if (authStatus !== "authenticated") {
        const authed = await authenticateSocket();
        if (!authed) return;
      }

      const buyIn = parseUsdc(buyInInput);
      const joinAmount =
        mode === "cash" ? parseUsdc(initialBuyInInput) : buyIn;
      if (buyIn <= 0n || joinAmount <= 0n) {
        throw new Error("Buy-in must be greater than 0 USDC.");
      }
      if (mode === "cash" && joinAmount < buyIn) {
        throw new Error("Initial Cash stack must be at least the minimum buy-in.");
      }

      const tableUuid = crypto.randomUUID();
      const onChainTableId = deriveOnChainTableId(tableUuid);

      const { txHash } = await ensureAllowanceAndDeposit({
        kind: "createAndJoin",
        onChainTableId,
        mode,
        buyIn,
        maxPlayers,
        depositAmount: joinAmount,
      });

      const payoutPercentages =
        mode === "tournament"
          ? PAYOUT_PRESETS[paidPositions]
          : mode === "bounty"
            ? [100]
            : [100];

      const created = await createTable({
        id: tableUuid,
        onChainTableId,
        name: name.trim() || `${mode.toUpperCase()} Table`,
        mode,
        buyIn: buyIn.toString(),
        maxPlayers,
        startingStack: mode === "cash" ? joinAmount.toString() : "10000",
        smallBlind:
          mode === "cash"
            ? (buyIn / 200n > 0n ? buyIn / 200n : 1n).toString()
            : "50",
        bigBlind:
          mode === "cash"
            ? ((buyIn / 200n > 0n ? buyIn / 200n : 1n) * 2n).toString()
            : "100",
        blindIntervalSeconds,
        paidPositions: mode === "tournament" ? paidPositions : 1,
        payoutPercentages,
        bountyPercentPerElim: bountyPercent,
      });

      await joinTableOnServer({
        tableId: created.id,
        amount: joinAmount.toString(),
        txHash,
      });

      announce(`Created and joined ${created.name}.`);
      reset();
      onCreated(created.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create table");
    }
  };

  return (
    <ModalDialog
      open={open}
      onClose={() => {
        if (!busy) {
          reset();
          onClose();
        }
      }}
      title="Create & Join Poker Table"
      subtitle="Deposits USDC into PokerEscrow and seats you at the table."
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        <div>
          <label
            htmlFor={nameId}
            className="mb-1 block text-sm font-medium text-slate-200"
          >
            Table Name
          </label>
          <input
            id={nameId}
            name="tableName"
            type="text"
            required
            maxLength={40}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base text-slate-100"
          />
        </div>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-slate-200">
            Game Mode
          </legend>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { value: "cash", label: "Cash 1:1" },
                { value: "bounty", label: "Bounty KO" },
                { value: "tournament", label: "Sit & Go" },
              ] as const
            ).map((opt) => (
              <label
                key={opt.value}
                className={`flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-lg border px-2 text-sm font-medium transition ${
                  mode === opt.value
                    ? "border-emerald-500 bg-emerald-500/15 text-emerald-300"
                    : "border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-600"
                }`}
              >
                <input
                  type="radio"
                  name="gameMode"
                  value={opt.value}
                  checked={mode === opt.value}
                  onChange={() => setMode(opt.value)}
                  className="accent-emerald-500"
                />
                <span>{opt.label}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor={buyInId}
              className="mb-1 block text-sm font-medium text-slate-200"
            >
              {mode === "cash" ? "Min Buy-In (USDC)" : "Fixed Buy-In (USDC)"}
            </label>
            <input
              id={buyInId}
              name="buyIn"
              type="text"
              inputMode="decimal"
              required
              value={buyInInput}
              onChange={(e) => {
                setBuyInInput(e.target.value);
                if (mode !== "cash") setInitialBuyInInput(e.target.value);
              }}
              className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base text-slate-100"
            />
          </div>

          {mode === "cash" ? (
            <div>
              <label
                htmlFor={initialStackId}
                className="mb-1 block text-sm font-medium text-slate-200"
              >
                Your Deposit (USDC)
              </label>
              <input
                id={initialStackId}
                name="initialDeposit"
                type="text"
                inputMode="decimal"
                required
                value={initialBuyInInput}
                onChange={(e) => setInitialBuyInInput(e.target.value)}
                className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base text-slate-100"
              />
            </div>
          ) : (
            <div>
              <label
                htmlFor={maxPlayersId}
                className="mb-1 block text-sm font-medium text-slate-200"
              >
                Max Seats (2–7)
              </label>
              <input
                id={maxPlayersId}
                name="maxPlayers"
                type="number"
                min={2}
                max={7}
                required
                value={maxPlayers}
                onChange={(e) =>
                  setMaxPlayers(Math.min(7, Math.max(2, Number(e.target.value))))
                }
                className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base text-slate-100"
              />
            </div>
          )}
        </div>

        {mode === "cash" ? (
          <div>
            <label
              htmlFor={maxPlayersId}
              className="mb-1 block text-sm font-medium text-slate-200"
            >
              Max Seats (2–7)
            </label>
            <input
              id={maxPlayersId}
              name="maxPlayers"
              type="number"
              min={2}
              max={7}
              required
              value={maxPlayers}
              onChange={(e) =>
                setMaxPlayers(Math.min(7, Math.max(2, Number(e.target.value))))
              }
              className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base text-slate-100"
            />
          </div>
        ) : null}

        {mode === "bounty" ? (
          <div>
            <label
              htmlFor={bountyPctId}
              className="mb-1 block text-sm font-medium text-slate-200"
            >
              KO Bounty (% of total pool per elimination)
            </label>
            <input
              id={bountyPctId}
              name="bountyPercent"
              type="number"
              min={1}
              max={Math.floor(100 / Math.max(1, maxPlayers - 1))}
              value={bountyPercent}
              onChange={(e) => setBountyPercent(Number(e.target.value))}
              className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base text-slate-100"
            />
            <p className="mt-1 text-xs text-slate-400">
              Max {(100 / Math.max(1, maxPlayers - 1)).toFixed(0)}% per KO for{" "}
              {maxPlayers} seats. Bounties are batched into one voucher on bust or win.
            </p>
          </div>
        ) : null}

        {mode === "tournament" ? (
          <div className="space-y-3">
            <div>
              <label
                htmlFor={blindIntId}
                className="mb-1 block text-sm font-medium text-slate-200"
              >
                Blind Doubling Interval (seconds)
              </label>
              <input
                id={blindIntId}
                name="blindInterval"
                type="number"
                min={30}
                max={3600}
                value={blindIntervalSeconds}
                onChange={(e) => setBlindIntervalSeconds(Number(e.target.value))}
                className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base text-slate-100"
              />
            </div>

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-slate-200">
                Paid Positions Split
              </legend>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { count: 1, label: "Top 1 (100%)" },
                  { count: 2, label: "Top 2 (65/35)" },
                  { count: 3, label: "Top 3 (50/30/20)" },
                ].map((opt) => (
                  <label
                    key={opt.count}
                    className={`flex min-h-[42px] cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2 text-xs font-medium ${
                      paidPositions === opt.count
                        ? "border-emerald-500 bg-emerald-500/15 text-emerald-300"
                        : "border-slate-700 bg-slate-900 text-slate-300"
                    }`}
                  >
                    <input
                      type="radio"
                      name="paidPositions"
                      value={opt.count}
                      checked={paidPositions === opt.count}
                      onChange={() => setPaidPositions(opt.count)}
                    />
                    <span>{opt.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          </div>
        ) : null}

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
              "Step 2/2: Confirm PokerEscrow create & deposit transaction…"}
            {step === "syncing" && "Syncing seat with game server…"}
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
            className="min-h-[44px] rounded-lg border border-slate-700 px-4 text-sm font-semibold text-slate-300 hover:border-slate-500 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy}
            className="min-h-[44px] rounded-lg bg-emerald-500 px-5 text-sm font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
          >
            {busy ? "Processing…" : "Approve & Deposit USDC"}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
