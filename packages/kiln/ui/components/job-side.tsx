import { ArrowUpRight, FileText } from "lucide-react";
import { NoteCard } from "@/components/note-card";
import { Rendered } from "@/components/rendered";
import { costCaption, costSegments, costTotal, type CostPart } from "@/lib/cost-bar";
import type { ArtifactRow, JobBody } from "@/lib/types";
import { cn } from "@/lib/utils";

const TONE: Record<string, string> = { pass: "text-pass", bad: "text-destructive", warn: "text-human", neutral: "text-muted-foreground" };

function Chip({ tone, children }: { tone: string; children: React.ReactNode }) {
  return <span className={cn("rounded-full border px-2 py-0.5 text-xs", TONE[tone] ?? TONE.neutral)}>{children}</span>;
}

function Card({ title, children }: { title: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2 rounded-lg border bg-card p-4 text-sm">
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Facts({ rows }: { rows: { label: string; value: string; href?: string }[] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
      {rows.map((row, index) => (
        <div key={`${row.label}-${index}`} className="contents">
          <dt className="text-muted-foreground">{row.label}</dt>
          <dd className="min-w-0 break-words">{row.href ? <a className="underline" href={row.href}>{row.value}</a> : row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** What the job has cost so far: the total, one segment per step, and the figures in words. */
function CostCard({ parts }: { parts: CostPart[] }) {
  const segments = costSegments(parts);
  if (segments.length === 0) return null;
  return (
    <section aria-label="Cost" className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <header className="flex items-baseline justify-between">
        <h2 className="text-sm font-semibold">Cost</h2>
        <span className="text-sm font-medium tabular-nums">{costTotal(parts)}</span>
      </header>
      <div role="img" aria-label={costCaption(parts)} className="flex h-2 gap-0.5 overflow-hidden rounded-full">
        {segments.map((segment, index) => (
          <span
            key={segment.label}
            title={segment.label}
            style={{ flexGrow: segment.share, flexBasis: 0 }}
            className={cn("min-w-1", segment.live ? "bg-live" : index % 2 === 0 ? "bg-muted-foreground/40" : "bg-muted-foreground/70")}
          />
        ))}
      </div>
      <p className="text-xs leading-5 text-muted-foreground">{costCaption(parts)}</p>
    </section>
  );
}

/** An artifact with a page of its own: one row, a document icon, and a link to the full view. */
function ArtifactLink({ entry, href }: { entry: ArtifactRow; href: string }) {
  return (
    <a href={href} className="flex items-center gap-3 rounded border px-2 py-2 hover:border-foreground/40 hover:bg-muted">
      <FileText className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="font-medium">{entry.chip}</span>
        <span className="text-xs text-muted-foreground">{[entry.label, entry.detail].filter(Boolean).join(" · ")}</span>
      </span>
      <ArrowUpRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="sr-only">Open the full document</span>
    </a>
  );
}

function Artifact({ entry }: { entry: ArtifactRow }) {
  if (entry.href) return <ArtifactLink entry={entry} href={entry.href} />;
  return (
    <details open={entry.open || undefined} className="rounded border">
      <summary className="flex cursor-pointer flex-col gap-0.5 px-2 py-1.5">
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{entry.label}</span>
          <Chip tone={entry.tone}>
            {entry.chip}
            {entry.detail && <span className="ml-1 text-muted-foreground">{entry.detail}</span>}
          </Chip>
        </span>
        <span className="line-clamp-2 text-xs text-muted-foreground">{entry.preview}</span>
      </summary>
      <div className="border-t p-2">
        {entry.html !== undefined ? <Rendered html={entry.html} /> : <pre className="overflow-x-auto whitespace-pre-wrap font-mono text-xs">{entry.text}</pre>}
      </div>
    </details>
  );
}

function Artifacts({ side }: { side: JobBody["side"] }) {
  const { start, files, rounds } = side;
  if (start.length === 0 && !files && rounds.length === 0) return null;
  return (
    <section aria-label="Artifacts" className="flex flex-col gap-2 rounded-lg border bg-card p-4">
      <header>
        <h2 className="text-sm font-semibold">Artifacts</h2>
        <p className="text-xs text-muted-foreground">Each step's output, grouped by round. Open one to read it here.</p>
      </header>
      {start.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {rounds.length > 0 && <h3 className="text-xs font-semibold uppercase text-muted-foreground">Start</h3>}
          {start.map((entry, index) => <Artifact key={`${entry.label}-${index}`} entry={entry} />)}
        </div>
      )}
      {files && (
        <div className="flex flex-col gap-1.5">
          <h3 className="text-xs font-semibold uppercase text-muted-foreground">Changes</h3>
          <details className="rounded border">
            <summary className="flex cursor-pointer flex-col gap-0.5 px-2 py-1.5">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-medium">Files changed</span>
                <Chip tone="neutral">
                  <span className="text-pass">+{files.added}</span> <span className="text-destructive">-{files.removed}</span>
                  <span className="ml-1 text-muted-foreground">in {files.files.length} {files.files.length === 1 ? "file" : "files"}</span>
                </Chip>
              </span>
              <span className="line-clamp-2 text-xs text-muted-foreground">{files.files.slice(0, 3).map((file) => file.path).join(", ")}</span>
            </summary>
            <div className="flex flex-col gap-1 border-t p-2">
              <ul className="flex flex-col gap-0.5">
                {files.files.map((file) => (
                  <li key={file.path} className="flex justify-between gap-2 font-mono text-xs">
                    <span className="min-w-0 break-all">{file.path}</span>
                    <span className="shrink-0">+{file.added} -{file.removed}</span>
                  </li>
                ))}
              </ul>
              <a className="underline" href="#changes">Open the diff</a>
              <p className="text-xs text-muted-foreground">The net result after every round, compared with the base.</p>
            </div>
          </details>
        </div>
      )}
      {rounds.map((round) => (
        <details key={round.round} open={round.latest || undefined} className="flex flex-col gap-1.5">
          <summary className="flex cursor-pointer flex-wrap items-center gap-2 py-1 text-xs font-semibold uppercase text-muted-foreground">
            <span>Round {round.round}{round.latest && <span className="ml-1 normal-case text-foreground">latest</span>}</span>
            {round.rollup && <Chip tone={round.rollup.tone}>{round.rollup.text}</Chip>}
          </summary>
          <div className="flex flex-col gap-1.5">
            {round.entries.map((entry, index) => <Artifact key={`${entry.label}-${index}`} entry={entry} />)}
          </div>
        </details>
      ))}
    </section>
  );
}

function PullRequest({ pr }: { pr: NonNullable<JobBody["side"]["pr"]> }) {
  const number = pr.number ? `#${pr.number}` : "";
  return (
    <Card title={<>Pull request {pr.href && number ? <a className="underline" href={pr.href}>{number}</a> : number}</>}>
      <Facts rows={pr.rows} />
      {pr.noChecks ? (
        <p className="text-muted-foreground">No checks yet.</p>
      ) : (
        <>
          {pr.checks.length > 0 && (
            <ul className="flex flex-col gap-1">
              {pr.checks.map((check) => (
                <li key={check.name} className="flex flex-wrap items-center gap-2">
                  {check.href ? <a className="underline" href={check.href}>{check.name}</a> : check.name}
                  <Chip tone={check.outcome === "failing" ? "bad" : "warn"}>{check.outcome === "failing" ? (check.conclusion ?? "failed") : "running"}</Chip>
                </li>
              ))}
            </ul>
          )}
          {pr.tally && <p>{pr.tally}</p>}
        </>
      )}
      <p>
        Comments: {pr.comments.human} from people{pr.comments.open.length > 0 ? ` (${pr.comments.open.length} open)` : ""}, {pr.comments.bot} from bots
      </p>
      {pr.comments.open.length > 0 && (
        <ul className="flex flex-col gap-0.5">
          {pr.comments.open.map((thread, index) => (
            <li key={index}>{thread.href ? <a className="underline" href={thread.href}>{thread.text}</a> : thread.text}</li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">Read {new Date(pr.readAt).toLocaleTimeString()}</p>
    </Card>
  );
}

/** The right-hand column: artifacts, the pull request, what happens next, text pages and the job's facts. */
export function SideRail({ side, cost, noteJobId }: { side: JobBody["side"]; cost: CostPart[]; noteJobId?: string }) {
  return (
    <aside aria-label="Job facts" className="flex flex-col gap-3">
      <CostCard parts={cost} />
      {noteJobId && <NoteCard jobId={noteJobId} />}
      <Artifacts side={side} />
      {side.pr && <PullRequest pr={side.pr} />}
      <Card title="What happens next">
        <p>{side.next}</p>
      </Card>
      {side.links.length > 0 && (
        <p className="flex flex-wrap gap-3 text-sm">
          {side.links.map((link) => <a key={link.href} className="underline" href={link.href}>{link.label}</a>)}
        </p>
      )}
      {side.facts.length > 0 && <Facts rows={side.facts} />}
    </aside>
  );
}
