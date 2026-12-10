import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LoadedKilnConfig } from "./config.js";
import { listValidJobs } from "./jobs.js";
import { packageRoot } from "./paths.js";
import { assertWorkflowName, workflowEntries } from "./workflow.js";

/** A name for a workflow of yours: lowercase letters, digits and hyphens, so it is safe as a file name. */
export const USER_WORKFLOW_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

const COPIED_FROM = /^# kiln: copied from ([A-Za-z0-9][A-Za-z0-9._-]*)[ \t]*(?:\r?\n|$)/;

/** A refusal the caller shows as is. `statusCode` is what `serve` answers with. */
export class WorkflowFileError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
  }
}

/** The workflow a file was copied from, read from its first line. */
export function copiedFromOf(text: string): string | undefined {
  return COPIED_FROM.exec(text)?.[1];
}

function overlayFile(config: LoadedKilnConfig, name: string): string {
  return join(config.overlay.workflowsDir, `${name}.yaml`);
}

function builtInNames(config: LoadedKilnConfig): Set<string> {
  return new Set(workflowEntries(config.overlay.workflowsDir).filter((entry) => entry.source === "built-in").map((entry) => entry.name));
}

/**
 * Copy a workflow into your folder under a new name. The first line records where it came from. A built-in or existing
 * name is refused, and so is anything outside the name pattern, so the file always lands inside the overlay folder.
 */
export function cloneWorkflow(config: LoadedKilnConfig, from: unknown, name: unknown): { name: string; copiedFrom: string } {
  if (typeof from !== "string" || typeof name !== "string") throw new WorkflowFileError("Give the workflow to copy and a new name.", 400);
  if (!USER_WORKFLOW_NAME.test(name)) {
    throw new WorkflowFileError("A new name uses lowercase letters, digits and hyphens, starts with a letter or digit, and is at most 40 characters.", 400);
  }
  if (builtInNames(config).has(name)) throw new WorkflowFileError(`${name} is a built-in workflow name. Pick another.`, 409);
  let source: string;
  try {
    source = assertWorkflowName(from, config.overlay.workflowsDir);
  } catch {
    throw new WorkflowFileError(`Unknown workflow ${from}.`, 404);
  }
  const target = overlayFile(config, name);
  mkdirSync(config.overlay.workflowsDir, { recursive: true });
  try {
    writeFileSync(target, `# kiln: copied from ${from}\n${readFileSync(source, "utf8")}`, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new WorkflowFileError(`You already have a workflow named ${name}.`, 409);
    throw error;
  }
  return { name, copiedFrom: from };
}

/** What still names a workflow: jobs, routes, and per-workflow sandbox settings. Empty means it can be deleted. */
export function workflowUses(config: LoadedKilnConfig, name: string): string[] {
  const uses: string[] = [];
  const jobs = listValidJobs(config).filter((job) => job.workflow === name).length;
  if (jobs > 0) uses.push(jobs === 1 ? "1 job" : `${jobs} jobs`);
  const routes = config.routes.filter((route) => route.workflow === name).length;
  if (routes > 0) uses.push(routes === 1 ? "1 route" : `${routes} routes`);
  if (config.workflowSandbox[name]) uses.push("a sandbox setting");
  return uses;
}

/** Delete a workflow of yours. A built-in cannot be deleted, and neither can one a job, route or setting still names. */
export function deleteWorkflow(config: LoadedKilnConfig, name: unknown): void {
  if (typeof name !== "string" || !USER_WORKFLOW_NAME.test(name)) throw new WorkflowFileError("Give the name of a workflow of yours.", 400);
  if (builtInNames(config).has(name)) throw new WorkflowFileError(`${name} is built in and cannot be deleted.`, 409);
  const file = overlayFile(config, name);
  if (!existsSync(file)) throw new WorkflowFileError(`You have no workflow named ${name}.`, 404);
  const uses = workflowUses(config, name);
  if (uses.length > 0) throw new WorkflowFileError(`${name} is still used by ${uses.join(", ")}.`, 409);
  unlinkSync(file);
}

/** A unified diff of a workflow of yours against the built-in it was copied from; empty when they match. */
export function workflowDiff(config: LoadedKilnConfig, name: string): Promise<{ copiedFrom: string; diff: string }> {
  const file = overlayFile(config, name);
  if (!USER_WORKFLOW_NAME.test(name) || !existsSync(file)) return Promise.reject(new WorkflowFileError(`You have no workflow named ${name}.`, 404));
  const copiedFrom = copiedFromOf(readFileSync(file, "utf8"));
  const original = copiedFrom ? join(packageRoot(), "workflows", `${copiedFrom}.yaml`) : "";
  if (!copiedFrom || !existsSync(original)) return Promise.reject(new WorkflowFileError(`${name} was not copied from a built-in workflow.`, 404));
  // Compare without the origin comment, so an untouched copy shows no difference.
  const scratch = mkdtempSync(join(tmpdir(), "kiln-wfdiff-"));
  const mine = join(scratch, "mine.yaml");
  writeFileSync(mine, readFileSync(file, "utf8").replace(COPIED_FROM, ""));
  return new Promise((resolve, reject) => {
    // `git diff --no-index` exits 1 when the files differ, which is the answer, not a failure.
    execFile("git", ["diff", "--no-index", "--no-color", "--", original, mine], { maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      rmSync(scratch, { recursive: true, force: true });
      const code = (error as { code?: number } | null)?.code;
      if (error && code !== 1) return reject(error);
      const at = stdout.indexOf("\n@@");
      resolve({ copiedFrom, diff: at < 0 ? "" : stdout.slice(at + 1) });
    });
  });
}
