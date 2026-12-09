/** Tiny lag-over-time line. Takes its colour from the text colour. */
export function Spark({ samples, w = 80, h = 18, className = "" }: { samples: number[]; w?: number; h?: number; className?: string }) {
  const max = Math.max(...samples, 1);
  const pts = samples
    .map((v, i) => `${samples.length > 1 ? (i * w) / (samples.length - 1) : 0},${(h - 1 - (v / max) * (h - 2)).toFixed(1)}`)
    .join(" ");
  return (
    <svg className={`spark overflow-visible ${className}`.trim()} width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}
