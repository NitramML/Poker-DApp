import { describe, expect, it } from "vitest";
import {
  encodeAbiParameters,
  keccak256,
  recoverAddress,
  toBytes,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { SocketAuthService } from "../src/auth/socketAuth.js";
import { ViemChainService } from "../src/chain/chainService.js";
import { VoucherSigner } from "../src/chain/voucherSigner.js";

const SERVER_PK =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as Hex;
const PLAYER_PK =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex;
const ATTACKER_PK =
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as Hex;

const ESCROW_ADDRESS = "0x34A1D3fff3958843C43aD80F30b94c510645C316" as Address;

describe("EIP-712 Voucher Compatibility, Wallet Auth, and On-Chain Deposit Sync", () => {
  it("computes the exact EIP-712 digest expected by PokerEscrow.sol and verifies signatures", async () => {
    const chainId = 84532;
    const signer = new VoucherSigner({
      privateKey: SERVER_PK,
      chainId,
      verifyingContract: ESCROW_ADDRESS,
    });

    const tableId = keccak256(toBytes("table-cash-1"));
    const player = privateKeyToAccount(PLAYER_PK).address;
    const amount = 140_000_000n;
    const nonce = 1n;

    // Mirror PokerEscrow.sol's exact Solidity EIP712Domain and PAYOUT_TYPEHASH hashing
    const domainTypeHash = keccak256(
      toBytes(
        "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
      )
    );
    const payoutTypeHash = keccak256(
      toBytes("Payout(bytes32 tableId,address player,uint256 amount,uint256 nonce)")
    );

    const expectedDomainSeparator = keccak256(
      encodeAbiParameters(
        [
          { type: "bytes32" },
          { type: "bytes32" },
          { type: "bytes32" },
          { type: "uint256" },
          { type: "address" },
        ],
        [
          domainTypeHash,
          keccak256(toBytes("PokerEscrow")),
          keccak256(toBytes("1")),
          BigInt(chainId),
          ESCROW_ADDRESS,
        ]
      )
    );

    const expectedStructHash = keccak256(
      encodeAbiParameters(
        [
          { type: "bytes32" },
          { type: "bytes32" },
          { type: "address" },
          { type: "uint256" },
          { type: "uint256" },
        ],
        [payoutTypeHash, tableId, player, amount, nonce]
      )
    );

    const expectedDigest = keccak256(
      `0x1901${expectedDomainSeparator.slice(2)}${expectedStructHash.slice(2)}`
    );

    expect(
      signer.getPayoutDigest({ tableId, player, amount, nonce })
    ).toBe(expectedDigest);

    const voucher = await signer.signPayoutVoucher({
      tableId,
      player,
      amount,
      nonce,
      reason: "cashout",
    });

    expect(await signer.verifyVoucher(voucher)).toBe(true);
    const recovered = await recoverAddress({
      hash: expectedDigest,
      signature: voucher.signature,
    });
    expect(recovered).toBe(signer.signerAddress);
  });

  it("authenticates Socket.io wallets via EIP-191 personal_sign and prevents nonce replay", async () => {
    const auth = new SocketAuthService();
    const playerAccount = privateKeyToAccount(PLAYER_PK);
    const attackerAccount = privateKeyToAccount(ATTACKER_PK);

    const challenge = auth.createChallenge(playerAccount.address);
    const validSig = await playerAccount.signMessage({ message: challenge.message });

    const verified = await auth.verifyChallenge({
      address: playerAccount.address,
      signature: validSig,
      nonce: challenge.nonce,
    });
    expect(verified).toBe(playerAccount.address);

    // Replaying the same signature/nonce fails immediately
    await expect(
      auth.verifyChallenge({
        address: playerAccount.address,
        signature: validSig,
        nonce: challenge.nonce,
      })
    ).rejects.toThrow(/not found or already used/);

    // Signing with wrong wallet fails
    const c2 = auth.createChallenge(playerAccount.address);
    const attackerSig = await attackerAccount.signMessage({ message: c2.message });
    await expect(
      auth.verifyChallenge({
        address: playerAccount.address,
        signature: attackerSig,
        nonce: c2.nonce,
      })
    ).rejects.toThrow(/Invalid wallet signature/);
  });

  it("syncs incremental on-chain deposits from PokerEscrow via ViemChainService", async () => {
    const player = privateKeyToAccount(PLAYER_PK).address;
    const tableId = keccak256(toBytes("onchain-table-1"));
    let mockOnChainDeposit = 0n;

    const mockClient = {
      watchContractEvent: () => () => {},
      waitForTransactionReceipt: async () => ({ status: "success" }),
      readContract: async ({ functionName }: { functionName: string }) => {
        if (functionName === "getTable") {
          return {
            exists: true,
            settled: false,
            emergencyMode: false,
            mode: 0,
            maxPlayers: 7,
            currentPlayers: 1,
            creator: player,
            buyIn: 100_000_000n,
            escrowBalance: mockOnChainDeposit,
            activeDeposits: mockOnChainDeposit,
            emergencyEscrowSnapshot: 0n,
            emergencyDepositsSnapshot: 0n,
            createdAt: 1n,
            lastActivityAt: 1n,
          };
        }
        if (functionName === "playerDeposits") {
          return mockOnChainDeposit;
        }
        throw new Error(`Unexpected readContract: ${functionName}`);
      },
    } as never;

    const chain = new ViemChainService({
      rpcUrl: "http://127.0.0.1:8545",
      chainId: 31337,
      escrowAddress: ESCROW_ADDRESS,
      publicClient: mockClient,
    });

    // Rejects before on-chain deposit occurs
    await expect(
      chain.verifyAndConsumeDeposit(tableId, player, 100_000_000n)
    ).rejects.toThrow(/No new on-chain USDC deposit/);

    // First deposit of 100 USDC
    mockOnChainDeposit = 100_000_000n;
    const firstCredit = await chain.verifyAndConsumeDeposit(tableId, player, 100_000_000n);
    expect(firstCredit).toBe(100_000_000n);

    // Attempting to claim again without a new deposit fails
    await expect(chain.verifyAndConsumeDeposit(tableId, player)).rejects.toThrow(
      /No new on-chain USDC deposit/
    );

    // Top-up of 50 USDC (total on-chain deposit = 150 USDC) credits ONLY the 50 USDC delta
    mockOnChainDeposit = 150_000_000n;
    const topUpCredit = await chain.verifyAndConsumeDeposit(tableId, player);
    expect(topUpCredit).toBe(50_000_000n);

    // After cashout resets credited deposits, re-joining with 100 USDC credits 100 USDC
    chain.resetCreditedDeposit(tableId, player);
    mockOnChainDeposit = 100_000_000n;
    const rejoinCredit = await chain.verifyAndConsumeDeposit(tableId, player);
    expect(rejoinCredit).toBe(100_000_000n);
  });
});
