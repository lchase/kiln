/** Server-rendered markdown (the ask, a deliverable, a failed step's detail). The server escapes it; see src/markdown.ts. */
export function Rendered({ html }: { html: string }) {
  if (!html) return null;
  return <div className="rendered break-words text-sm" dangerouslySetInnerHTML={{ __html: html }} />;
}
