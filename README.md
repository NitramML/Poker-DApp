# Decentralized Texas Hold'em Poker (Hybrid L2 Escrow + Real-Time WebSocket Engine)

A v1 decentralized 7-max Texas Hold'em poker application built with a **Hybrid Architecture**:
- **`/contracts`** — Solidity (`^0.8.24`) smart contracts (`MockUSDC.sol`, `PokerEscrow.sol`) built with Foundry and OpenZeppelin for trustless Base Sepolia / Anvil escrow, EIP-712 server-signed payout vouchers, replay protection, and 24-hour emergency withdrawals.
- **`/server`** — Node.js / TypeScript / Express / Socket.io real-time Texas Hold'em game engine, provably fair commit-reveal shuffler, EIP-191 wallet session auth, Viem deposit watcher/verifier, and EIP-712 payout voucher signer.
- **`/client`** — Next.js (App Router) / TypeScript / Tailwind CSS / Wagmi / Viem / RainbowKit frontend supporting local Anvil (`31337`) and Base Sepolia (`84532`).

## Game Modes (7-Max)
1. **Cash Games** — 1:1 USDC-to-chip escrow with flexible buy-ins (`>= table.buyIn`), top-ups, and between-hand cashouts via signed vouchers.
2. **Bounty / Knockout (KO)** — Fixed buy-in, equal starting stacks (`10,000`), and per-elimination percentage bounty payouts batched into a single combined voucher when busted or winning.
3. **Tournaments (Sit & Go)** — Fixed buy-in, escalating blind timer (blinds double on interval), and configurable `paidPositions` (`65%/35%` or `50%/30%/20%`).

---

## Local 2-Player End-to-End Quickstart (Anvil)

Open **4 terminals** at the repository root.

### Terminal 1 — Start Local Anvil Node
```bash
anvil --chain-id 31337
```
Note Anvil's default test accounts:
- **Account #0 (Deployer & Server Signer):** `0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266` (Private Key: `0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80`)
- **Account #1 (Player 1):** `0x70997970C51812dc3A010C7d01b50e0d17dc79C8` (Private Key: `0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d`)
- **Account #2 (Player 2):** `0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC` (Private Key: `0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a`)

### Terminal 2 — Deploy `MockUSDC` & `PokerEscrow` Locally
```bash
cd contracts
forge script script/Deploy.s.sol:DeployScript \
  --rpc-url http://127.0.0.1:8545 \
  --private-key 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 \
  --broadcast
```
Copy the printed `MockUSDC deployed at: 0x...` and `PokerEscrow deployed at: 0x...` addresses.

### Terminal 3 — Configure & Start the Game Server
Create `server/.env` from `server/.env.example`:
```env
PORT=3001
CLIENT_ORIGIN=http://localhost:3000
CHAIN_ID=31337
RPC_URL=http://127.0.0.1:8545
POKER_ESCROW_ADDRESS=<PASTE_POKER_ESCROW_ADDRESS>
MOCK_USDC_ADDRESS=<PASTE_MOCK_USDC_ADDRESS>
SERVER_SIGNER_PRIVATE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
DEV_BYPASS_CHAIN=false
```
Start the backend:
```bash
npm --prefix server run dev
```

### Terminal 4 — Configure & Start the Next.js Client
Create `client/.env.local` from `client/.env.example`:
```env
NEXT_PUBLIC_SERVER_URL=http://127.0.0.1:3001
NEXT_PUBLIC_CHAIN_ID=31337
NEXT_PUBLIC_ANVIL_RPC_URL=http://127.0.0.1:8545
NEXT_PUBLIC_BASE_SEPOLIA_RPC_URL=https://sepolia.base.org
NEXT_PUBLIC_POKER_ESCROW_ADDRESS=<PASTE_POKER_ESCROW_ADDRESS>
NEXT_PUBLIC_MOCK_USDC_ADDRESS=<PASTE_MOCK_USDC_ADDRESS>
NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID=
```
Start the frontend:
```bash
npm --prefix client run dev
```

### Playing a 2-Player Local Test Match
1. Open `http://localhost:3000` in **Browser Window 1** (normal profile, Wallet Account #1) and **Browser Window 2** (incognito or second browser profile, Wallet Account #2) — both connected to Anvil (`RPC: http://127.0.0.1:8545`, `Chain ID: 31337`).
2. In each window, connect the wallet via RainbowKit and **sign the one-time EIP-191 auth challenge** (`Session Verified`).
3. Click **`+10k Faucet`** in the header of both windows to mint Mock USDC.
4. In Window 1, click **`+ Create Table`**, choose Cash / Bounty / Sit & Go (e.g., `2` max players or `7` max), and confirm the 2-step `MockUSDC.approve()` + `PokerEscrow.createAndJoinTable()` transactions.
5. In Window 2, refresh/open the Lobby, click **`Join`** on Window 1's table, confirm `approve()` + `joinTable()`, and deal!
6. After leaving a Cash table or finishing a Bounty/Sit & Go game, open **`Payouts`** in the header to claim your EIP-712 signed USDC winnings on-chain via `PokerEscrow.claimPayout()`.

---

## Testing & Verification Commands
- **Smart Contracts (Foundry):**
  ```bash
  cd contracts && forge test -vvv
  ```
- **Backend Engine & Socket Integration (Vitest):**
  ```bash
  npm --prefix server run build && npm --prefix server test
  ```
- **Frontend Typecheck & Production Build (Next.js):**
  ```bash
  npm --prefix client run typecheck && npm --prefix client run build
  ```

## Deploy to Base Sepolia
1. Copy `contracts/.env.example` to `contracts/.env` and set `BASE_SEPOLIA_RPC_URL`, `DEPLOYER_PRIVATE_KEY`, and `SERVER_SIGNER_ADDRESS`.
2. Deploy:
   ```bash
   cd contracts
   forge script script/Deploy.s.sol:DeployScript --rpc-url base_sepolia --broadcast
   ```
3. Set `CHAIN_ID=84532` and `NEXT_PUBLIC_CHAIN_ID=84532` in `server/.env` and `client/.env.local`.
