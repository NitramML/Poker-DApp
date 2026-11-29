"use client";

import { useId, useMemo, useState } from "react";
import { formatChips, formatUsdc } from "@/lib/contracts";
import type { GameMode, LobbyTableSummary } from "@/types/poker";
import { usePokerSession } from "./Providers";

interface LobbyViewProps {
  onOpenCreate: () => void;
  onSelectJoin: (table: LobbyTableSummary) => void;
  onWatchTable: (tableId: string) => void;
  onOpenEmergency: (onChainTableId?: `0x${string}`) => void;
}

const MODE_BADGE: Record<GameMode, string> = {
  cash: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
  bounty: "border-amber-500/40 bg-amber-500/15 text-amber-300",
  tournament: "border-sky-500/40 bg-sky-500/15 text-sky-300",
};

const MODE_LABEL: Record<GameMode, string> = {
  cash: "Cash 1:1",
  bounty: "Bounty KO",
  tournament: "Sit & Go",
};

export function LobbyView({
  onOpenCreate,
  onSelectJoin,
  onWatchTable,
  onOpenEmergency,
}: LobbyViewProps) {
  const { lobbyTables, refreshLobby } = usePokerSession();

  const captionId = useId();
  const minFilterId = useId();
  const maxFilterId = useId();

  const [modeFilter, setModeFilter] = useState<"all" | GameMode>("all");
  const [minBuyInFilter, setMinBuyInFilter] = useState("");
  const [maxBuyInFilter, setMaxBuyInFilter] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  const filteredTables = useMemo(() => {
    const minUnits = minBuyInFilter
      ? BigInt(Math.floor(Number(minBuyInFilter) * 1_000_000))
      : null;
    const maxUnits = maxBuyInFilter
      ? BigInt(Math.floor(Number(maxBuyInFilter) * 1_000_000))
      : null;

    return lobbyTables.filter((t) => {
      if (modeFilter !== "all" && t.mode !== modeFilter) return false;
      const buyIn = BigInt(t.buyIn);
      if (minUnits !== null && buyIn < minUnits) return false;
      if (maxUnits !== null && buyIn > maxUnits) return false;
      return true;
    });
  }, [lobbyTables, modeFilter, minBuyInFilter, maxBuyInFilter]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await refreshLobby();
    } catch {
      // Ignore if socket offline
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <section aria-labelledby="lobby-heading" className="space-y-6">
      <div className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-800/80 bg-gradient-to-br from-slate-900/90 via-slate-950 to-emerald-950/30 p-6 sm:flex-row sm:items-center">
        <div>
          <h1
            id="lobby-heading"
            tabIndex={-1}
            className="text-2xl font-bold tracking-tight text-slate-100"
          >
            Matchmaking Lobby
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Create or join 7-max Cash, Bounty KO, or Sit &amp; Go tables backed by
            trustless L2 USDC escrow.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => onOpenEmergency()}
            className="min-h-[44px] rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 text-sm font-semibold text-amber-300 transition hover:bg-amber-500/20"
          >
            24h Emergency Withdraw
          </button>
          <button
            type="button"
            onClick={onOpenCreate}
            className="min-h-[44px] rounded-xl bg-emerald-500 px-5 text-sm font-bold text-slate-950 shadow-lg shadow-emerald-500/20 transition hover:bg-emerald-400"
          >
            + Create Table
          </button>
        </div>
      </div>

      {/* Filters inside semantic <search> */}
      <search className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <fieldset className="space-y-2">
            <legend className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Game Mode
            </legend>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  { value: "all", label: "All Modes" },
                  { value: "cash", label: "Cash 1:1" },
                  { value: "bounty", label: "Bounty KO" },
                  { value: "tournament", label: "Sit & Go" },
                ] as const
              ).map((opt) => (
                <label
                  key={opt.value}
                  className={`flex min-h-[38px] cursor-pointer items-center gap-2 rounded-lg border px-3 text-xs font-semibold transition ${
                    modeFilter === opt.value
                      ? "border-emerald-500 bg-emerald-500/15 text-emerald-300"
                      : "border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-600"
                  }`}
                >
                  <input
                    type="radio"
                    name="lobbyModeFilter"
                    value={opt.value}
                    checked={modeFilter === opt.value}
                    onChange={() => setModeFilter(opt.value)}
                  />
                  <span>{opt.label}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label
                htmlFor={minFilterId}
                className="mb-1 block text-xs font-medium text-slate-400"
              >
                Min Buy-In (USDC)
              </label>
              <input
                id={minFilterId}
                type="text"
                inputMode="decimal"
                value={minBuyInFilter}
                onChange={(e) => setMinBuyInFilter(e.target.value)}
                placeholder="0"
                className="min-h-[38px] w-28 rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-slate-100"
              />
            </div>
            <div>
              <label
                htmlFor={maxFilterId}
                className="mb-1 block text-xs font-medium text-slate-400"
              >
                Max Buy-In (USDC)
              </label>
              <input
                id={maxFilterId}
                type="text"
                inputMode="decimal"
                value={maxBuyInFilter}
                onChange={(e) => setMaxBuyInFilter(e.target.value)}
                placeholder="Any"
                className="min-h-[38px] w-28 rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-slate-100"
              />
            </div>
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void handleRefresh()}
              className="min-h-[38px] rounded-lg border border-slate-700 bg-slate-950 px-3.5 text-xs font-semibold text-slate-200 hover:border-slate-500"
            >
              {refreshing ? "Syncing…" : "Refresh"}
            </button>
          </div>
        </div>
      </search>

      {/* Responsive Semantic Table */}
      <div
        tabIndex={0}
        role="region"
        aria-labelledby={captionId}
        className="lobby-table-wrapper rounded-2xl border border-slate-800 bg-slate-900/60"
      >
        <table className="lobby-table text-left text-sm">
          <caption id={captionId} className="visually-hidden">
            Active decentralized poker tables
          </caption>
          <thead className="bg-slate-950/95 text-xs uppercase tracking-wider text-slate-400">
            <tr>
              <th scope="col" className="px-4 py-3.5 font-semibold">
                Table
              </th>
              <th scope="col" className="px-4 py-3.5 font-semibold">
                Mode
              </th>
              <th scope="col" className="px-4 py-3.5 font-semibold">
                Buy-In / Blinds
              </th>
              <th scope="col" className="px-4 py-3.5 font-semibold">
                Players
              </th>
              <th scope="col" className="px-4 py-3.5 font-semibold">
                Status
              </th>
              <th scope="col" className="px-4 py-3.5 text-right font-semibold">
                Actions
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80">
            {filteredTables.length === 0 ? (
              <tr>
                <td
                  colSpan={6}
                  className="px-4 py-10 text-center text-sm text-slate-400"
                >
                  No active tables match your filters. Click{" "}
                  <strong className="text-emerald-300">+ Create Table</strong> to
                  launch one.
                </td>
              </tr>
            ) : (
              filteredTables.map((table) => {
                const isFull = table.currentPlayers >= table.maxPlayers;
                const joinBlocked =
                  isFull ||
                  table.status === "finished" ||
                  (table.mode !== "cash" && table.status !== "waiting");

                return (
                  <tr
                    key={table.id}
                    className="transition hover:bg-slate-800/35"
                  >
                    <th
                      scope="row"
                      className="px-4 py-3.5 font-semibold text-slate-100"
                    >
                      <div>{table.name}</div>
                      <div className="font-mono text-[11px] font-normal text-slate-500">
                        {table.onChainTableId.slice(0, 10)}…
                      </div>
                    </th>
                    <td className="px-4 py-3.5">
                      <span
                        className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold ${MODE_BADGE[table.mode]}`}
                      >
                        {MODE_LABEL[table.mode]}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 font-mono text-xs text-slate-200">
                      <div>${formatUsdc(table.buyIn)} USDC</div>
                      <div className="text-slate-400">
                        Blinds {formatChips(table.smallBlind, table.mode)}/
                        {formatChips(table.bigBlind, table.mode)}
                      </div>
                    </td>
                    <td className="px-4 py-3.5 font-mono text-sm text-slate-200">
                      {table.currentPlayers} / {table.maxPlayers}
                    </td>
                    <td className="px-4 py-3.5">
                      <span
                        className={`inline-flex rounded-md px-2 py-0.5 text-xs font-medium capitalize ${
                          table.status === "running"
                            ? "bg-emerald-500/15 text-emerald-300"
                            : table.status === "finished"
                              ? "bg-slate-800 text-slate-400"
                              : "bg-sky-500/15 text-sky-300"
                        }`}
                      >
                        {table.status}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <div className="flex flex-wrap justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => onWatchTable(table.id)}
                          className="min-h-[36px] rounded-lg border border-slate-700 bg-slate-950 px-3 text-xs font-semibold text-slate-200 hover:border-slate-500"
                        >
                          Open
                        </button>
                        <button
                          type="button"
                          disabled={joinBlocked}
                          onClick={() => onSelectJoin(table)}
                          className="min-h-[36px] rounded-lg bg-emerald-500 px-3 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
                        >
                          {isFull ? "Full" : "Join"}
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenEmergency(table.onChainTableId)}
                          aria-label={`Emergency withdraw for ${table.name}`}
                          className="min-h-[36px] rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 text-xs font-medium text-amber-300 hover:bg-amber-500/20"
                        >
                          24h Safety
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
