import {
  getAddress,
  hashTypedData,
  verifyTypedData,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import type { PayoutVoucher } from "../types/poker.js";

export const POKER_ESCROW_EIP712_NAME = "PokerEscrow";
export const POKER_ESCROW_EIP712_VERSION = "1";

export const PAYOUT_EIP712_TYPES = {
  Payout: [
    { name: "tableId", type: "bytes32" },
    { name: "player", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "nonce", type: "uint256" },
  ],
} as const;

export interface VoucherSignerConfig {
  privateKey: Hex;
  chainId: number;
  verifyingContract: Address;
}

/**
 * Signs EIP-712 Payout vouchers compatible with PokerEscrow.sol:
 *   EIP712("PokerEscrow", "1")
 *   Payout(bytes32 tableId,address player,uint256 amount,uint256 nonce)
 */
export class VoucherSigner {
  private readonly account: PrivateKeyAccount;
  public readonly signerAddress: Address;
  public readonly domain: {
    name: string;
    version: string;
    chainId: number;
    verifyingContract: Address;
  };

  constructor(config: VoucherSignerConfig) {
    this.account = privateKeyToAccount(config.privateKey);
    this.signerAddress = this.account.address;
    this.domain = {
      name: POKER_ESCROW_EIP712_NAME,
      version: POKER_ESCROW_EIP712_VERSION,
      chainId: config.chainId,
      verifyingContract: getAddress(config.verifyingContract),
    };
  }

  public getPayoutDigest(params: {
    tableId: Hex;
    player: Address;
    amount: bigint;
    nonce: bigint;
  }): Hex {
    return hashTypedData({
      domain: this.domain,
      types: PAYOUT_EIP712_TYPES,
      primaryType: "Payout",
      message: {
        tableId: params.tableId,
        player: getAddress(params.player),
        amount: params.amount,
        nonce: params.nonce,
      },
    });
  }

  public async signPayoutVoucher(params: {
    tableId: Hex;
    player: Address;
    amount: bigint;
    nonce: bigint;
    reason: PayoutVoucher["reason"];
  }): Promise<PayoutVoucher> {
    if (params.amount <= 0n) {
      throw new Error("Payout voucher amount must be positive");
    }
    const player = getAddress(params.player);
    const signature = await this.account.signTypedData({
      domain: this.domain,
      types: PAYOUT_EIP712_TYPES,
      primaryType: "Payout",
      message: {
        tableId: params.tableId,
        player,
        amount: params.amount,
        nonce: params.nonce,
      },
    });

    return {
      tableId: params.tableId,
      player,
      amount: params.amount,
      nonce: params.nonce,
      signature,
      reason: params.reason,
      createdAt: Date.now(),
    };
  }

  public async verifyVoucher(voucher: PayoutVoucher): Promise<boolean> {
    return verifyTypedData({
      address: this.signerAddress,
      domain: this.domain,
      types: PAYOUT_EIP712_TYPES,
      primaryType: "Payout",
      message: {
        tableId: voucher.tableId,
        player: voucher.player,
        amount: voucher.amount,
        nonce: voucher.nonce,
      },
      signature: voucher.signature,
    });
  }
}
