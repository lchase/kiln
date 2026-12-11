import { StepEditError, editStep, stepChangeOf } from "./workflow-edit.js";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LoadedKilnConfig } from "./config.js";
import { listValidJobs } from "./jobs.js";
import { packageRoot } from "./paths.js";
import { assertWorkflowName, workflowEntries } from "./workflow.js";
import { checkWorkflowText, workflowView, type WorkflowViewDeps, type WorkflowViewEntry } from "./workflow-view.js";

/** A name for a workflow of yours: lowercase letters, digits and hyphens, so it is safe as a file name. */
export const USER_WORKFLOW_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** The comment Copy to edit writes. It stays valid anywhere in the file, since an edit may add lines above it. */
const COPIED_FROM = /^# kiln: copied from ([A-Za-z0-9][A-Za-z0-9._-]*)[ \t]*(?:\r?\n|$)/m;

/** A refusal the caller shows as is. `statusCode` is what `serve` answers with. */
export class WorkflowFileError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
  }
}

/** The workflow a file was copied from, read from the comment Copy to edit wrote. */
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
  if (Object.hasOwn(config.workflowSandbox, name)) uses.push("a sandbox setting");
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
    // Run outside any repo with no user git config, and with no external diff or textconv, so only git's own diff runs.
    const env = { ...process.env, HOME: scratch, XDG_CONFIG_HOME: scratch, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
    const args = ["diff", "--no-index", "--no-color", "--no-ext-diff", "--no-textconv", "--", original, mine];
    execFile("git", args, { cwd: scratch, env, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      rmSync(scratch, { recursive: true, force: true });
      const code = (error as { code?: number } | null)?.code;
      if (error && code !== 1) return reject(error);
      const at = stdout.indexOf("\n@@");
      resolve({ copiedFrom, diff: at < 0 ? "" : stdout.slice(at + 1) });
    });
  });
}

/** The most workflow text the editor reads or writes. The shipped `feature` workflow is about 14 KB, and `serve` reads request bodies up to 64 KB. */
export const MAX_WORKFLOW_BYTES = 48 * 1024;

const hashOf = (text: string): string => createHash("sha256").update(text).digest("hex");

function ownFile(config: LoadedKilnConfig, name: unknown): string {
  if (typeof name !== "string" || !USER_WORKFLOW_NAME.test(name)) throw new WorkflowFileError("Give the name of a workflow of yours.", 400);
  if (builtInNames(config).has(name)) throw new WorkflowFileError(`${name} is built in and read only. Copy it to edit.`, 409);
  const file = overlayFile(config, name);
  if (!existsSync(file)) throw new WorkflowFileError(`You have no workflow named ${name}.`, 404);
  return file;
}

/** The text of a workflow of yours, with the hash a save sends back to prove nothing changed in between. */
export function readWorkflowSource(config: LoadedKilnConfig, name: unknown): { text: string; base: string; copiedFrom?: string } {
  const text = readFileSync(ownFile(config, name), "utf8");
  const copiedFrom = copiedFromOf(text);
  return { text, base: hashOf(text), ...(copiedFrom ? { copiedFrom } : {}) };
}

/** Steps Kiln leans on. Losing one that the workflow was copied with is worth a warning, not a refusal. */
const EXPECTED_STEPS = ["verify", "evidence", "approver", "approve", "land"];
const originSteps = new Map<string, Promise<string[]>>();

function stepsOfBuiltIn(config: LoadedKilnConfig, name: string, deps: WorkflowViewDeps): Promise<string[]> {
  const known = originSteps.get(name);
  if (known) return known;
  // A built-in does not change while Kiln runs, so each is read once.
  const read = workflowView(config, name, deps).then((entry) => entry.view?.nodes.map((node) => node.id) ?? []);
  originSteps.set(name, read);
  return read;
}

export interface WorkflowCheck {
  /** The steps, loops and edges to draw, when yak accepts the text. */
  view?: NonNullable<WorkflowViewEntry["view"]>;
  /** Why yak refuses the text. */
  error?: string;
  /** Things to look at that do not stop a save. */
  warnings: string[];
}

function sizeProblem(text: unknown): string | undefined {
  if (typeof text !== "string") return "Send the workflow text.";
  if (Buffer.byteLength(text) > MAX_WORKFLOW_BYTES) return `A workflow is at most ${MAX_WORKFLOW_BYTES / 1024} KiB.`;
  return undefined;
}

/** The text with one step's model or skills changed. Writes nothing: the editor holds the text until it is saved. */
export function editWorkflowStep(config: LoadedKilnConfig, name: unknown, text: unknown, body: Record<string, unknown>): { text: string } {
  ownFile(config, name);
  const problem = sizeProblem(text);
  if (problem || typeof text !== "string") throw new WorkflowFileError(problem ?? "Send the workflow text.", 400);
  try {
    const { step, change } = stepChangeOf(body);
    return { text: editStep(text, step, change) };
  } catch (error) {
    if (error instanceof StepEditError) throw new WorkflowFileError(error.message, 400);
    throw error;
  }
}

/** Run yak over text that is not saved. Writes nothing. */
export async function checkWorkflow(config: LoadedKilnConfig, name: unknown, text: unknown, deps: WorkflowViewDeps = {}): Promise<WorkflowCheck> {
  const file = ownFile(config, name);
  const problem = sizeProblem(text);
  if (problem || typeof text !== "string") throw new WorkflowFileError(problem ?? "Send the workflow text.", 400);
  const entry = await checkWorkflowText(config, name as string, text, deps);
  if (entry.error || !entry.view) return { ...(entry.error ? { error: entry.error } : { error: "yak drew no steps." }), warnings: [] };
  const warnings: string[] = [];
  const copiedFrom = copiedFromOf(readFileSync(file, "utf8"));
  if (copiedFrom && builtInNames(config).has(copiedFrom)) {
    const now = new Set(entry.view.nodes.map((node) => node.id));
    for (const step of await stepsOfBuiltIn(config, copiedFrom, deps)) {
      if (EXPECTED_STEPS.includes(step) && !now.has(step)) warnings.push(`${step} is in ${copiedFrom} but not here. Kiln may rely on it.`);
    }
  }
  return { view: entry.view, warnings };
}

/**
 * Save new text over a workflow of yours. yak must accept it, and the file must still be what the editor opened (the
 * `base` hash): a change made on disk since then is refused, never overwritten. The write goes to a side file and is
 * renamed into place, so a reader never sees half a file.
 */
export async function saveWorkflow(
  config: LoadedKilnConfig,
  name: unknown,
  text: unknown,
  base: unknown,
  deps: WorkflowViewDeps = {},
): Promise<{ base: string; warnings: string[] }> {
  const file = ownFile(config, name);
  const problem = sizeProblem(text);
  if (problem || typeof text !== "string") throw new WorkflowFileError(problem ?? "Send the workflow text.", 400);
  if (typeof base !== "string") throw new WorkflowFileError("Send the base hash the editor opened with.", 400);
  const checked = await checkWorkflow(config, name, text, deps);
  if (checked.error) throw new WorkflowFileError(checked.error, 422);
  if (hashOf(readFileSync(file, "utf8")) !== base) {
    throw new WorkflowFileError("This workflow changed on disk since you opened it. Reload it before saving.", 409);
  }
  const side = join(config.overlay.workflowsDir, `.${name as string}.${randomBytes(4).toString("hex")}.tmp`);
  try {
    writeFileSync(side, text, { flag: "wx" });
    renameSync(side, file);
  } catch (error) {
    rmSync(side, { force: true });
    throw error;
  }
  return { base: hashOf(text), warnings: checked.warnings };
}
