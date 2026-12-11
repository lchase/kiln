import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { StepPanel, WorkflowCanvas, type StepChange } from "@/components/workflow-graph";
import { YamlEditor, type Problem } from "@/components/yaml-editor";
import { ApiError, sendJson } from "@/lib/api";
import type { WorkflowDetail } from "@/lib/types";
import { errorMark, firstLine } from "@/lib/yaml-errors";
import { cn } from "@/lib/utils";

interface Source {
  text: string;
  base: string;
  copiedFrom?: string;
}
interface Checked {
  view?: NonNullable<WorkflowDetail["view"]>;
  error?: string;
  warnings: string[];
}

const CHECK_DELAY_MS = 500;

/**
 * A workflow of yours as text, with the steps it makes drawn beside it. Yak checks the text as you type, and Save is
 * allowed only when yak accepts it and the file has not changed on disk since it was opened.
 */
export function WorkflowEditPage({ name }: { name: string }) {
  const api = `/api/workflows/${encodeURIComponent(name)}`;
  const [source, setSource] = useState<Source>();
  const [text, setText] = useState("");
  const [failed, setFailed] = useState("");
  const [checked, setChecked] = useState<Checked>();
  const [shown, setShown] = useState<NonNullable<WorkflowDetail["view"]>>();
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refusal, setRefusal] = useState<{ message: string; conflict: boolean }>();
  const [selected, setSelected] = useState("");
  const dirty = source !== undefined && text !== source.text;

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${api}/source`, { cache: "no-store", headers: { Accept: "application/json" } });
      const body = (await res.json().catch(() => ({}))) as Source & { error?: string };
      if (!res.ok) throw new Error(body.error ?? `The server answered ${res.status}`);
      setSource(body);
      setText(body.text);
      setRefusal(undefined);
      setFailed("");
    } catch (error) {
      setFailed(error instanceof Error ? error.message : String(error));
    }
  }, [api]);
  useEffect(() => {
    document.title = `Edit ${name} · Workflows · Kiln`;
    void load();
  }, [load, name]);

  // Ask yak about the text a moment after typing stops. A slower, older answer never replaces a newer one.
  const latest = useRef(0);
  useEffect(() => {
    if (!source) return;
    const turn = ++latest.current;
    setChecking(true);
    const timer = setTimeout(
      () => {
        sendJson<Checked>("POST", `${api}/check`, { text })
          .then((answer) => {
            if (turn !== latest.current) return;
            setChecked(answer);
            if (answer.view) setShown(answer.view);
          })
          .catch((error: unknown) => {
            if (turn === latest.current) setChecked({ error: error instanceof Error ? error.message : String(error), warnings: [] });
          })
          .finally(() => turn === latest.current && setChecking(false));
      },
      checked ? CHECK_DELAY_MS : 0,
    );
    return () => clearTimeout(timer);
    // `checked` only decides the first check's delay.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, source, api]);

  useEffect(() => {
    if (shown && !shown.nodes.some((node) => node.id === selected)) setSelected(shown.nodes[0]?.id ?? "");
  }, [shown, selected]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const problems = useMemo<Problem[]>(() => (checked?.error ? [{ ...errorMark(text, checked.error), message: checked.error, severity: "error" }] : []), [checked, text]);
  const canSave = dirty && !checking && !saving && !checked?.error && checked !== undefined;
  const save = useCallback(async () => {
    if (!source || !canSave) return;
    setSaving(true);
    setRefusal(undefined);
    try {
      const done = await sendJson<{ base: string; warnings: string[] }>("PUT", api, { text, base: source.base });
      setSource({ ...source, text, base: done.base });
    } catch (error) {
      setRefusal({ message: error instanceof Error ? error.message : String(error), conflict: error instanceof ApiError && error.status === 409 });
    } finally {
      setSaving(false);
    }
  }, [api, canSave, source, text]);

  // A step change is only text: the server returns the edited text, and it goes through the same check and Save as typing.
  const [stepError, setStepError] = useState("");
  const changeStep = useCallback(
    (change: StepChange) => {
      setStepError("");
      sendJson<{ text: string }>("POST", `${api}/step`, { text, step: selected, ...change })
        .then((done) => setText(done.text))
        .catch((error: unknown) => setStepError(error instanceof Error ? error.message : String(error)));
    },
    [api, selected, text],
  );
  useEffect(() => setStepError(""), [selected]);

  const status = checking ? "Checking…" : checked?.error ? `Will not save: ${firstLine(checked.error)}` : dirty ? "Unsaved changes" : "Saved";
  const step = shown?.nodes.find((node) => node.id === selected);
  return (
    <div className="flex flex-col gap-3 p-4">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button variant="link" size="sm" className="px-0" asChild>
          <a href="/settings/workflows">← Workflows</a>
        </Button>
        <h1 className="text-xl font-semibold tracking-tight">{name}</h1>
        <Badge variant="outline" className="border-live font-mono text-[11px] uppercase tracking-wide text-live">Yours</Badge>
        {source?.copiedFrom && <span className="text-sm text-muted-foreground">copied from {source.copiedFrom}</span>}
        <span role="status" aria-live="polite" className={cn("min-w-0 flex-1 truncate text-right text-sm", checked?.error ? "text-destructive" : dirty ? "text-human" : "text-muted-foreground")}>
          {source ? status : ""}
        </span>
        <Button variant="outline" size="sm" disabled={!dirty || saving} onClick={() => source && setText(source.text)}>Revert</Button>
        <Button size="sm" disabled={!canSave} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</Button>
      </header>
      {failed && <p role="alert" className="text-sm text-destructive">{failed}</p>}
      {!source && !failed && <p role="status" className="text-sm text-muted-foreground">Reading the workflow…</p>}
      {refusal && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/60 p-3 text-sm text-destructive">
          <span className="min-w-0 flex-1 break-words">{refusal.message}</span>
          {refusal.conflict && <Button variant="outline" size="sm" onClick={() => void load()}>Discard my edits and reload</Button>}
        </div>
      )}
      {source && (
        <div className="grid h-[calc(100dvh-9rem)] min-h-96 grid-cols-1 gap-3 lg:grid-cols-2">
          <section aria-label="Workflow text" className="flex min-h-0 flex-col overflow-hidden rounded-lg border bg-card">
            <div className="min-h-0 flex-1">
              <YamlEditor value={text} onChange={setText} onSave={() => void save()} problems={problems} label={`Text of ${name}`} />
            </div>
            {(checked?.error || (checked?.warnings.length ?? 0) > 0) && (
              <div className="max-h-40 overflow-auto border-t p-3 text-sm">
                {checked?.error && <pre className="whitespace-pre-wrap break-words font-mono text-xs text-destructive">{checked.error}</pre>}
                {checked?.warnings.map((warning) => (
                  <p key={warning} className="text-human">{warning}</p>
                ))}
              </div>
            )}
          </section>
          <div className="flex min-h-0 flex-col gap-3 overflow-auto">
            {shown ? <WorkflowCanvas view={shown} selected={selected} pick={setSelected} stale={Boolean(checked?.error) || checking} /> : <p className="text-sm text-muted-foreground">The steps appear here once yak accepts the text.</p>}
            {step && <StepPanel step={step} edit={{ change: changeStep, error: stepError }} />}
          </div>
        </div>
      )}
    </div>
  );
}
