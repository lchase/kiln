import { useEffect, useMemo, useState, type ReactNode } from "react";
import { FolderBrowser } from "@/components/folder-browser";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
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
  { id: "tickets", label: "Tickets folder" },
  { id: "jira", label: "Jira" },
];
const CHIP_MAX = 5; // past this, a select reads better than a row of buttons
const FS_KEY = "kiln-fs-dir";

function Field({ label, error, children }: { label: string; error?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-medium">{label}</span>
      {children}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

/** A row of toggle buttons for a few choices, a select for many. */
function Choice({ label, value, options, onChange }: { label: string; value: string; options: string[]; onChange: (next: string) => void }) {
  if (options.length > CHIP_MAX || options.length === 0) {
    return (
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-9 rounded-md border border-input bg-transparent px-2 text-sm"
      >
        {options.length === 0 && <option value="">none</option>}
        {options.map((name) => <option key={name} value={name}>{name}</option>)}
      </select>
    );
  }
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1">
      {options.map((name) => (
        <Button key={name} type="button" size="sm" variant={name === value ? "default" : "outline"} aria-pressed={name === value} onClick={() => onChange(name)}>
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
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Add job</DialogTitle>
          <DialogDescription className="font-mono text-xs">kiln add</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit(false);
          }}
        >
          <Field label="Repo" error={tried ? bad.repo : ""}>
            {intake?.repos.length === 0 ? (
              <p className="text-sm text-muted-foreground">No repos are registered.</p>
            ) : (
              <Choice label="Repo" value={form.repo} options={intake?.repos.map((r) => r.name) ?? []} onChange={(repoName) => set({ repo: repoName })} />
            )}
          </Field>
          <Field label="Workflow" error={tried ? bad.workflow : ""}>
            <Choice label="Workflow" value={form.workflow} options={intake?.workflows.map((w) => w.name) ?? []} onChange={(name) => set({ workflow: name })} />
            {missingTest && (
              <p role="status" className="text-xs text-human">
                {form.repo} has no test command. You can still add this job. It stays blocked until Settings &gt; Repos sets a test command.
              </p>
            )}
          </Field>
          <Field label="Source">
            <div role="group" aria-label="Source" className="flex flex-wrap gap-1">
              {SOURCES.map((s) => (
                <Button key={s.id} type="button" size="sm" variant={form.kind === s.id ? "default" : "outline"} aria-pressed={form.kind === s.id} onClick={() => chooseKind(s.id)}>
                  {s.label}
                </Button>
              ))}
            </div>
          </Field>

          {form.kind === "prompt" && (
            <Field label="Prompt" error={tried ? bad.source : ""}>
              <Textarea rows={4} value={form.prompt} placeholder="What should this job do?" aria-invalid={tried && Boolean(bad.source)} onChange={(event) => setPrompt(event.target.value)} />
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
              <Input value={form.jiraKey} placeholder="PROJ-123 or issue URL" autoComplete="off" spellCheck={false} aria-invalid={tried && Boolean(bad.source)} onChange={(event) => set({ jiraKey: event.target.value })} />
            </Field>
          )}

          {showTitle && (
            <>
              <Field label="Issue">
                <Input value={form.issue} placeholder="ABC-123" autoComplete="off" spellCheck={false} onChange={(event) => set({ issue: event.target.value })} />
              </Field>
              <Field label="Title">
                <Input value={form.title} autoComplete="off" onChange={(event) => set({ title: event.target.value, titleDirty: true })} />
              </Field>
            </>
          )}
          {form.kind !== "tickets" && (
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1.5 text-sm font-medium">After</legend>
              {intake?.open.length ? (
                intake.open.map((job) => (
                  <label key={job.jobId} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={form.after.includes(job.jobId)}
                      onChange={(event) => set({ after: event.target.checked ? [...form.after, job.jobId] : form.after.filter((id) => id !== job.jobId) })}
                    />
                    <span className="break-words">{!job.title.trim() || job.title.trim() === job.jobId ? job.jobId : `${job.jobId}: ${job.title.trim()}`}</span>
                  </label>
                ))
              ) : (
                <p className="text-sm text-muted-foreground">No open jobs.</p>
              )}
            </fieldset>
          )}

          {preview && <pre className="max-h-48 overflow-auto rounded-md border bg-muted p-3 text-xs whitespace-pre-wrap">{preview}</pre>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter className={cn("gap-2")}>
            {(form.kind === "tickets" || form.kind === "jira") && (
              <Button type="button" variant="outline" disabled={blocked || sending} onClick={() => void submit(true)}>
                Preview
              </Button>
            )}
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={blocked || sending}>
              Add
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
