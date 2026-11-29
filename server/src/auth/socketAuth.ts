import { randomBytes } from "node:crypto";
import { getAddress, verifyMessage, type Address, type Hex } from "viem";
import type { AuthChallenge } from "../store/tableStore.js";

const DEFAULT_TTL_MS = 5 * 60 * 1000;

export class SocketAuthService {
  private readonly challenges = new Map<string, AuthChallenge>();
  private readonly ttlMs: number;

  constructor(ttlMs: number = DEFAULT_TTL_MS) {
    this.ttlMs = ttlMs;
  }

  public createChallenge(rawAddress: string): AuthChallenge {
    const address = getAddress(rawAddress);
    const nonce = randomBytes(16).toString("hex");
    const issuedAt = new Date().toISOString();
    const message = [
      "Sign in to Web3 Poker",
      `Address: ${address}`,
      `Nonce: ${nonce}`,
      `Issued At: ${issuedAt}`,
    ].join("\n");

    const challenge: AuthChallenge = {
      nonce,
      address,
      message,
      expiresAt: Date.now() + this.ttlMs,
    };

    this.challenges.set(nonce, challenge);
    this.pruneExpired();
    return challenge;
  }

  public async verifyChallenge(params: {
    address: string;
    signature: Hex;
    nonce: string;
  }): Promise<Address> {
    const address = getAddress(params.address);
    const challenge = this.challenges.get(params.nonce);

    if (!challenge) {
      throw new Error("Auth challenge not found or already used");
    }

    // Consume single-use nonce immediately to prevent signature replay
    this.challenges.delete(params.nonce);

    if (Date.now() > challenge.expiresAt) {
      throw new Error("Auth challenge expired");
    }

    if (challenge.address !== address) {
      throw new Error("Auth challenge address mismatch");
    }

    const valid = await verifyMessage({
      address,
      message: challenge.message,
      signature: params.signature,
    });

    if (!valid) {
      throw new Error("Invalid wallet signature");
    }

    return address;
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [nonce, challenge] of this.challenges.entries()) {
      if (now > challenge.expiresAt) {
        this.challenges.delete(nonce);
      }
    }
  }
}
