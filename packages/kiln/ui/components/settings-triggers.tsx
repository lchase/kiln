import { useEffect, useState } from "react";
import { Fields, Choice, Select, TextField } from "@/components/settings-parts";
import type { RowCtl } from "@/components/settings-repos";
import { Button } from "@/components/ui/button";
import { blankRoute, blankTrigger, type Draft, type RouteRow, type TriggerRow } from "@/lib/settings";

function useWorkflowNames(): string[] {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    void fetch("/workflows.json", { cache: "no-store", headers: { Accept: "application/json" } })
      .then((res) => (res.ok ? res.json() : { workflows: [] }))
      .then((data: { workflows?: { name: string }[] }) => live && setNames((data.workflows ?? []).map((workflow) => workflow.name).sort()))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return names;
}

const triggerSummary = (row: TriggerRow) =>
  [row.kind, row.enabled ? "on" : "off", row.kind === "schedule" ? row.cron : "", row.kind === "jira" ? row.every : "", row.kind === "jira" ? row.repo : "", row.builtin ? "built in" : ""].filter(Boolean).join(" · ");

const routeSummary = (row: RouteRow) => [row.action, row.trigger, row.workflow, row.repo, row.builtin ? "built in" : ""].filter(Boolean).join(" · ");

function List<T extends { id: string; builtin: boolean }>({ rows, ctl, summary, empty, add, noun }: { rows: T[]; ctl: RowCtl<T>; summary: (row: T) => string; empty: string; add: string; noun: string }) {
  return (
    <div className="flex flex-col gap-2">
      {rows.length === 0 && !ctl.editing && <p className="text-sm text-muted-foreground">{empty}</p>}
      {rows.map((row, index) =>
        ctl.editing?.index === index ? null : (
          <div key={index} className="flex items-center justify-between gap-3 rounded-lg border p-3">
            <div className="min-w-0">
              <div className="font-medium">{row.id || "Untitled"}</div>
              <div className="text-xs text-muted-foreground">{summary(row)}</div>
            </div>
            <div className="flex shrink-0 gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => ctl.open(index)}>
                Edit
              </Button>
              {!row.builtin && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    if (window.confirm(`Delete ${noun} ${row.id || "untitled"}?`)) ctl.remove(index);
                  }}
                >
                  Delete
                </Button>
              )}
            </div>
          </div>
        ),
      )}
      <Button type="button" variant="outline" className="self-start" onClick={() => ctl.open(null)}>
        {add}
      </Button>
    </div>
  );
}

function Done({ ctl, error }: { ctl: RowCtl<unknown>; error: string | undefined }) {
  return (
    <>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button type="button" className="self-end" onClick={ctl.done}>
        Done
      </Button>
    </>
  );
}

