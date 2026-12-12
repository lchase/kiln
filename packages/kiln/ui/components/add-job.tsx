import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FolderBrowser } from "@/components/folder-browser";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { KeyHint } from "@/components/key-hint";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { csrfToken } from "@/lib/api";
import { payloadOf, problems, titleFromMarkdown, titleFromPrompt, type IntakeForm, type SourceKind } from "@/lib/intake";
import { cn } from "@/lib/utils";

interface Intake {
  repos: { name: string; path: string; hasTest: boolean }[];
  workflows: { name: string; needsTest: boolean }[];
  open: { jobId: string; title: string }[];
}

const SOURCES: { id: SourceKind; label: string }[] = [
  { id: "prompt", label: "Prompt" },
  { id: "spec", label: "Spec file" },
  { id: "tickets", label: "Tickets" },
  { id: "jira", label: "Jira" },
];
const CHIP_MAX = 5; // past this, a select reads better than a row of buttons
const FS_KEY = "kiln-fs-dir";

function Field({ label, error, children }: { label: string; error?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      {label && <span className="text-xs font-medium text-muted-foreground">{label}</span>}
      {children}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

/** A labelled setup row: the label sits left in small caps, the choices run beside it. */
function Row({ label, error, children }: { label: string; error?: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <span className="w-[4.5rem] shrink-0 pt-[7px] text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{label}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {children}
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      </div>
    </div>
  );
}

/** Pills for a few choices (the same pills the Pipeline filters use), a select for many. */
function Choice({ label, value, options, onChange }: { label: string; value: string; options: string[]; onChange: (next: string) => void }) {
  if (options.length > CHIP_MAX || options.length === 0) {
    return (
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-8 w-fit rounded-md border border-input bg-transparent px-3 text-[13px] dark:bg-input/30"
      >
        {options.length === 0 && <option value="">none</option>}
        {options.map((name) => <option key={name} value={name}>{name}</option>)}
      </select>
    );
  }
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((name) => (
        <Button
          key={name}
          type="button"
          variant="outline"
          aria-pressed={name === value}
          onClick={() => onChange(name)}
          className={cn(
            "h-8 rounded-md px-3 text-[13px] text-muted-foreground",
            name === value && "border-foreground bg-foreground text-background hover:bg-foreground/90 hover:text-background dark:bg-foreground dark:hover:bg-foreground/90",
          )}
        >
          {name}
        </Button>
      ))}
    </div>
  );
}

const blank = (repo = "", workflow = ""): IntakeForm => ({
  repo,
  workflow,
  kind: "prompt",
  prompt: "",
  specPath: "",
  ticketsDir: "",
  jiraKey: "",
  issue: "",
  title: "",
  titleDirty: false,
  after: [],
});

