import { readFileSync } from "node:fs";
import { markdownToAdf } from "./adf.js";
import type { LoadedKilnConfig } from "./config.js";
import { appendEvent, eventsForJob } from "./events.js";
import { existingFindingsPath, readFindingsMarkdown } from "./findings.js";
import {
  authorizationHeader,
  jiraErrorDetail,
  redactSecrets,
  resolveJiraCredentials,
  type JiraCredentials,
} from "./intake/jira.js";
import { listValidJobs } from "./jobs.js";
import { redact } from "./redact.js";

/**
 * Jira refuses a comment over 32,767 characters. The comment is the readable copy, so
 * it stays under that, counted on the serialized ADF (about twice the markdown), and
 * the attachment carries the whole document.
 */
const COMMENT_JSON_MAX = 30_000;

type Part = "comment" | "attachment";

export interface PostResultOptions {
  /** Run that produced the findings. Set by the workflow step, absent on a manual retry. */
  runId?: string;
  /** Checkout that holds `.runs/<runId>`. */
  checkout?: string;
  /** Tests pass a stub. The CLI uses the global fetch. */
  fetch?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

/**
 * Write an approved job's findings back to the Jira issue it came from: one formatted
 * comment, and the markdown file attached. Each part is recorded when it lands, so a
 * second call posts only what is missing. A job that did not come from Jira posts nothing.
 * Kiln holds the Jira credentials. The agent never sees them.
 */
export async function postResultToJira(
  config: LoadedKilnConfig,
  jobId: string,
  options: PostResultOptions = {},
): Promise<string> {
  const job = listValidJobs(config).find((candidate) => candidate.id === jobId);
  if (!job) throw new Error(`No job ${jobId}.`);
  if (job.source?.kind !== "jira") return `Job ${jobId} did not come from Jira. Nothing to post.\n`;
  const issue = job.source.ref;
  const runId = options.runId ?? null;
  const fail = (part: Part | "setup", detail: string): never => {
    const clipped = detail.trim().split("\n")[0]?.slice(0, 300) || "The post failed.";
    appendEvent(config.kilnDir, {
      job_id: jobId,
      run_id: runId,
      event: "jira.failed",
      step: "post-result",
      properties: { issue, part, detail: clipped },
    });
    throw new Error(`Could not post to ${issue} (${part}). ${clipped}`);
  };

  const markdown = findingsFor(config, jobId, options);
  if (!markdown) return fail("setup", "The findings are missing. Approve the job first.");
  let credentials: JiraCredentials;
  try {
    credentials = resolveJiraCredentials(config, options.env ?? process.env);
  } catch (error) {
    return fail("setup", error instanceof Error ? error.message : String(error));
  }

  const posted = new Set(
    eventsForJob(config.kilnDir, jobId, { warn: () => {} })
      .filter(
        (event) =>
          event.event === "jira.posted" && event.properties.issue === issue && (runId === null || event.run_id === runId),
      )
      .map((event) => (event.event === "jira.posted" ? event.properties.part : "")),
  );
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const send = async (part: Part, url: string, init: RequestInit): Promise<string | undefined> => {
    let response: Response;
    try {
      response = await fetchImpl(url, { ...init, method: "POST" });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return fail(part, redactSecrets(`Could not reach Jira: ${message}`, credentials));
    }
    const body = redactSecrets(await response.text().catch(() => ""), credentials);
    if (!response.ok) {
      const hint = response.status === 401 || response.status === 403 ? " Check the token can comment and attach." : "";
      return fail(part, `Jira returned HTTP ${response.status}${hint} ${jiraErrorDetail(body)}`);
    }
    appendEvent(config.kilnDir, {
      job_id: jobId,
      run_id: runId,
      event: "jira.posted",
      step: "post-result",
      properties: { issue, part, ...idOf(body), once: `jira.posted:${issue}:${part}` },
    });
    return idOf(body).id;
  };

  const safe = redactSecrets(redact(markdown), credentials);
  const name = `${issue}-findings.md`;
  const base = `${credentials.baseUrl}/rest/api/3/issue/${encodeURIComponent(issue)}`;
  const auth = authorizationHeader(credentials);
  const done: string[] = [];

  if (!posted.has("comment")) {
    await send("comment", `${base}/comment`, {
      headers: { Authorization: auth, Accept: "application/json", "Content-Type": "application/json" },
      body: commentJson(safe, name),
    });
    done.push("comment");
  }
  if (!posted.has("attachment")) {
    const form = new FormData();
    form.append("file", new Blob([safe.endsWith("\n") ? safe : `${safe}\n`], { type: "text/markdown" }), name);
    await send("attachment", `${base}/attachments`, {
      headers: { Authorization: auth, Accept: "application/json", "X-Atlassian-Token": "no-check" },
      body: form,
    });
    done.push("attachment");
  }
  return done.length > 0 ? `Posted the ${done.join(" and ")} to ${issue}.\n` : `Already posted to ${issue}.\n`;
}

/** The run's artifact when the step names it, else the stored findings file. */
function findingsFor(config: LoadedKilnConfig, jobId: string, options: PostResultOptions): string | undefined {
  if (options.checkout && options.runId) {
    const fromRun = readFindingsMarkdown(options.checkout, options.runId);
    if (fromRun) return fromRun;
  }
  const file = existingFindingsPath(config.kilnDir, jobId);
  return file ? readFileSync(file, "utf8").trim() || undefined : undefined;
}

/** The request body. A document too big for one comment is trimmed until its ADF fits. */
function commentJson(markdown: string, attachmentName: string): string {
  let max = markdown.length;
  for (;;) {
    const json = JSON.stringify({ body: markdownToAdf(trimmed(markdown, attachmentName, max)) });
    if (json.length <= COMMENT_JSON_MAX || max < 1_000) return json;
    max = Math.floor(Math.min(max, markdown.length) * 0.75);
  }
}

/** Cut at a paragraph break, so the comment never ends inside a list, table, or code fence. */
function trimmed(markdown: string, attachmentName: string, max: number): string {
  if (markdown.length <= max) return markdown;
  const cut = markdown.lastIndexOf("\n\n", max);
  const head = markdown.slice(0, cut > 0 ? cut : max);
  const fences = head.split("\n").filter((line) => line.trimStart().startsWith("```")).length;
  return `${head}${fences % 2 === 1 ? "\n```" : ""}\n\n_Trimmed for Jira's size limit. The full document is attached as ${attachmentName}._`;
}

/** Jira answers a comment with an object and an attachment with a list. Both carry an id. */
function idOf(body: string): { id?: string } {
  try {
    const parsed: unknown = JSON.parse(body);
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    const id = typeof first === "object" && first !== null ? (first as { id?: unknown }).id : undefined;
    return typeof id === "string" && id ? { id } : {};
  } catch {
    return {};
  }
}