export function Triggers({ draft, fields, triggers, routes }: { draft: Draft; fields: Fields; triggers: RowCtl<TriggerRow>; routes: RowCtl<RouteRow> }) {
  const workflows = useWorkflowNames();
  const repos = [{ value: "", label: "Any" }, ...draft.repos.map((repo) => repo.name).sort().map((name) => ({ value: name, label: name }))];
  const t = triggers.editing?.row ?? blankTrigger();
  const setT = (patch: Partial<TriggerRow>) => triggers.set({ ...t, ...patch });
  const r = routes.editing?.row ?? blankRoute();
  const setR = (patch: Partial<RouteRow>) => routes.set({ ...r, ...patch });
  const triggerOptions = draft.triggers.filter((row) => row.id).map((row) => ({ value: row.id, label: row.id }));
  const formError = (prefix: string) => Object.entries(fields).find(([key]) => key.startsWith(prefix))?.[1];
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        {triggers.editing && (
          <div className="flex flex-col gap-4 rounded-lg border p-4">
            <TextField id="trigger-id" label="Id" value={t.id} onChange={(id) => setT({ id })} readOnly={t.builtin} error={triggers.error} />
            <Choice label="Enabled" value={t.enabled ? "on" : "off"} options={[{ value: "on", label: "On" }, { value: "off", label: "Off" }]} onChange={(value) => setT({ enabled: value === "on" })} />
            <Choice label="Kind" value={t.kind} options={(["schedule", "jira", "pr"] as const).map((kind) => ({ value: kind, label: kind }))} disabled={t.builtin} onChange={(kind) => setT({ kind })} />
            {t.kind === "schedule" && (
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField id="trigger-cron" label="Cron" value={t.cron} onChange={(cron) => setT({ cron })} placeholder="0 * * * *" hint="Five fields, local time. review-requests defaults to 0 * * * *." />
                <TextField id="trigger-label" label="Label" value={t.label} onChange={(label) => setT({ label })} placeholder="kiln-review" />
                <TextField id="trigger-max-new" type="number" min={1} label="Max new" value={t.maxNew} onChange={(maxNew) => setT({ maxNew })} placeholder="3" hint="New review jobs one fire may create." />
                <TextField id="trigger-max-queued" type="number" min={1} label="Max queued" value={t.maxQueued} onChange={(maxQueued) => setT({ maxQueued })} placeholder="5" hint="Queued or running review jobs at once." />
              </div>
            )}
            {t.kind === "jira" && (
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField id="trigger-every" label="Every" value={t.every} onChange={(every) => setT({ every })} placeholder="5m" hint="30s, 5m, or 1h. Default 5m." />
                <TextField id="trigger-jql" label="JQL" value={t.jql} onChange={(jql) => setT({ jql })} hint="When set, this replaces label and status." />
                <TextField id="trigger-jira-label" label="Label" value={t.label} onChange={(label) => setT({ label })} />
                <TextField id="trigger-status" label="Status" value={t.status} onChange={(status) => setT({ status })} />
                <Select id="trigger-repo" label="Repo" value={t.repo} options={repos} onChange={(repo) => setT({ repo })} />
              </div>
            )}
            {t.kind === "pr" && <p className="text-sm text-muted-foreground">Pull request activity on Kiln-owned pull requests. No extra fields.</p>}
            <Done ctl={triggers as RowCtl<unknown>} error={formError("triggers.") } />
          </div>
        )}
        <List rows={draft.triggers} ctl={triggers} summary={triggerSummary} empty="No triggers." add="Add trigger" noun="trigger" />
      </div>
      <div className="flex flex-col gap-3">
        <h3 className="text-base font-semibold">Routes</h3>
        {routes.editing && (
          <div className="flex flex-col gap-4 rounded-lg border p-4">
            <TextField id="route-id" label="Id" value={r.id} onChange={(id) => setR({ id })} readOnly={r.builtin} error={routes.error} />
            <Select id="route-trigger" label="Trigger" value={r.trigger} options={triggerOptions.length ? [{ value: "", label: "None" }, ...triggerOptions] : [{ value: "", label: "None" }]} onChange={(trigger) => setR({ trigger })} />
            <Choice label="Action" value={r.action} options={[{ value: "create", label: "create" }, { value: "attach", label: "attach" }]} onChange={(action) => setR({ action })} />
            <Select id="route-workflow" label="Workflow" value={r.workflow} options={[{ value: "", label: "Any" }, ...workflows.map((name) => ({ value: name, label: name }))]} onChange={(workflow) => setR({ workflow })} />
            <p className="-mt-3 text-xs text-muted-foreground">Used when the action is create.</p>
            <Select id="route-repo" label="Repo" value={r.repo} options={repos} onChange={(repo) => setR({ repo })} />
            <Done ctl={routes as RowCtl<unknown>} error={formError("routes.")} />
          </div>
        )}
        <List rows={draft.routes} ctl={routes} summary={routeSummary} empty="No routes." add="Add route" noun="route" />
      </div>
    </div>
  );
}
