import type { ReactNode } from "react";

const th = "first:rounded-tl-card last:rounded-tr-card h-[36px] sticky top-[96px] z-10 bg-chip text-left font-medium text-muted text-sm uppercase tracking-wide px-[12px] py-[8px]";
const td = "px-[12px] py-[8px] font-mono tabular-nums";

export const Th = ({ className = "", children }: { className?: string; children?: ReactNode }) => <th className={`${th} ${className}`}>{children}</th>;
export const Td = ({ className = "", children }: { className?: string; children?: ReactNode }) => <td className={`${td} ${className}`}>{children}</td>;

/** Full-width sticky row that titles a block of rows. */
export const GroupRow = ({ cols, children }: { cols: number; children: ReactNode }) => (
  <tr><td className={`${td} sticky top-[132px] z-[5] bg-[color-mix(in_srgb,var(--chip)_30%,var(--bg))] font-semibold`} colSpan={cols}>{children}</td></tr>
);

/** Themed table with a sticky header. `head` holds the <Th> cells; rows go in children. */
/** `flat` drops the sticky header, for tables inside a card that scrolls with the page. */
export function Table({ head, children, flat }: { head: ReactNode; children: ReactNode; flat?: boolean }) {
  return (
    <div className={`rounded-card cursor-default ${flat ? "[&_th]:!static" : ""}`}>
      <table className="w-full text-base border-separate border-spacing-0">
        <thead><tr>{head}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
