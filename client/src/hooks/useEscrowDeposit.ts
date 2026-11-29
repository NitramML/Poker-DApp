"use client";

import { useState } from "react";
import { useAccount, usePublicClient, useWriteContract } from "wagmi";
import {
  GAME_MODE_TO_UINT8,
  MOCK_USDC_ABI,
  POKER_ESCROW_ABI,
} from "@/lib/contracts";
import { usePokerSession } from "@/components/Providers";
import type { GameMode } from "@/types/poker";

export type DepositStep =
  | "idle"
  | "checking"
  | "approving"
  | "depositing"
  | "syncing";

export function useEscrowDeposit() {
  const { address } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const {
    effectiveEscrowAddress,
    effectiveUsdcAddress,
    serverConfig,
  } = usePokerSession();

  const [step, setStep] = useState<DepositStep>("idle");
  const [error, setError] = useState<string | null>(null);

  const ensureAllowanceAndDeposit = async (params: {
    kind: "createAndJoin" | "join";
    onChainTableId: `0x${string}`;
    mode?: GameMode;
    buyIn?: bigint;
    maxPlayers?: number;
    depositAmount: bigint;
  }): Promise<{ txHash?: `0x${string}` }> => {
    setError(null);

    if (serverConfig.chainBypass) {
      setStep("syncing");
      return { txHash: undefined };
    }

    if (!address || !publicClient) {
      throw new Error("Connect your wallet before depositing USDC.");
    }
    if (!effectiveUsdcAddress || !effectiveEscrowAddress) {
      throw new Error(
        "Contract addresses missing. Set NEXT_PUBLIC_MOCK_USDC_ADDRESS and NEXT_PUBLIC_POKER_ESCROW_ADDRESS."
      );
    }

    setStep("checking");
    const currentAllowance = await publicClient.readContract({
      address: effectiveUsdcAddress,
      abi: MOCK_USDC_ABI,
      functionName: "allowance",
      args: [address, effectiveEscrowAddress],
    });

    if (currentAllowance < params.depositAmount) {
      setStep("approving");
      const approveHash = await writeContractAsync({
        address: effectiveUsdcAddress,
        abi: MOCK_USDC_ABI,
        functionName: "approve",
        args: [effectiveEscrowAddress, params.depositAmount],
      });
      const approveReceipt = await publicClient.waitForTransactionReceipt({
        hash: approveHash,
      });
      if (approveReceipt.status !== "success") {
        throw new Error("USDC approval transaction reverted.");
      }
    }

    setStep("depositing");
    let depositHash: `0x${string}`;

    if (params.kind === "createAndJoin") {
      if (
        params.mode === undefined ||
        params.buyIn === undefined ||
        params.maxPlayers === undefined
      ) {
        throw new Error("Missing table parameters for createAndJoinTable");
      }
      depositHash = await writeContractAsync({
        address: effectiveEscrowAddress,
        abi: POKER_ESCROW_ABI,
        functionName: "createAndJoinTable",
        args: [
          params.onChainTableId,
          GAME_MODE_TO_UINT8[params.mode],
          params.buyIn,
          params.maxPlayers,
          params.depositAmount,
        ],
      });
    } else {
      depositHash = await writeContractAsync({
        address: effectiveEscrowAddress,
        abi: POKER_ESCROW_ABI,
        functionName: "joinTable",
        args: [params.onChainTableId, params.depositAmount],
      });
    }

    const depositReceipt = await publicClient.waitForTransactionReceipt({
      hash: depositHash,
    });
    if (depositReceipt.status !== "success") {
      throw new Error("Escrow deposit transaction reverted.");
    }

    setStep("syncing");
    return { txHash: depositHash };
  };

  const reset = () => {
    setStep("idle");
    setError(null);
  };

  return {
    step,
    error,
    setError,
    setStep,
    reset,
    ensureAllowanceAndDeposit,
  };
}
