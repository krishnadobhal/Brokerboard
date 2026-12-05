export const Skeleton = ({ height }: { height: number }) => (
  <span className="sk block rounded-[8px] [background:linear-gradient(90deg,var(--track)_25%,var(--chip)_50%,var(--track)_75%)_0_0_/_200%_100%] animate-[sk_1.4s_linear_infinite]" style={{ height, borderRadius: "var(--radius)" }} />
);
