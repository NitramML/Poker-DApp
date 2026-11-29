import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Providers } from "@/components/Providers";
import "./globals.css";

export const metadata: Metadata = {
  title: "ChainHold'em | Decentralized 7-Max Texas Hold'em",
  description:
    "Hybrid L2 USDC escrow and provably fair real-time Texas Hold'em poker.",
};

export const viewport: Viewport = {
  colorScheme: "dark",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-[#060911] text-slate-100 antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
