import type { ReactNode } from "react";

export const ErrorText = ({ children, className = "" }: { children: ReactNode; className?: string }) => (
  <p role="alert" className={`error text-bad text-base [overflow-wrap:anywhere] ${className}`.trim()}>{children}</p>
);
