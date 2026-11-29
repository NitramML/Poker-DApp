import { afterEach, describe, expect, it } from "vitest";
import { io as createClient, type Socket } from "socket.io-client";
import { verifyTypedData, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { DevBypassChainService } from "../src/chain/chainService.js";
import { PAYOUT_EIP712_TYPES, VoucherSigner } from "../src/chain/voucherSigner.js";
import { verifyShuffle } from "../src/engine/cards.js";
import { PokerServerApp } from "../src/server/pokerServer.js";
import type { HandCommitReveal } from "../src/types/poker.js";

const SERVER_PK =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as Hex;
const ALICE_PK =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex;
const BOB_PK =
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as Hex;
const ESCROW_ADDR = "0x34A1D3fff3958843C43aD80F30b94c510645C316" as Address;

function emitAck<T = Record<string, unknown>>(
  socket: Socket,
  event: string,
  payload?: unknown
): Promise<T> {
  return new Promise((resolve) => {
    socket.emit(event, payload, (res: T) => resolve(res));
  });
}

async function waitForConnect(socket: Socket): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("connect_error", (err) => reject(err));
  });
}

async function connectAndAuth(
  url: string,
  privateKey: Hex
): Promise<{ socket: Socket; address: Address }> {
  const account = privateKeyToAccount(privateKey);
  const socket = createClient(url, { transports: ["websocket", "polling"] });
  await waitForConnect(socket);

  const challengeRes = await emitAck<{
    ok: boolean;
    challenge: { nonce: string; message: string };
  }>(socket, "auth:challenge", { address: account.address });
  expect(challengeRes.ok).toBe(true);

  const signature = await account.signMessage({
    message: challengeRes.challenge.message,
  });

  const verifyRes = await emitAck<{ ok: boolean; address: Address }>(
    socket,
    "auth:verify",
    {
      address: account.address,
      signature,
      nonce: challengeRes.challenge.nonce,
    }
  );
  expect(verifyRes.ok).toBe(true);
  expect(verifyRes.address).toBe(account.address);

  return { socket, address: account.address };
}

describe("PokerServerApp Socket.io Integration", () => {
  let app: PokerServerApp | null = null;
  const sockets: Socket[] = [];

  afterEach(async () => {
    for (const s of sockets) {
      s.disconnect();
    }
    sockets.length = 0;
    if (app) {
      await app.stop();
      app = null;
    }
  });

  it("enforces wallet auth, isolates private hole cards, verifies commit-reveal, and issues EIP-712 cashout vouchers", async () => {
    const voucherSigner = new VoucherSigner({
      privateKey: SERVER_PK,
      chainId: 31337,
      verifyingContract: ESCROW_ADDR,
    });
    app = new PokerServerApp({
      clientOrigin: "*",
      chainService: new DevBypassChainService(),
      voucherSigner,
      defaultTurnTimeoutMs: 10_000,
      betweenHandsDelayMs: 0,
    });

    const port = await app.start(0);
    const url = `http://127.0.0.1:${port}`;

    // 1. Unauthenticated socket is rejected from creating/joining tables
    const unauthed = createClient(url, { transports: ["websocket", "polling"] });
    sockets.push(unauthed);
    await waitForConnect(unauthed);
    const unauthRes = await emitAck<{ ok: boolean; error: string }>(
      unauthed,
      "table:create",
      { mode: "cash", buyIn: "100000000", maxPlayers: 7 }
    );
    expect(unauthRes.ok).toBe(false);
    expect(unauthRes.error).toContain("AUTH_REQUIRED");

    // 2. Authenticate Alice and Bob via personal_sign
    const alice = await connectAndAuth(url, ALICE_PK);
    const bob = await connectAndAuth(url, BOB_PK);
    sockets.push(alice.socket, bob.socket);

    const aliceHoleCards: unknown[] = [];
    const bobHoleCards: unknown[] = [];
    let commitEvent: HandCommitReveal | null = null;
    let revealEvent: HandCommitReveal | null = null;

    alice.socket.on("hand:holeCards", (d) => aliceHoleCards.push(d));
    bob.socket.on("hand:holeCards", (d) => bobHoleCards.push(d));
    alice.socket.on("hand:commitment", (d: HandCommitReveal) => {
      commitEvent = d;
    });
    alice.socket.on("hand:reveal", (d: HandCommitReveal) => {
      revealEvent = d;
    });

    // 3. Create & join Cash table
    const createRes = await emitAck<{ ok: boolean; table: { id: string } }>(
      alice.socket,
      "table:create",
      {
        name: "Base Cash 1/2",
        mode: "cash",
        buyIn: "100000000",
        maxPlayers: 7,
        smallBlind: "1000000",
        bigBlind: "2000000",
      }
    );
    expect(createRes.ok).toBe(true);
    const tableId = createRes.table.id;

    const joinA = await emitAck<{ ok: boolean }>(alice.socket, "table:join", {
      tableId,
      amount: "100000000",
    });
    const joinB = await emitAck<{ ok: boolean }>(bob.socket, "table:join", {
      tableId,
      amount: "100000000",
    });
    expect(joinA.ok).toBe(true);
    expect(joinB.ok).toBe(true);

    // 4. Start hand -> each player receives ONLY their own 2 hole cards
    const startRes = await emitAck<{
      ok: boolean;
      table: { activeSeat: number; seats: Array<{ address: Address } | null> };
    }>(alice.socket, "table:start", { tableId });
    expect(startRes.ok).toBe(true);

    await new Promise((r) => setTimeout(r, 50));
    expect(aliceHoleCards).toHaveLength(1);
    expect(bobHoleCards).toHaveLength(1);
    expect(commitEvent).not.toBeNull();
    expect(commitEvent!.serverSeed).toBeUndefined();

    // 5. Active player (Alice, SB in heads-up) folds -> Bob wins 1M SB
    const foldRes = await emitAck<{ ok: boolean }>(alice.socket, "player:action", {
      tableId,
      action: "fold",
    });
    expect(foldRes.ok).toBe(true);

    await new Promise((r) => setTimeout(r, 50));
    expect(revealEvent).not.toBeNull();
    expect(
      verifyShuffle(
        revealEvent!.serverSeed!,
        commitEvent!.seedCommitment,
        revealEvent!.deckOrder!
      )
    ).toBe(true);

    // 6. Bob cashes out 101 USDC and receives a valid EIP-712 payout voucher
    const cashoutRes = await emitAck<{
      ok: boolean;
      immediate: boolean;
      amount: string;
      voucher: {
        tableId: Hex;
        player: Address;
        amount: string;
        nonce: string;
        signature: Hex;
      };
    }>(bob.socket, "table:cashout", { tableId });

    expect(cashoutRes.ok).toBe(true);
    expect(cashoutRes.immediate).toBe(true);
    expect(cashoutRes.amount).toBe("101000000");
    expect(cashoutRes.voucher).toBeTruthy();

    const sigValid = await verifyTypedData({
      address: voucherSigner.signerAddress,
      domain: voucherSigner.domain,
      types: PAYOUT_EIP712_TYPES,
      primaryType: "Payout",
      message: {
        tableId: cashoutRes.voucher.tableId,
        player: cashoutRes.voucher.player,
        amount: BigInt(cashoutRes.voucher.amount),
        nonce: BigInt(cashoutRes.voucher.nonce),
      },
      signature: cashoutRes.voucher.signature,
    });
    expect(sigValid).toBe(true);
  });
});
