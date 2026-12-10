import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Jira, Workflows } from "@/components/settings-misc";
import { WorkflowList } from "@/components/settings-workflows";
import { Row, type Fields } from "@/components/settings-parts";
import { Repos, type RowCtl } from "@/components/settings-repos";
import { Triggers } from "@/components/settings-triggers";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { csrfToken } from "@/lib/api";
import {
  SECTIONS,
  THEMES,
  changesOf,
  blankRepo,
  blankRoute,
  blankTrigger,
  draftOf,
  flushEditor,
  formBody,
  jiraConnected,
  minutesText,
  summary,
  themeBody,
  withEditors,
  type Draft,
  type Editors,
  type RepoRow,
  type RouteRow,
  type RowKind,
  type TriggerRow,
  type SectionId,
  type SettingsDoc,
} from "@/lib/settings";
import { cn } from "@/lib/utils";

type Reply = { ok: boolean; status: number; data: Record<string, unknown> };

async function call(method: "GET" | "PUT", body?: unknown): Promise<Reply> {
  const res = await fetch("/api/settings", {
    method,
    cache: "no-store",
    headers: {
      Accept: "application/json",
      ...(body === undefined ? {} : { "Content-Type": "application/json", "X-Kiln-CSRF": csrfToken() }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { ok: res.ok, status: res.status, data: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

const sectionOf = (path: string): SectionId => {
  const id = /^\/settings\/([^/]+)$/.exec(path)?.[1];
  return SECTIONS.find((section) => section.id === id)?.id ?? "repos";
};

const SECTION_OF: Record<RowKind, SectionId> = { repo: "repos", trigger: "triggers", route: "triggers" };
const BLANK = { repo: blankRepo, trigger: blankTrigger, route: blankRoute };

function sectionForField(key: string): SectionId | undefined {
  if (/^repos\.|^name$|^path$/.test(key)) return "repos";
  if (/^(maxConcurrent|adapter|maxAttempts|stallTimeoutMs|maxFixRounds|maxSameFingerprint|dailyDollarCap|keepWorktrees)$/.test(key)) return "limits";
  if (key.startsWith("sandbox.")) return "sandbox";
  if (key === "board.theme") return "appearance";
  if (/^(triggers|routes)\./.test(key)) return "triggers";
  if (key.startsWith("jira.")) return "jira";
  if (key.startsWith("overlay.")) return "workflows";
  if (key === "file" || key.startsWith("file.")) return "file";
  return undefined;
}

const href = (id: SectionId) => `/settings/${id}?ui=next`;

/** `/settings[/<section>]?ui=next`. One draft, one save bar, as in the classic page. */
export function SettingsPage() {
  const [doc, setDoc] = useState<SettingsDoc>();
  const [draft, setDraft] = useState<Draft>();
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [fields, setFields] = useState<Fields>({});
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [section, setSection] = useState<SectionId>(() => sectionOf(location.pathname));
  const [editors, setEditors] = useState<Editors>({});
  const [rowError, setRowError] = useState<{ kind: RowKind; message: string }>();
  const revision = useRef("");
  const openRowRef = useRef<((kind: RowKind, index: number | null, base?: Draft) => void) | undefined>(undefined);

  const apply = useCallback((next: SettingsDoc) => {
    revision.current = next.revision;
    setDoc(next);
    setDraft(draftOf(next));
    setEditors({});
    setRowError(undefined);
  }, []);

  useEffect(() => {
    void call("GET")
      .then((reply) => {
        if (!reply.ok) return setLoadError(String(reply.data.error ?? "Could not load settings."));
        const loaded = reply.data as unknown as SettingsDoc;
        apply(loaded);
        // A link such as /settings/repos?repo=web&field=test opens that repo's form.
        const params = new URLSearchParams(location.search);
        const name = params.get("repo");
        const base = draftOf(loaded);
        const index = name ? base.repos.findIndex((repo) => repo.name === name) : -1;
        if (index >= 0 && sectionOf(location.pathname) === "repos") {
          openRowRef.current?.("repo", index, base);
          if (params.get("field") === "test") setTimeout(() => document.getElementById("repo-test")?.focus(), 50);
        }
      })
      .catch(() => setLoadError("Could not load settings."));
  }, [apply]);

  useEffect(() => {
    const onPop = () => setSection(sectionOf(location.pathname));
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), 4000);
    return () => clearTimeout(timer);
  }, [saved]);
  useEffect(() => {
    document.title = "Settings · Kiln";
  }, []);

  const saveBase = useMemo(() => (doc ? draftOf(doc) : undefined), [doc]);
  const effective = useMemo(() => (draft ? withEditors(draft, editors) : undefined), [draft, editors]);
  const changes = useMemo(() => (saveBase && effective ? changesOf(saveBase, effective) : []), [saveBase, effective]);
  // Leaving with unsaved changes asks first, as the classic page did.
  useEffect(() => {
    if (changes.length === 0) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, [changes.length]);

  const edit = (patch: Partial<Draft>) => {
    setSaved(false);
    setDraft((was) => (was ? { ...was, ...patch } : was));
  };

  const go = (id: SectionId) => {
    history.pushState(null, "", href(id));
    setSection(id);
  };

  const rowsOf = (d: Draft, kind: RowKind) => (kind === "repo" ? d.repos : kind === "trigger" ? d.triggers : d.routes);

  const openRow = (kind: RowKind, index: number | null, base?: Draft) => {
    const from = base ?? draft;
    if (!from) return;
    setRowError(undefined);
    let work = from;
    let open = editors;
    // With a base draft, its rows are already committed and `editors` may be a render behind: just point the editor at the row.
    const current = base ? undefined : open[kind];
    if (current && current.index === index) return;
    if (current) {
      const flushed = flushEditor(work, open, kind);
      if (flushed.error) {
        setRowError({ kind, message: flushed.error });
        return;
      }
      work = flushed.draft;
      open = flushed.editors;
    }
    const row = index === null ? BLANK[kind]() : { ...rowsOf(work, kind)[index] };
    if (!row) return;
    setDraft(work);
    if (base) setEditors((was) => ({ ...was, [kind]: { index, row } }));
    else setEditors({ ...open, [kind]: { index, row } });
  };

  openRowRef.current = openRow;

  const doneRow = (kind: RowKind) => {
    if (!draft) return;
    const flushed = flushEditor(draft, editors, kind);
    if (flushed.error) {
      setRowError({ kind, message: flushed.error });
      return;
    }
    setRowError(undefined);
    setDraft(flushed.draft);
    const { [kind]: _closed, ...rest } = flushed.editors;
    setEditors(rest);
  };

  const removeRow = (kind: RowKind, index: number) => {
    if (!draft) return;
    let work = draft;
    let open = editors;
    const current = open[kind];
    if (current && current.index !== index) {
      const flushed = flushEditor(work, open, kind);
      if (flushed.error) {
        setRowError({ kind, message: flushed.error });
        return;
      }
      work = flushed.draft;
      open = flushed.editors;
    }
    const rows = rowsOf(work, kind).filter((_, at) => at !== index);
    const next = { ...work, [kind === "repo" ? "repos" : kind === "trigger" ? "triggers" : "routes"]: rows } as Draft;
    const editing = open[kind];
    const { [kind]: _closed, ...rest } = open;
    setRowError(undefined);
    setSaved(false);
    setDraft(next);
    setEditors(!editing || editing.index === index ? rest : { ...open, [kind]: { ...editing, index: (editing.index as number) > index ? (editing.index as number) - 1 : editing.index } });
  };

  const ctl = <T,>(kind: RowKind): RowCtl<T> => ({
    editing: editors[kind] as RowCtl<T>["editing"],
    set: (row) => setEditors((was) => ({ ...was, [kind]: { index: was[kind]?.index ?? null, row } })),
    open: (index) => openRow(kind, index),
    done: () => doneRow(kind),
    remove: (index) => removeRow(kind, index),
    error: rowError?.kind === kind ? rowError.message : undefined,
  });

  const fail = (reply: Reply, fallback: string, work: Draft) => {
    const next = (reply.data.fields as Fields | undefined) ?? {};
    setFields(next);
    const keys = Object.keys(next);
    const messages = Object.values(next).join("\n");
    setError(messages || String(reply.data.error ?? fallback));
    const first = keys.map(sectionForField).find(Boolean);
    if (first) setSection(first);
    // Open the rejected row so its message has a field beside it.
    for (const key of keys) {
      const repo = /^repos\.([^.]+)\./.exec(key)?.[1];
      const row = /^(triggers|routes)\.(\d+)\./.exec(key);
      const kind: RowKind | undefined = repo ? "repo" : row?.[1] === "triggers" ? "trigger" : row ? "route" : undefined;
      const index = repo ? work.repos.findIndex((item) => item.name === repo) : Number(row?.[2]);
      if (kind && index >= 0) {
        openRow(kind, index, work);
        break;
      }
    }
  };

  const save = async () => {
    if (!doc || !draft || saving || changes.length === 0) return;
    setError("");
    setFields({});
    const fileChanged = changes.some((change) => change.section === "Edit the file");
    if (fileChanged && changes.length > 1) {
      setError("Edit the file and other sections both have changes. Undo one of them, or Discard, then save.");
      return;
    }
    let body: Record<string, unknown>;
    let workDraft = draft;
    if (fileChanged) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(draft.file);
      } catch {
        setFields({ file: "Invalid JSON. Nothing was written." });
        setError("Invalid JSON. Nothing was written.");
        return;
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        setFields({ file: "Config must be a JSON object." });
        setError("Config must be a JSON object.");
        return;
      }
      body = { revision: revision.current, file: parsed };
    } else {
      let work = draft;
      let open = editors;
      for (const kind of ["repo", "trigger", "route"] as const) {
        const flushed = flushEditor(work, open, kind);
        if (flushed.error) {
          setRowError({ kind, message: flushed.error });
          setSection(SECTION_OF[kind]);
          return;
        }
        work = flushed.draft;
        open = flushed.editors;
      }
      setDraft(work);
      setEditors(open);
      body = { ...formBody(doc, work), revision: revision.current };
      workDraft = work;
    }
    setSaving(true);
    try {
      const reply = await call("PUT", body);
      if (reply.ok) {
        apply(reply.data as unknown as SettingsDoc);
        setSaved(true);
      } else fail(reply, reply.status === 400 ? "Settings are invalid." : "Could not save settings.", workDraft);
    } catch {
      setError("Could not save settings.");
    }
    setSaving(false);
  };

  const discard = () => {
    if (!doc) return;
    setError("");
    setFields({});
    setSaved(false);
    setDraft(draftOf(doc));
    setEditors({});
    setRowError(undefined);
  };

  // The tab icon is the badge in the theme's accent, so it follows the theme.
  const paintIcon = async (id: string) => {
    try {
      const res = await fetch(`/api/favicon?theme=${encodeURIComponent(id)}`, { headers: { Accept: "application/json" } });
      const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
      if (res.ok && link) link.href = ((await res.json()) as { href: string }).href;
    } catch {
      // The icon is cosmetic.
    }
  };

  // The theme applies at once and saves on its own, last click wins.
  const queued = useRef<string | undefined>(undefined);
  const busy = useRef(false);
  const shown = useRef(document.documentElement.dataset.theme ?? "dark");
  const pump = useCallback(async () => {
    if (busy.current || !queued.current || !doc) return;
    busy.current = true;
    while (queued.current) {
      const id = queued.current;
      queued.current = undefined;
      try {
        const latest = await call("GET");
        if (!latest.ok) throw new Error(String(latest.data.error ?? "Could not load settings."));
        const reply = await call("PUT", themeBody(latest.data as unknown as SettingsDoc, id));
        if (!reply.ok) {
          if (!queued.current) {
            document.documentElement.dataset.theme = shown.current;
            void paintIcon(shown.current);
          }
          setError(String(reply.data.error ?? "Could not save the theme."));
          setFields((reply.data.fields as Fields | undefined) ?? {});
          continue;
        }
        const next = reply.data as unknown as SettingsDoc;
        shown.current = next.board?.theme ?? id;
        revision.current = next.revision;
        setDoc((was) => (was ? { ...was, revision: next.revision, board: next.board } : was));
      } catch (err) {
        if (!queued.current) {
            document.documentElement.dataset.theme = shown.current;
            void paintIcon(shown.current);
          }
        setError(err instanceof Error ? err.message : "Could not save the theme.");
      }
    }
    busy.current = false;
  }, [doc]);
  const pickTheme = (id: string) => {
    void paintIcon(id);
    setError("");
    setFields({});
    document.documentElement.dataset.theme = id;
    queued.current = id;
    void pump();
  };

  const facts: Partial<Record<SectionId, string>> = doc
    ? {
        repos: String(Object.keys(doc.repos).length),
        triggers: String(doc.triggers.length),
        jira: jiraConnected(doc.jira) ? "connected" : "not set up",
      }
    : {};

  return (
    <div className="flex max-w-5xl flex-col gap-4 p-6">
      <header>
        <h1 className="text-xl font-semibold">Settings</h1>
        {doc && <p className="font-mono text-xs text-muted-foreground">{doc.path}</p>}
      </header>
      {loadError && (
        <p role="alert" className="text-sm text-destructive">
          {loadError}
        </p>
      )}
      {!doc && !loadError && (
        <p role="status" className="text-sm text-muted-foreground">
          Loading…
        </p>
      )}
      {doc && draft && (
        <div className="grid gap-6 lg:grid-cols-[14rem_minmax(0,1fr)]">
          <nav aria-label="Settings sections" className="flex flex-col gap-0.5">
            {SECTIONS.map(({ id, title }) => (
              <a
                key={id}
                href={href(id)}
                aria-current={id === section ? "page" : undefined}
                onClick={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
                  event.preventDefault();
                  go(id);
                }}
                className={cn(
                  "flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-sm hover:bg-accent",
                  id === section && "bg-accent font-medium",
                )}
              >
                <span>{title}</span>
                {facts[id] && (
                  <span className={cn("text-xs text-muted-foreground", facts[id] === "connected" && "text-emerald-500")}>{facts[id]}</span>
                )}
              </a>
            ))}
          </nav>
          <section aria-labelledby="settings-title" className="flex min-w-0 flex-col gap-5">
            <Pane id={section} />
            {section === "repos" && <Repos doc={doc} draft={draft} fields={fields} ctl={ctl<RepoRow>("repo")} />}
            {section === "triggers" && <Triggers draft={draft} fields={fields} triggers={ctl<TriggerRow>("trigger")} routes={ctl<RouteRow>("route")} />}
            {section === "jira" && <Jira doc={doc} draft={draft} fields={fields} edit={edit} />}
            {section === "workflows" && <WorkflowList />}
            {section === "workflows" && <Workflows doc={doc} draft={draft} fields={fields} edit={edit} />}
            {section === "limits" && <Limits doc={doc} draft={draft} fields={fields} edit={edit} />}
            {section === "sandbox" && <Sandbox doc={doc} draft={draft} fields={fields} edit={edit} />}
            {section === "appearance" && <Appearance doc={doc} fields={fields} pick={pickTheme} />}
            {section === "file" && <FileEditor draft={draft} fields={fields} edit={edit} />}
          </section>
        </div>
      )}
      {(changes.length > 0 || error || saved) && (
        <div className="sticky bottom-4 z-10">
          <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-3 shadow-lg">
            <p role={error ? "alert" : "status"} className={cn("min-w-0 flex-1 whitespace-pre-line text-sm", error && "text-destructive")}>
              {error
                ? error
                : changes.length
                  ? `${changes.length === 1 ? "1 unsaved change" : `${changes.length} unsaved changes`}, ${summary(changes)}`
                  : "Saved"}
            </p>
            {changes.length > 0 && (
              <>
                <Button variant="outline" onClick={discard} disabled={saving}>
                  Discard
                </Button>
                <Button onClick={() => void save()} disabled={saving}>
                  Save changes
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

const BLURB: Record<SectionId, string> = {
  repos: "Checkouts Kiln may run jobs in. A job works in its own worktree and leaves your files alone.",
  limits: "How many jobs run, how much they may spend, and when Kiln stops retrying.",
  sandbox: "Whether agent steps run in a container, and which sites they may reach.",
  triggers: "What starts work on its own, and where that work goes.",
  jira: "The Jira site Kiln reads issues from.",
  workflows: "Your own workflows, prompts, and skills. Agents get skills only from here.",
  appearance: "How this board looks.",
  file: "The whole config file as JSON.",
};

function Pane({ id }: { id: SectionId }) {
  return (
    <header>
      <h2 id="settings-title" className="text-lg font-semibold">
        {SECTIONS.find((section) => section.id === id)?.title}
      </h2>
      <p className="text-sm text-muted-foreground">{BLURB[id]}</p>
    </header>
  );
}

interface PaneProps {
  doc: SettingsDoc;
  draft: Draft;
  fields: Fields;
  edit: (patch: Partial<Draft>) => void;
}

function NumberRow(props: { id: string; label: string; explain: ReactNode; field: string; value: string; placeholder: string; unit?: string; min: number; step?: string; fields: Fields; warn?: string; onChange: (value: string) => void }) {
  const error = props.fields[props.field];
  return (
    <Row id={props.id} label={props.label} explain={props.explain} {...(error ? { error } : {})} {...(props.warn ? { warn: props.warn } : {})}>
      <div className="flex items-center gap-2">
        <Input
          id={props.id}
          type="number"
          min={props.min}
          step={props.step ?? "1"}
          value={props.value}
          placeholder={props.placeholder}
          aria-invalid={error ? true : undefined}
          aria-describedby={`${props.id}-explain${error ? ` ${props.id}-error` : ""}`}
          onChange={(event) => props.onChange(event.target.value)}
        />
        {props.unit && <span className="text-sm text-muted-foreground">{props.unit}</span>}
      </div>
    </Row>
  );
}

function Limits({ doc, draft, fields, edit }: PaneProps) {
  const d = doc.defaults;
  const stall = draft.stallTimeout.trim();
  return (
    <div>
      <NumberRow id="max-concurrent" label="Jobs at once" explain="How many jobs may run at the same time." field="maxConcurrent" value={draft.maxConcurrent} placeholder={String(d.maxConcurrent)} min={1} fields={fields} onChange={(maxConcurrent) => edit({ maxConcurrent })} />
      <Row
        id="daily-dollar-cap"
        label="Daily spending cap"
        explain={`No new job starts once today's cost reaches this. Blank means no cap.${doc.spentToday === undefined ? "" : ` $${doc.spentToday.toFixed(2)} spent today.`}`}
        {...(fields.dailyDollarCap ? { error: fields.dailyDollarCap } : {})}
      >
        <div className="flex items-center gap-2">
          <span className="text-sm text-muted-foreground">$</span>
          <Input id="daily-dollar-cap" type="number" min={0} step="0.01" value={draft.dailyDollarCap} placeholder="no cap" aria-invalid={fields.dailyDollarCap ? true : undefined} onChange={(event) => edit({ dailyDollarCap: event.target.value })} />
        </div>
      </Row>
      <NumberRow id="stall-timeout" label="Stop a silent run after" explain="A run that prints nothing for this long is stopped and retried. 0 turns this off." field="stallTimeoutMs" value={draft.stallTimeout} placeholder={minutesText(d.stallTimeoutMs)} unit="minutes" min={0} step="any" fields={fields} {...(stall !== "" && Number(stall) === 0 ? { warn: "Off. A run that hangs will not be stopped." } : {})} onChange={(stallTimeout) => edit({ stallTimeout })} />
      <NumberRow id="max-attempts" label="Attempts per job" explain="A crashed or stalled run is retried up to this many times, then waits for you." field="maxAttempts" value={draft.maxAttempts} placeholder={String(d.maxAttempts)} min={1} fields={fields} onChange={(maxAttempts) => edit({ maxAttempts })} />
      <NumberRow id="max-same-fingerprint" label="Stop after the same failure" explain="A job waits for you after this many times in a row with an identical error." field="maxSameFingerprint" value={draft.maxSameFingerprint} placeholder={String(d.maxSameFingerprint)} unit="times" min={1} fields={fields} onChange={(maxSameFingerprint) => edit({ maxSameFingerprint })} />
      <NumberRow id="max-fix-rounds" label="Fix rounds on a pull request" explain="How many times Kiln answers failed checks or review comments before it stops." field="maxFixRounds" value={draft.maxFixRounds} placeholder={String(d.maxFixRounds)} min={1} fields={fields} onChange={(maxFixRounds) => edit({ maxFixRounds })} />
      <Row id="adapter-mode" label="Agent" explain="What runs each agent step. Mock makes no model calls and is for testing Kiln." {...(fields.adapter ? { error: fields.adapter } : {})}>
        <div role="group" aria-labelledby="adapter-mode" id="adapter-mode" className="flex flex-wrap gap-2">
          {(
            [
              ["claude-code", "Claude Code"],
              ["mock", "Mock (no model calls, for testing)"],
            ] as const
          ).map(([value, label]) => (
            <Button key={value} type="button" size="sm" variant={draft.adapter === value ? "default" : "outline"} aria-pressed={draft.adapter === value} onClick={() => edit({ adapter: value })}>
              {label}
            </Button>
          ))}
        </div>
      </Row>
      <Row id="keep-worktrees" label="Keep finished worktrees" explain={<>Off: Kiln removes a finished run&apos;s worktree. On: only <code>kiln clean --apply</code> removes them.</>} {...(fields.keepWorktrees ? { error: fields.keepWorktrees } : {})}>
        <Switch id="keep-worktrees" checked={draft.keepWorktrees} onCheckedChange={(keepWorktrees) => edit({ keepWorktrees })} />
      </Row>
    </div>
  );
}

function Sandbox({ doc, draft, fields, edit }: PaneProps) {
  const problem = doc.sandboxCheck?.on ? doc.sandboxCheck.problem : undefined;
  const defaults = doc.defaults.sandboxDomains;
  return (
    <div>
      <Row id="sandbox-mode" label="Run agents in Docker" explain="Each agent step runs in a container that can reach only the sites below." {...(fields["sandbox.mode"] ? { error: fields["sandbox.mode"] } : {})} {...(!draft.sandboxOn ? { warn: "Off. Agents run on this machine with your access." } : {})}>
        <Switch id="sandbox-mode" checked={draft.sandboxOn} onCheckedChange={(sandboxOn) => edit({ sandboxOn })} />
      </Row>
      <Row id="sandbox-domains" label="Sites agents may reach" explain="Used only when the sandbox is on. Blank uses the default list: the Anthropic API, npm, and GitHub." {...(fields["sandbox.allowDomains"] ? { error: fields["sandbox.allowDomains"] } : {})}>
        <Textarea id="sandbox-domains" rows={4} spellCheck={false} value={draft.domains} placeholder={defaults.join("\n")} onChange={(event) => edit({ domains: event.target.value })} />
        <p className="text-xs text-muted-foreground">One host per line.</p>
        <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => edit({ domains: defaults.join("\n") })}>
          Reset to default list
        </Button>
      </Row>
      {problem && (
        <div role="status" className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-500">
          {problem
            .split("\n")
            .filter(Boolean)
            .map((line, index) => (
              <p key={index}>{line}</p>
            ))}
        </div>
      )}
    </div>
  );
}

function Appearance({ doc, fields, pick }: { doc: SettingsDoc; fields: Fields; pick: (id: string) => void }) {
  const [current, setCurrent] = useState(doc.board.theme);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">Color palette for this board. The choice applies immediately and is saved here.</p>
      <div role="group" aria-label="Theme" className="grid gap-3 sm:grid-cols-3">
        {THEMES.map((theme) => (
          <button
            key={theme.id}
            type="button"
            aria-pressed={current === theme.id}
            onClick={() => {
              setCurrent(theme.id);
              pick(theme.id);
            }}
            className={cn("flex flex-col gap-2 rounded-lg border p-2 text-left text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50", current === theme.id && "border-primary ring-2 ring-primary")}
          >
            <span data-theme={theme.id} aria-hidden="true" className="flex h-12 gap-1 overflow-hidden rounded-md border bg-background p-1">
              <span className="w-1/4 rounded-sm bg-card" />
              <span className="flex flex-1 flex-col gap-1">
                <span className="h-2 w-2/3 rounded-sm bg-primary" />
                <span className="h-2 w-full rounded-sm bg-muted" />
                <span className="h-2 w-1/2 rounded-sm bg-muted" />
              </span>
            </span>
            <span>{theme.label}</span>
          </button>
        ))}
      </div>
      {fields["board.theme"] && (
        <p role="alert" className="text-sm text-destructive">
          {fields["board.theme"]}
        </p>
      )}
    </div>
  );
}

function FileEditor({ draft, fields, edit }: Pick<PaneProps, "draft" | "fields" | "edit">) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor="settings-json">kiln.config.json</Label>
      <Textarea id="settings-json" rows={18} spellCheck={false} className="font-mono text-xs" value={draft.file} aria-describedby="advanced-hint" aria-invalid={fields.file ? true : undefined} onChange={(event) => edit({ file: event.target.value })} />
      <p id="advanced-hint" className="text-sm text-muted-foreground">
        Saving this section writes the JSON above. A secret is shown as its placeholder. Saving that placeholder keeps the current value. Set JIRA_API_TOKEN in the environment. Invalid JSON is not written.
      </p>
      {fields.file && (
        <p role="alert" className="text-sm text-destructive">
          {fields.file}
        </p>
      )}
    </div>
  );
}
