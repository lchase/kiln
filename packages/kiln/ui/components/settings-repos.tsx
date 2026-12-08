import { useState } from "react";
import { FolderBrowser } from "@/components/folder-browser";
import { Fields, TextField } from "@/components/settings-parts";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { blankRepo, type Draft, type Editing, type RepoRow, type SettingsDoc } from "@/lib/settings";
import { cn } from "@/lib/utils";

export interface RowCtl<T> {
  editing: Editing<T> | undefined;
  set: (row: T) => void;
  open: (index: number | null) => void;
  done: () => void;
  remove: (index: number) => void;
  /** The message of the last refused Done or Save, for this list. */
  error: string | undefined;
}

const deliversAs = (repo: RepoRow) => (repo.deliver === "pr" ? `Pull request to ${repo.base || "main"}` : "Local branch");

export function Repos({ doc, draft, fields, ctl }: { doc: SettingsDoc; draft: Draft; fields: Fields; ctl: RowCtl<RepoRow> }) {
  const rows = draft.repos.map((row, index) => ({ row, index })).sort((a, b) => a.row.name.localeCompare(b.row.name));
  const editing = ctl.editing;
  const row = editing?.row ?? blankRepo();
  const patch = (next: Partial<RepoRow>) => ctl.set({ ...row, ...next });
  const [browsing, setBrowsing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const original = editing && editing.index !== null ? (draft.repos[editing.index]?.name ?? "") : "";
  const err = (field: string) => fields[`repos.${original}.${field}`];
  const nameError = ctl.error ?? fields.name ?? fields[`repos.${original}`];
  const identError = nameError ?? err("path");
  const d = doc.defaults;
  const attempts = doc.maxAttempts ?? d.maxAttempts;
  const rounds = doc.maxFixRounds ?? d.maxFixRounds;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <Button type="button" variant="outline" onClick={() => ctl.open(null)}>
          Add repo
        </Button>
      </div>
      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full text-left text-sm">
          <thead className="border-b text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">Name</th>
              <th scope="col" className="px-3 py-2 font-medium">Delivers as</th>
              <th scope="col" className="px-3 py-2 font-medium">Test command</th>
              <th scope="col" className="px-3 py-2"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={4} className="px-3 py-4 text-muted-foreground">No repos yet.</td>
              </tr>
            )}
            {rows.map(({ row: repo, index }) => {
              const open = editing?.index === index;
              return (
                <tr key={index} aria-current={open ? "true" : undefined} className={cn("border-b last:border-b-0", open && "bg-accent")}>
                  <td className="px-3 py-2">
                    <div className="font-medium">{repo.name}</div>
                    <div className="break-all font-mono text-xs text-muted-foreground">{repo.path}</div>
                  </td>
                  <td className="px-3 py-2">{deliversAs(repo)}</td>
                  {repo.test ? <td className="px-3 py-2 font-mono text-xs">{repo.test}</td> : <td className="px-3 py-2 text-amber-500">Not set. Jobs cannot start.</td>}
                  <td className="px-3 py-2 text-right">
                    {open ? <span className="text-xs text-muted-foreground">Editing</span> : <Button type="button" variant="outline" size="sm" onClick={() => { setBrowsing(false); setConfirming(false); ctl.open(index); }}>Edit</Button>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {editing && (
        <div className="flex flex-col gap-4 rounded-lg border p-4">
          {editing.index !== null && (
            <div>
              <h3 className="font-medium">{original}</h3>
              <p className="break-all font-mono text-xs text-muted-foreground">{draft.repos[editing.index]?.path}</p>
            </div>
          )}
          <details open={editing.index === null || Boolean(identError)} className="flex flex-col gap-3">
            <summary className={cn("cursor-pointer text-sm font-medium", editing.index === null && "hidden")}>Name and path</summary>
            <div className="mt-3 flex flex-col gap-3">
              <TextField id="repo-name" label="Name" value={row.name} onChange={(name) => patch({ name })} error={nameError} />
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="repo-path">Path</Label>
                <div className="flex gap-2">
                  <input
                    id="repo-path"
                    value={row.path}
                    placeholder="~/code/web"
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={err("path") ? true : undefined}
                    onChange={(event) => patch({ path: event.target.value })}
                    className="h-9 min-w-0 flex-1 rounded-md border border-input bg-transparent px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
                  />
                  <Button type="button" variant="outline" onClick={() => setBrowsing((was) => !was)}>
                    Browse
                  </Button>
                </div>
                {browsing && (
                  <FolderBrowser
                    start={row.path}
                    onUse={(path) => {
                      patch({ path });
                      setBrowsing(false);
                    }}
                  />
                )}
                {err("path") && <p role="alert" className="text-sm text-destructive">{err("path")}</p>}
              </div>
            </div>
          </details>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField id="repo-test" label="Test command" value={row.test} onChange={(test) => patch({ test })} placeholder="npm test" hint="Runs in the job's worktree after each build." error={err("test")} />
            {row.deliver === "pr" && <TextField id="repo-base" label="Base branch" value={row.base} onChange={(base) => patch({ base })} placeholder="main" hint="Pull requests target this branch." error={err("base")} />}
          </div>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">When a job is approved</legend>
            {(
              [
                ["pr", "Open a draft pull request", "Kiln pushes the branch. You merge."],
                ["local", "Keep a local branch", "Nothing is pushed."],
              ] as const
            ).map(([value, title, note]) => (
              <label key={value} className={cn("flex cursor-pointer items-start gap-3 rounded-md border p-3", row.deliver === value && "border-primary")}>
                <input type="radio" name="repo-deliver" value={value} checked={row.deliver === value} onChange={() => patch({ deliver: value })} className="mt-1 accent-primary" />
                <span className="flex flex-col">
                  <span className="text-sm font-medium">{title}</span>
                  <span className="text-xs text-muted-foreground">{note}</span>
                </span>
              </label>
            ))}
            {err("deliver") && <p role="alert" className="text-sm text-destructive">{err("deliver")}</p>}
          </fieldset>
          <details open={Boolean(err("prTitle") || err("branch") || err("maxAttempts") || err("maxFixRounds"))}>
            <summary className="cursor-pointer text-sm font-medium">Naming and limits for this repo</summary>
            <p className="mt-2 text-sm text-muted-foreground">Pull request title, branch name, attempts, and fix rounds. Each falls back to the global setting.</p>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <TextField id="repo-pr-title" label="Pull request title template" value={row.prTitle} onChange={(prTitle) => patch({ prTitle })} placeholder={d.prTitle} hint={`Empty uses the default, ${d.prTitle}, which renders as [ABC-123] Title. {type} fills in feat, fix, and so on from the approver, for example {type}: {title}.`} error={err("prTitle")} />
              <TextField id="repo-branch" label="Branch name template" value={row.branch} onChange={(branch) => patch({ branch })} placeholder={d.branch} hint={`Empty uses the default, ${d.branch}, which renders as ABC-123-slug.`} error={err("branch")} />
              <TextField id="repo-max-attempts" type="number" min={1} label="Max attempts" value={row.maxAttempts} onChange={(maxAttempts) => patch({ maxAttempts })} placeholder={String(attempts)} hint={`Empty uses the global setting, ${attempts}.`} error={err("maxAttempts")} />
              <TextField id="repo-max-fix-rounds" type="number" min={1} label="Max fix rounds" value={row.maxFixRounds} onChange={(maxFixRounds) => patch({ maxFixRounds })} placeholder={String(rounds)} hint={`Empty uses the global setting, ${rounds}.`} error={err("maxFixRounds")} />
            </div>
          </details>
          <div className="flex flex-wrap items-center justify-between gap-3">
            {editing.index !== null && !confirming && (
              <Button type="button" variant="outline" className="text-destructive" onClick={() => setConfirming(true)}>
                Remove repo
              </Button>
            )}
            {editing.index !== null && confirming && (
              <div role="group" aria-label="Confirm removing the repo" className="flex flex-wrap items-center gap-2 text-sm">
                <span>Remove {original}? The checkout on disk is left as it is.</span>
                <Button type="button" variant="destructive" size="sm" onClick={() => { setConfirming(false); ctl.remove(editing.index as number); }}>
                  Remove
                </Button>
                <Button type="button" variant="outline" size="sm" autoFocus onClick={() => setConfirming(false)}>
                  Keep
                </Button>
              </div>
            )}
            <Button type="button" className="ml-auto" onClick={() => { setBrowsing(false); setConfirming(false); ctl.done(); }}>
              Done
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
