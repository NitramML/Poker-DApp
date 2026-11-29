"use client";

import { useMemo, useState } from "react";
import { CreateTableModal } from "@/components/CreateTableModal";
import { EmergencyWithdrawModal } from "@/components/EmergencyWithdrawModal";
import { Header } from "@/components/Header";
import { JoinTableModal } from "@/components/JoinTableModal";
import { LobbyView } from "@/components/LobbyView";
import { PayoutsModal } from "@/components/PayoutsModal";
import { PokerTableView } from "@/components/PokerTableView";
import { usePokerSession } from "@/components/Providers";
import type { LobbyTableSummary } from "@/types/poker";

export default function HomePage() {
  const {
    activeTable,
    vouchers,
    claimedVoucherKeys,
    subscribeTable,
    leaveTableView,
  } = usePokerSession();

  const [createOpen, setCreateOpen] = useState(false);
  const [joinTarget, setJoinTarget] = useState<{
    table: LobbyTableSummary;
    isTopUp: boolean;
  } | null>(null);
  const [payoutsOpen, setPayoutsOpen] = useState(false);
  const [emergencyTarget, setEmergencyTarget] = useState<
    `0x${string}` | null | undefined
  >(undefined);

  const unclaimedCount = useMemo(
    () =>
      vouchers.filter(
        (v) =>
          !claimedVoucherKeys[
            `${v.tableId.toLowerCase()}:${v.player.toLowerCase()}:${v.nonce}`
          ]
      ).length,
    [vouchers, claimedVoucherKeys]
  );

  const handleOpenTable = async (tableId: string) => {
    try {
      await subscribeTable(tableId);
    } catch {
      // Ignore if table unavailable
    }
  };

  return (
    <div className="flex min-h-screen flex-col">
      <Header
        onOpenPayouts={() => setPayoutsOpen(true)}
        unclaimedCount={unclaimedCount}
      />

      <main
        id="main-content"
        className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6"
      >
        {activeTable ? (
          <PokerTableView
            onBackToLobby={leaveTableView}
            onOpenTopUp={(table) => setJoinTarget({ table, isTopUp: true })}
            onOpenPayouts={() => setPayoutsOpen(true)}
            onOpenEmergency={(onChainId) => setEmergencyTarget(onChainId)}
          />
        ) : (
          <LobbyView
            onOpenCreate={() => setCreateOpen(true)}
            onSelectJoin={(table) => setJoinTarget({ table, isTopUp: false })}
            onWatchTable={(id) => void handleOpenTable(id)}
            onOpenEmergency={(onChainId) =>
              setEmergencyTarget(onChainId ?? null)
            }
          />
        )}
      </main>

      <CreateTableModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(id) => void handleOpenTable(id)}
      />

      <JoinTableModal
        table={joinTarget?.table ?? null}
        isTopUp={joinTarget?.isTopUp ?? false}
        onClose={() => setJoinTarget(null)}
        onJoined={(id) => void handleOpenTable(id)}
      />

      <PayoutsModal
        open={payoutsOpen}
        onClose={() => setPayoutsOpen(false)}
      />

      <EmergencyWithdrawModal
        open={emergencyTarget !== undefined}
        initialOnChainTableId={emergencyTarget ?? null}
        onClose={() => setEmergencyTarget(undefined)}
      />
    </div>
  );
}
