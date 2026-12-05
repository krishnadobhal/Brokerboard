import type { ReactNode } from "react";

export const EmptyState = ({ children, className = "" }: { children: ReactNode; className?: string }) => <p className={`text-muted px-[6px] py-[4px] ${className}`.trim()}>{children}</p>;
