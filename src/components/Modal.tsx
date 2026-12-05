import { useEffect, useRef, type ReactNode } from "react";

/** Native modal <dialog>: inert page, focus trap, Esc and backdrop click close. `className` sets size and flex direction. */
export function Modal({ label, onClose, className = "", children }: { label: string; onClose: () => void; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (d.showModal) d.showModal(); // native: inert page, focus trap, Esc, focus return
    else d.setAttribute("open", ""); // jsdom
  }, []);
  return (
    <dialog
      ref={ref}
      className={`s-modal m-auto inset-0 p-0 text-text overscroll-contain max-w-none max-h-none rounded-[14px] overflow-hidden bg-bg [border:var(--card-border)] [box-shadow:var(--shadow)] backdrop:[background:color-mix(in_srgb,#000_45%,transparent)] backdrop:overflow-hidden backdrop:overscroll-contain ${className}`}
      aria-label={label}
      onCancel={(e) => (e.preventDefault(), onClose())}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      {children}
    </dialog>
  );
}
