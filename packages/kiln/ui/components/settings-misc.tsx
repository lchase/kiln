import type { ReactNode } from "react";
import { Fields, Row, TextField } from "@/components/settings-parts";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { Draft, SettingsDoc } from "@/lib/settings";

type Edit = (patch: Partial<Draft>) => void;

export function Jira({ doc, draft, fields, edit }: { doc: SettingsDoc; draft: Draft; fields: Fields; edit: Edit }) {
  return (
    <div className="flex max-w-xl flex-col gap-4">
      <TextField id="jira-base" label="Base URL" value={draft.jiraBase} onChange={(jiraBase) => edit({ jiraBase })} placeholder="https://example.atlassian.net" error={fields["jira.baseUrl"]} />
      <TextField id="jira-email" label="Email" value={draft.jiraEmail} onChange={(jiraEmail) => edit({ jiraEmail })} placeholder="dev@example.com" error={fields["jira.email"]} />
      <TextField
        id="jira-acceptance"
        label="Acceptance field"
        value={draft.jiraAcceptance}
        onChange={(jiraAcceptance) => edit({ jiraAcceptance })}
        placeholder="customfield_10001"
        hint="Optional. When set, Kiln reads acceptance criteria from this field. Empty uses the Jira field named Acceptance criteria."
        error={fields["jira.acceptanceField"]}
      />
      <div className="flex flex-col gap-1">
        <span className="text-sm font-medium">API token</span>
        <p id="jira-token" className="text-sm text-muted-foreground">
          {doc.jira.token || "not set"}
        </p>
        <p className="text-xs text-muted-foreground">Set JIRA_API_TOKEN in the environment. This page does not store a token.</p>
        {fields["jira.apiToken"] && (
          <p role="alert" className="text-sm text-destructive">
            {fields["jira.apiToken"]}
          </p>
        )}
      </div>
    </div>
  );
}

function folderWarning(folder: { typed: string; exists: boolean; skills: string[] }): string {
  if (!folder.exists) return `Folder not found: ${folder.typed}`;
  if (folder.skills.length === 0) return `No skills in ${folder.typed} (expected <name>/SKILL.md)`;
  return "";
}

function Names({ names }: { names: string[] }) {
  return (
    <ul className="list-disc pl-5 text-sm">
      {names.map((name) => (
        <li key={name}>{name}</li>
      ))}
    </ul>
  );
}

export function Workflows({ doc, draft, fields, edit }: { doc: SettingsDoc; draft: Draft; fields: Fields; edit: Edit }) {
  const check = doc.skillCheck;
  const folders = check?.folders ?? [];
  const saved = Boolean(doc.overlay?.skills);
  // A blank skills folder is the optional Kiln home default, which may be missing or empty.
  const warn = (list: typeof folders) => list.map(folderWarning).filter(Boolean).join("\n");
  const text = (id: string, label: string, explain: ReactNode, key: "overlayWorkflows" | "overlayPrompts" | "overlaySkills", field: string, placeholder: string, warning?: string) => (
    <Row id={id} label={label} explain={explain} {...(fields[field] ? { error: fields[field] } : {})} {...(warning ? { warn: warning } : {})}>
      <Input id={id} value={draft[key]} placeholder={placeholder} autoComplete="off" spellCheck={false} onChange={(event) => edit({ [key]: event.target.value })} />
    </Row>
  );
  return (
    <div>
      {text("overlay-workflows", "Local workflows", <>A folder of your own workflow files. Blank uses the Kiln home <code>workflows</code> folder.</>, "overlayWorkflows", "overlay.workflows", "workflows")}
      {text("overlay-prompts", "Prompt overrides", <>A folder of prompt files that replace the shipped ones. Blank uses the Kiln home <code>prompts</code> folder.</>, "overlayPrompts", "overlay.prompts", "prompts")}
      {text("overlay-skills", "Skills folder", <>A folder holding one folder per skill, each with a <code>SKILL.md</code>. Blank uses the Kiln home <code>skills</code> folder.</>, "overlaySkills", "overlay.skills", "skills", saved ? warn(folders.slice(0, 1)) : "")}
      <Row
        id="overlay-skill-paths"
        label="More skill folders"
        explain={<>Agents do not see your Claude Code plugins or skills. List a plugin&apos;s <code>skills</code> folder here to give agents that skill.</>}
        {...(fields["overlay.skillPaths"] ? { error: fields["overlay.skillPaths"] } : {})}
        {...(warn(folders.slice(1)) ? { warn: warn(folders.slice(1)) } : {})}
      >
        <Textarea id="overlay-skill-paths" rows={3} spellCheck={false} placeholder="~/skills" value={draft.overlayPaths} onChange={(event) => edit({ overlayPaths: event.target.value })} />
        <p className="text-xs text-muted-foreground">One folder per line.</p>
      </Row>
      <Row id="overlay-skill-names" label="Skills agents will see" explain="From the saved folders, then the ones built into Kiln. Save to check new ones.">
        <div role="region" aria-live="polite" aria-labelledby="overlay-skill-names-explain" className="flex flex-col gap-2">
          {(check?.skills ?? []).length === 0 ? <p className="text-sm text-muted-foreground">No skills of your own found.</p> : <Names names={check?.skills ?? []} />}
          {(check?.builtin ?? []).length > 0 && (
            <>
              <p className="text-xs text-muted-foreground">Built in, for steps that name them:</p>
              <Names names={check?.builtin ?? []} />
            </>
          )}
        </div>
      </Row>
    </div>
  );
}
