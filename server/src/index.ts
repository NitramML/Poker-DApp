import "dotenv/config";
import type { Address, Hex } from "viem";
import {
  DevBypassChainService,
  ViemChainService,
  type IChainService,
} from "./chain/chainService.js";
import { VoucherSigner } from "./chain/voucherSigner.js";
import { PokerServerApp } from "./server/pokerServer.js";

const port = Number(process.env.PORT ?? 3001);
const clientOrigin = process.env.CLIENT_ORIGIN ?? "http://localhost:3000";
const chainId = Number(process.env.CHAIN_ID ?? 84532);
const rpcUrl = process.env.RPC_URL ?? "https://sepolia.base.org";
const devBypass = process.env.DEV_BYPASS_CHAIN === "true";

// Default Anvil test key #0 fallback strictly when DEV_BYPASS_CHAIN=true for local dev convenience
const defaultDevKey =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as Hex;
const defaultDevContract =
  "0x5FbDB2315678afecb367f032d93F642f64180aa3" as Address;

const signerPrivateKey = (process.env.SERVER_SIGNER_PRIVATE_KEY ||
  (devBypass ? defaultDevKey : "")) as Hex;
const escrowAddress = (process.env.POKER_ESCROW_ADDRESS ||
  (devBypass ? defaultDevContract : "")) as Address;

if (!signerPrivateKey) {
  throw new Error("SERVER_SIGNER_PRIVATE_KEY is required");
}
if (!escrowAddress) {
  throw new Error("POKER_ESCROW_ADDRESS is required");
}

const voucherSigner = new VoucherSigner({
  privateKey: signerPrivateKey,
  chainId,
  verifyingContract: escrowAddress,
});

const chainService: IChainService = devBypass
  ? new DevBypassChainService()
  : new ViemChainService({
      rpcUrl,
      chainId,
      escrowAddress,
    });

const server = new PokerServerApp({
  clientOrigin,
  chainService,
  voucherSigner,
});

server.start(port).then((boundPort) => {
  console.log(
    `Poker server running on http://localhost:${boundPort} (chainId=${chainId}, signer=${voucherSigner.signerAddress}, bypass=${devBypass})`
  );
});
