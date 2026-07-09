import { COIN_COLORS } from "@/lib/mock/markets";

type CoinBadgeProps = {
  sym: string;
  size?: number;
};

/** Colored circular badge showing the first letter of a coin symbol. */
export function CoinBadge({ sym, size = 24 }: CoinBadgeProps) {
  const color = COIN_COLORS[sym] ?? "#888";
  const fontSize = Math.round(size * 0.42);

  return (
    <div
      style={{
        width: size,
        height: size,
        background: color,
        borderRadius: "50%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      <span
        className="font-mono font-bold text-white"
        style={{ fontSize, lineHeight: 1 }}
      >
        {sym[0]}
      </span>
    </div>
  );
}