/** The Add job drawer: pick a repo and workflow, say where the work comes from, and POST /api/jobs. */
export function AddJob({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [intake, setIntake] = useState<Intake>();
  const [form, setForm] = useState<IntakeForm>(blank());
  const [tried, setTried] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState("");
  const [more, setMore] = useState(false);
  const promptRef = useRef<HTMLTextAreaElement>(null);

  // Reload the lists each time the drawer opens, so a repo added in Settings shows without a refresh.
  useEffect(() => {
    if (!open) return;
    let live = true;
    void fetch("/api/intake", { cache: "no-store", headers: { Accept: "application/json" } })
      .then((res) => (res.ok ? (res.json() as Promise<Intake>) : Promise.reject(new Error(String(res.status)))))
      .then((data) => {
        if (!live) return;
        setIntake(data);
        setForm((was) => ({
          ...was,
          repo: data.repos.some((r) => r.name === was.repo) ? was.repo : (data.repos[0]?.name ?? ""),
          workflow: data.workflows.some((w) => w.name === was.workflow)
            ? was.workflow
            : (data.workflows.find((w) => w.name === "feature") ?? data.workflows[0])?.name ?? "",
          after: was.after.filter((id) => data.open.some((job) => job.jobId === id)),
        }));
      })
      .catch(() => live && setError("Could not load the repos and workflows."));
    return () => {
      live = false;
    };
  }, [open]);

  const set = (patch: Partial<IntakeForm>) => setForm((was) => ({ ...was, ...patch }));
  const bad = problems(form);
  const blocked = Boolean(bad.repo || bad.workflow || bad.source);
  const repo = intake?.repos.find((r) => r.name === form.repo);
  const workflow = intake?.workflows.find((w) => w.name === form.workflow);
  const missingTest = Boolean(repo && workflow?.needsTest && !repo.hasTest);
  const browserStart = useMemo(() => {
    try {
      return localStorage.getItem(FS_KEY) || repo?.path || "";
    } catch {
      return repo?.path ?? "";
    }
  }, [repo?.path, form.kind]); // eslint-disable-line react-hooks/exhaustive-deps

  const setPrompt = (prompt: string) => set({ prompt, ...(form.titleDirty ? {} : { title: titleFromPrompt(prompt) }) });
  const chooseKind = (kind: SourceKind) => {
    setError("");
    setPreview("");
    set({ kind, ...(kind === "prompt" && !form.titleDirty ? { title: titleFromPrompt(form.prompt) } : {}) });
  };
  const remember = (path: string) => {
    try {
      localStorage.setItem(FS_KEY, path.replace(/\/[^/]+$/, "") || path);
    } catch {
      /* private mode */
    }
  };

  const submit = async (dryRun: boolean) => {
    setTried(true);
    if (blocked || sending) return;
    setSending(true);
    setError("");
    try {
      const res = await fetch("/api/jobs", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json", "X-Kiln-CSRF": csrfToken() },
        body: JSON.stringify(payloadOf(form, dryRun)),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; report?: string };
      if (!res.ok) setError(data.error ?? "Could not add the job.");
      else if (dryRun) setPreview(data.report ?? "");
      else {
        setForm(blank(form.repo, form.workflow));
        setTried(false);
        setPreview("");
        onClose();
      }
    } catch {
      setError("Could not add the job.");
    } finally {
      setSending(false);
    }
  };

  const showTitle = form.kind === "prompt" || form.kind === "spec";
  const showAfter = form.kind !== "tickets";
  const hasDetails = showTitle || showAfter;
  // Say what is tucked away, so a filled-in issue or dependency is never hidden by surprise.
  const filled = [form.issue.trim() && "issue", form.after.length > 0 && `after ${form.after.length}`].filter(Boolean).join(", ");
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className="max-h-[90vh] gap-5 overflow-y-auto sm:max-w-2xl"
        onOpenAutoFocus={(event) => {
          if (!promptRef.current) return;
          event.preventDefault();
          promptRef.current.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle className="text-lg tracking-tight">New job</DialogTitle>
          <DialogDescription className="sr-only">Pick where the work comes from, then a repo and workflow. Same as kiln add.</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            void submit(false);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void submit(false);
            }
          }}
        >
          <div role="group" aria-label="Source" className="-mb-2 flex gap-5 border-b">
            {SOURCES.map((s) => (
              <button
                key={s.id}
                type="button"
                aria-pressed={form.kind === s.id}
                onClick={() => chooseKind(s.id)}
                className={cn(
                  "-mb-px border-b-2 pb-2 text-sm font-medium transition-colors outline-none focus-visible:text-foreground",
                  form.kind === s.id ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {s.label}
              </button>
            ))}
          </div>

          {form.kind === "prompt" && (
            <Field label="" error={tried ? bad.source : ""}>
              <Textarea
                ref={promptRef}
                aria-label="Prompt"
                className="min-h-36 resize-none px-4 py-3 text-base leading-relaxed md:text-base"
                value={form.prompt}
                placeholder="What should this job do?"
                aria-invalid={tried && Boolean(bad.source)}
                onChange={(event) => setPrompt(event.target.value)}
              />
            </Field>
          )}
          {form.kind === "spec" && (
            <Field label="Spec file" error={tried ? bad.source : ""}>
              <FolderBrowser
                start={browserStart}
                picked={form.specPath}
                onFile={(path, text) => {
                  remember(path);
                  set({ specPath: path, ...(form.titleDirty ? {} : { title: titleFromMarkdown(text) || form.title }) });
                }}
              />
              {form.specPath && <p className="break-all font-mono text-xs text-muted-foreground">{form.specPath}</p>}
            </Field>
          )}
          {form.kind === "tickets" && (
            <Field label="Tickets folder" error={tried ? bad.source : ""}>
              <FolderBrowser
                start={browserStart}
                onUse={(path) => {
                  try {
                    localStorage.setItem(FS_KEY, path);
                  } catch {
                    /* private mode */
                  }
                  set({ ticketsDir: path });
                }}
              />
              {form.ticketsDir && <p className="break-all font-mono text-xs text-muted-foreground">{form.ticketsDir}</p>}
            </Field>
          )}
          {form.kind === "jira" && (
            <Field label="Jira issue" error={tried ? bad.source : ""}>
              <Input className="h-10" value={form.jiraKey} placeholder="PROJ-123 or issue URL" autoComplete="off" spellCheck={false} aria-invalid={tried && Boolean(bad.source)} onChange={(event) => set({ jiraKey: event.target.value })} />
            </Field>
          )}

          <div className="flex flex-col gap-3">
            <Row label="Repo" error={tried ? bad.repo : ""}>
              {intake?.repos.length === 0 ? (
                <p className="pt-1 text-sm text-muted-foreground">No repos are registered.</p>
              ) : (
                <Choice label="Repo" value={form.repo} options={intake?.repos.map((r) => r.name) ?? []} onChange={(repoName) => set({ repo: repoName })} />
              )}
            </Row>
            <Row label="Workflow" error={tried ? bad.workflow : ""}>
              <Choice label="Workflow" value={form.workflow} options={intake?.workflows.map((w) => w.name) ?? []} onChange={(name) => set({ workflow: name })} />
            </Row>
          </div>
          {missingTest && (
            <p role="status" className="rounded-md border border-human/40 bg-human/10 px-3 py-2 text-xs text-human">
              {form.repo} has no test command. You can still add this job. It stays blocked until Settings &gt; Repos sets a test command.
            </p>
          )}

          {hasDetails && (
            <div className="flex flex-col gap-4">
              <button
                type="button"
                aria-expanded={more}
                onClick={() => setMore(!more)}
                className="flex w-fit items-center gap-1.5 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground"
              >
                <span aria-hidden className={cn("inline-block transition-transform", more && "rotate-90")}>›</span>
                Details
                {!more && filled && <span className="font-normal">({filled})</span>}
              </button>
              {more && (
                <>
                  {showTitle && (
                    <div className="grid gap-4 sm:grid-cols-[9rem_1fr]">
                      <Field label="Issue">
                        <Input value={form.issue} placeholder="ABC-123" autoComplete="off" spellCheck={false} onChange={(event) => set({ issue: event.target.value })} />
                      </Field>
                      <Field label="Title">
                        <Input value={form.title} autoComplete="off" onChange={(event) => set({ title: event.target.value, titleDirty: true })} />
                      </Field>
                    </div>
                  )}
                  {showAfter && (
                    <fieldset className="flex flex-col gap-1">
                      <legend className="mb-1.5 text-xs font-medium text-muted-foreground">Start after</legend>
                      {intake?.open.length ? (
                        intake.open.map((job) => (
                          <label key={job.jobId} className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-muted">
                            <input
                              type="checkbox"
                              className="size-3.5 accent-foreground"
                              checked={form.after.includes(job.jobId)}
                              onChange={(event) => set({ after: event.target.checked ? [...form.after, job.jobId] : form.after.filter((id) => id !== job.jobId) })}
                            />
                            {!job.title.trim() || job.title.trim() === job.jobId ? (
                              <span className="font-mono text-xs break-all">{job.jobId}</span>
                            ) : (
                              <>
                                <span className="min-w-0 break-words">{job.title.trim()}</span>
                                <span className="ml-auto shrink-0 font-mono text-[11px] text-muted-foreground">{job.jobId}</span>
                              </>
                            )}
                          </label>
                        ))
                      ) : (
                        <p className="px-2 text-sm text-muted-foreground">No open jobs.</p>
                      )}
                    </fieldset>
                  )}
                </>
              )}
            </div>
          )}

          {preview && <pre className="max-h-48 overflow-auto rounded-md border bg-muted p-3 text-xs whitespace-pre-wrap">{preview}</pre>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter className="gap-2">
            {(form.kind === "tickets" || form.kind === "jira") && (
              <Button type="button" variant="outline" disabled={blocked || sending} onClick={() => void submit(true)}>
                Preview
              </Button>
            )}
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={blocked || sending}>
              Add job
              <KeyHint className="ml-1 border-transparent bg-primary-foreground/15 font-sans text-xs opacity-100">⌘↵</KeyHint>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
