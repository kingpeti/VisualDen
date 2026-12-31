import { MARK_COLOR, MARK_PATH } from "@codeden/contracts/identity";
import { cn } from "@/lib/utils";

export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn("shrink-0", className)} aria-hidden="true">
      <rect width="32" height="32" rx="8" className="fill-foreground/[0.06]" />
      <path d={MARK_PATH} fillRule="evenodd" fill={MARK_COLOR} />
    </svg>
  );
}
