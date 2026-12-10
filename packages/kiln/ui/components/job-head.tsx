import { ArrowLeft, Copy, ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { JobFacts } from "@/lib/types";
import { ago } from "@/lib/time";
import { cn } from "@/lib/utils";

export const TONE: Record<string, string> = {
  running: "text-live",
  queued: "text-muted-foreground",
  "needs-you": "text-human",
  failed: "text-destructive",
  done: "text-pass",
};

function Copyable({ value, label }: { value: string; label: string }) {
  return (
    <button
      type="button"
      title={label}
      onClick={() => void navigator.clipboard?.writeText(value)}
      className="inline-flex max-w-full items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-xs hover:bg-accent"
    >
      <span className="truncate">{value}</span>
      <Copy className="size-3 shrink-0" aria-hidden="true" />
    </button>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <span className="w-12 shrink-0 text-xs text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

export function BackToPipeline() {
  return (
    <Button asChild variant="ghost" size="sm" className="self-start">
      <a href="/">
        <ArrowLeft aria-hidden="true" />
        Pipeline
      </a>
    </Button>
  );
}

export function StateBadges({ tone, stateWord, held }: { tone: string; stateWord: string; held: boolean }) {
  return (
    <>
      <Badge variant="outline" className={cn(TONE[tone])}>{stateWord}</Badge>
      {held && <Badge variant="outline">Held</Badge>}
    </>
  );
}

/** Where the job runs, how the run is going, and the ids worth copying. */
export function FactsCard({ jobId, facts }: { jobId: string; facts: JobFacts }) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border bg-card p-3">
      <Fact label="Where">
        <a className="text-sm underline" href={`/repos/${encodeURIComponent(facts.repo)}`}>{facts.repo}</a>
        <Badge variant="secondary">{facts.workflow}</Badge>
        {facts.pr && (
          <Button asChild size="sm">
            <a href={facts.pr.href} target="_blank" rel="noopener">
              {facts.pr.number ? `Open PR #${facts.pr.number}` : "Open PR"}
              <ExternalLink aria-hidden="true" />
            </a>
          </Button>
        )}
      </Fact>
      {(facts.since || facts.attempt || facts.cost || facts.sandboxed) && (
        <Fact label="Run">
          {facts.since && <span>started {ago(facts.since)}</span>}
          {facts.attempt && <span>attempt {facts.attempt.n} of {facts.attempt.max}</span>}
          {facts.sandboxed && <span>sandboxed</span>}
          {facts.cost && <span>{facts.cost}</span>}
          {facts.costPartial && <span className="text-xs text-muted-foreground" title="The steps' costs do not add up to this total">partial</span>}
        </Fact>
      )}
      <Fact label="Ids">
        <Copyable value={jobId} label="Copy job id" />
        {facts.branch && <Copyable value={facts.branch} label="Copy branch" />}
      </Fact>
    </div>
  );
}
