"use client";

import type { Card } from "@/types/poker";

interface PlayingCardProps {
  card?: Card;
  faceDown?: boolean;
  size?: "sm" | "md" | "lg";
  highlight?: boolean;
}

const SUIT_META = {
  s: { symbol: "♠", color: "text-slate-900", label: "Spades" },
  h: { symbol: "♥", color: "text-rose-600", label: "Hearts" },
  d: { symbol: "♦", color: "text-sky-600", label: "Diamonds" },
  c: { symbol: "♣", color: "text-emerald-700", label: "Clubs" },
} as const;

const RANK_LABELS: Record<number, string> = {
  2: "2",
  3: "3",
  4: "4",
  5: "5",
  6: "6",
  7: "7",
  8: "8",
  9: "9",
  10: "10",
  11: "J",
  12: "Q",
  13: "K",
  14: "A",
};

const SIZE_CLASSES = {
  sm: "h-12 w-9 text-xs rounded-md",
  md: "h-16 w-12 text-sm rounded-lg",
  lg: "h-22 w-16 text-base rounded-xl",
};

export function PlayingCard({
  card,
  faceDown = false,
  size = "md",
  highlight = false,
}: PlayingCardProps) {
  const dims = SIZE_CLASSES[size];

  if (faceDown || !card) {
    return (
      <div
        aria-label="Face-down playing card"
        className={`${dims} relative flex items-center justify-center overflow-hidden border border-emerald-400/30 bg-gradient-to-br from-slate-800 via-slate-900 to-emerald-950 shadow-md`}
      >
        <div
          aria-hidden="true"
          className="h-[80%] w-[78%] rounded border border-emerald-400/25 bg-[radial-gradient(#10b981_1px,transparent_1px)] [background-size:6px_6px] opacity-80"
        />
      </div>
    );
  }

  const suit = SUIT_META[card.suit];
  const rank = RANK_LABELS[card.rank] ?? String(card.rank);

  return (
    <div
      aria-label={`${rank} of ${suit.label}`}
      className={`${dims} relative flex flex-col justify-between bg-slate-50 p-1 font-bold shadow-lg select-none ${
        highlight
          ? "ring-2 ring-amber-400 shadow-amber-400/25"
          : "border border-slate-300"
      }`}
    >
      <div className={`leading-none ${suit.color}`}>
        <div>{rank}</div>
        <div aria-hidden="true" className="text-[0.85em]">
          {suit.symbol}
        </div>
      </div>
      <div
        aria-hidden="true"
        className={`self-center leading-none ${
          size === "lg" ? "text-2xl" : size === "md" ? "text-lg" : "text-sm"
        } ${suit.color}`}
      >
        {suit.symbol}
      </div>
      <div
        aria-hidden="true"
        className={`rotate-180 self-end leading-none ${suit.color}`}
      >
        <div>{rank}</div>
      </div>
    </div>
  );
}
