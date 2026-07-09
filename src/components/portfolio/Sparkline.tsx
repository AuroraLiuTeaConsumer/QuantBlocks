type SparklineProps = {
  data: number[];
  positive: boolean;
  width?: number;
  height?: number;
};

/** Inline SVG sparkline — polyline only, no fill. Green if positive, red if not. */
export function Sparkline({ data, positive, width = 60, height = 24 }: SparklineProps) {
  if (data.length < 2) return <svg width={width} height={height} />;

  const min = Math.min(...data);
  const max = Math.max(...data);
  const range = max - min || 1;
  const pad = 2;

  const points = data
    .map((v, i) => {
      const x = (i / (data.length - 1)) * width;
      const y = height - pad - ((v - min) / range) * (height - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  const color = positive ? "var(--green)" : "var(--red)";

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      fill="none"
      aria-hidden="true"
    >
      <polyline points={points} stroke={color} strokeWidth="1.5" fill="none" />
    </svg>
  );
}
