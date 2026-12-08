import { cn } from "@/lib/utils";

/** A key cap, like the mock's `.k`: tells the reader which key does this. Takes the colour of its surroundings. */
export function KeyHint({ children, className }: { children: string; className?: string }) {
  return (
    <kbd className={cn("rounded border border-current px-1.5 py-px font-mono text-[11px] font-medium leading-4 opacity-60", className)}>
      {children}
    </kbd>
  );
}
