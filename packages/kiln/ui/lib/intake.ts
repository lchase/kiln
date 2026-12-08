/** The Add job form's pure logic. No imports: node tests load this file directly. */

export type SourceKind = "prompt" | "spec" | "tickets" | "jira";

export interface IntakeForm {
  repo: string;
  workflow: string;
  kind: SourceKind;
  prompt: string;
  specPath: string;
  ticketsDir: string;
  jiraKey: string;
  issue: string;
  /** Sent as the title only when the person typed it. */
  title: string;
  titleDirty: boolean;
  after: string[];
}

/** First non-empty line of a prompt, cut to 80 characters. */
export function titleFromPrompt(text: string): string {
  const line = text.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  return line.length <= 80 ? line : `${line.slice(0, 77)}...`;
}

/** The first `# Heading` of a markdown file. */
export function titleFromMarkdown(text: string): string {
  for (const line of text.split("\n")) {
    const match = /^#\s+(.+?)\s*$/.exec(line);
    if (match?.[1]) return match[1];
  }
  return "";
}

/** One message per field that blocks Add. Empty strings mean the field is fine. */
export function problems(form: IntakeForm): { repo: string; workflow: string; source: string } {
  const source = {
    prompt: form.prompt.trim() ? "" : "Prompt is required.",
    spec: form.specPath ? "" : "Choose a spec file.",
    tickets: form.ticketsDir ? "" : "Choose a tickets folder.",
    jira: form.jiraKey.trim() ? "" : "Enter a Jira issue.",
  }[form.kind];
  return { repo: form.repo ? "" : "Choose a repo.", workflow: form.workflow ? "" : "Choose a workflow.", source };
}

/** The POST /api/jobs body. */
export function payloadOf(form: IntakeForm, dryRun: boolean): Record<string, unknown> {
  const source =
    form.kind === "prompt"
      ? { kind: "prompt", text: form.prompt }
      : form.kind === "spec"
        ? { kind: "spec", path: form.specPath }
        : form.kind === "tickets"
          ? { kind: "tickets", dir: form.ticketsDir }
          : { kind: "jira", key: form.jiraKey.trim() };
  const body: Record<string, unknown> = { repo: form.repo, workflow: form.workflow, source };
  if (dryRun) body.dryRun = true;
  if (form.kind === "prompt" || form.kind === "spec") {
    if (form.issue.trim()) body.issue = form.issue.trim();
    if (form.titleDirty) body.title = form.title;
  }
  if (form.kind !== "tickets" && form.after.length > 0) body.after = form.after;
  return body;
}
