import { cn } from "@/lib/utils";

/**
 * Server-rendered markdown (the ask, a deliverable, a failed step's detail). The server escapes it; see src/markdown.ts.
 * `prose` is for a whole document read on its own page: a larger size and a line length that is easy to read.
 */
export function Rendered({ html, prose }: { html: string; prose?: boolean }) {
  if (!html) return null;
  return <div className={cn("rendered break-words", prose ? "rendered-doc mx-auto max-w-[78ch] text-[15px] leading-[1.65]" : "text-sm")} dangerouslySetInnerHTML={{ __html: html }} />;
}
