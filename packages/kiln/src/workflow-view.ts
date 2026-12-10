import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import type { LoadedKilnConfig } from "./config.js";
import { overlayMaterialize } from "./driver.js";
import { jobBasename } from "./paths.js";
import { groupsFromPlan } from "./phase-groups.js";
import { yakCliPath } from "./report.js";
import {
  leafStepIds,
  materializeWorkflow,
  workflowEntries,
  type ComposedPrompt,
  type WorkflowEntry,
} from "./workflow.js";

/**
 * The data a Workflows page draws: one node per step, the `needs` to `produces` edges, and the loops, maps and
 * parallel groups around them. It comes from `yak inspect` on the workflow rendered the way a launch renders it, so
 * it shows what actually runs. No absolute path is copied out: prompt files are named by their `prompts/...` path.
 */

/** Test seam. `yakCli` defaults to the installed `@lchase/yak` bin. */
export interface WorkflowViewDeps {
  yakCli?: string;
}

export type NodePrompt =
  | { preambleRel: string; preamble: string; factoryRel: string | null; factory: string | null }
  | { inline: string }
  | { file: string };

export interface WorkflowNode {
  id: string;
  kind: string;
  model: string | null;
  needs: string[];
  produces: string | null;
  /** Agent tools as listed. Null when the step does not list them, or is not an agent. */
  tools: string[] | null;
  /** "all" when an agent step does not name `skills`. Null for a step that is not an agent. */
  skills: "all" | string[] | null;
  /** Keys of an inline output schema's `properties`. Empty for a named schema or no schema. */
  schemaFields: string[];
  schemaName?: string;
  prompt: NodePrompt | null;
  /** The loop or map this step sits in, or null at the top level. */
  container: string | null;
}

export interface WorkflowEdge {
  from: string;
  to: string;
  artifact: string;
  /** The producer runs later in the same loop: this is the previous round's output. */
  previousRound?: true;
}

export type WorkflowContainer =
  | { kind: "loop"; id: string; until: string; maxIterations: number | null; steps: string[] }
  | { kind: "map"; id: string; over: string; steps: string[] }
  | { kind: "parallel"; id: string; steps: string[]; parent: string | null };

export interface WorkflowViewModel {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  containers: WorkflowContainer[];
}

export interface WorkflowViewEntry extends WorkflowEntry {
  view?: WorkflowViewModel;
}

const YAK_TIMEOUT_MS = 20_000;
const YAK_MAX_OUTPUT = 8 * 1024 * 1024;
const NO_INSPECT =
  "The installed yak has no `inspect` command. Update @lchase/yak to a version with `yak inspect` and `yak validate`.";

/** Every workflow, each with its view model or its error. One bad workflow never rejects the list. */
export async function listWorkflowViews(
  config: LoadedKilnConfig,
  deps: WorkflowViewDeps = {},
): Promise<WorkflowViewEntry[]> {
  const entries = workflowEntries(config.overlay.workflowsDir);
  const settled = await Promise.allSettled(
    entries.map((entry) => (entry.error ? Promise.resolve(entry) : viewEntry(config, entry, deps))),
  );
  return settled.map((result, index) => {
    const entry = entries[index] as WorkflowEntry;
    if (result.status === "fulfilled") return result.value;
    return { name: entry.name, source: entry.source, error: scrub(messageOf(result.reason), config, entry.name) };
  });
}

/**
 * One workflow's entry. A name used by both a shipped and a local file returns the local file's error entry, the same
 * refusal a launch gives. An unknown name is an error entry too; callers that need a 404 check the list first.
 */
export async function workflowView(
  config: LoadedKilnConfig,
  name: string,
  deps: WorkflowViewDeps = {},
): Promise<WorkflowViewEntry> {
  const matches = workflowEntries(config.overlay.workflowsDir).filter((entry) => entry.name === name);
  const entry = matches.find((item) => item.error) ?? matches[0];
  if (!entry) return { name, source: "user", error: `Unknown workflow ${name}.` };
  if (entry.error) return entry;
  try {
    return await viewEntry(config, entry, deps);
  } catch (error) {
    return { name, source: entry.source, error: scrub(messageOf(error), config, name) };
  }
}

/** Draw text that is not saved yet: a scratch folder stands in for the overlay, so nothing in the overlay changes. */
interface EditSource {
  workflowsDir: string;
  renderId: string;
}

async function viewEntry(
  config: LoadedKilnConfig,
  entry: WorkflowEntry,
  deps: WorkflowViewDeps,
  edit?: EditSource,
): Promise<WorkflowViewEntry> {
  const { name, source } = entry;
  const fail = (message: string): WorkflowViewEntry => ({ name, source, error: scrub(message, config, name) });

  const prompts = new Map<string, ComposedPrompt>();
  const options = overlayMaterialize(config);
  // A shipped entry renders the shipped file, even when a local file reuses its name.
  if (source === "built-in") delete options.workflowsDir;
  if (edit) options.workflowsDir = edit.workflowsDir;
  let rendered: string;
  try {
    rendered = materializeWorkflow(viewsDir(config), edit?.renderId ?? name, name, {
      ...options,
      onPrompt: (path, parts) => prompts.set(path, parts),
    });
  } catch (error) {
    return fail(messageOf(error));
  }

  let yakCli: string;
  try {
    yakCli = deps.yakCli ?? yakCliPath();
  } catch {
    return fail(NO_INSPECT);
  }
  if (!existsSync(yakCli)) return fail(NO_INSPECT);

  const inspected = await runYak(yakCli, ["inspect", rendered], config.kilnDir);
  if (inspected.error) return fail(inspected.error);
  let workflow: unknown;
  try {
    workflow = (JSON.parse(inspected.stdout) as { workflow?: unknown }).workflow;
  } catch {
    return fail("yak inspect printed output that is not JSON.");
  }
  if (!isRecord(workflow) || !Array.isArray(workflow.steps)) return fail("yak inspect printed no workflow steps.");

  const view = buildView(workflow.steps, prompts);
  const validated = await runYak(yakCli, ["validate", "--isolation", "worktree", rendered], config.kilnDir);
  if (validated.error) return { name, source, error: scrub(validated.error, config, name), view };
  return { name, source, view };
}

/**
 * What yak makes of workflow text that is not saved: the steps it would draw, or the reason it would be refused. The
 * text is written to a scratch folder and removed again. `name` must be a workflow of yours, not a built-in name.
 */
export async function checkWorkflowText(
  config: LoadedKilnConfig,
  name: string,
  text: string,
  deps: WorkflowViewDeps = {},
): Promise<WorkflowViewEntry> {
  const dir = mkdtempSync(join(tmpdir(), "kiln-wfedit-"));
  // Each check renders to its own folder: two checks of one workflow at once must not read each other's text.
  const renderId = `edit-${name}-${randomBytes(4).toString("hex")}`;
  try {
    writeFileSync(join(dir, `${name}.yaml`), text);
    return await viewEntry(config, { name, source: "user" }, deps, { workflowsDir: dir, renderId });
  } catch (error) {
    return { name, source: "user", error: scrub(messageOf(error), config, name) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(join(viewsDir(config), "rendered", jobBasename(renderId)), { recursive: true, force: true });
  }
}

function viewsDir(config: LoadedKilnConfig): string {
  return join(config.kilnDir, "views");
}

/** Turn a normalized `workflow.steps` array into nodes, edges and containers. Exported for tests. */
export function buildView(steps: unknown[], prompts: ReadonlyMap<string, ComposedPrompt>): WorkflowViewModel {
  const nodes: WorkflowNode[] = [];
  const containers: WorkflowContainer[] = [];
  /** Loop id for every leaf inside a loop, at any depth. Used for previous-round edges. */
  const loopOf = new Map<string, string>();
  /** Artifact name to the step or container that makes it. */
  const producers = new Map<string, string>();

  const walk = (list: unknown[], container: string | null, loop: string | null): void => {
    for (const step of list) {
      if (!isRecord(step) || typeof step.id !== "string" || step.id.length === 0) continue;
      if (typeof step.produces === "string" && !producers.has(step.produces)) producers.set(step.produces, step.id);
      if (step.kind === "loop") {
        const body = Array.isArray(step.body) ? step.body : [];
        const budget = isRecord(step.budget) ? step.budget : {};
        containers.push({
          kind: "loop",
          id: step.id,
          until: exprText(step.until),
          maxIterations: typeof budget.maxIterations === "number" ? budget.maxIterations : null,
          steps: leafStepIds(body),
        });
        walk(body, step.id, step.id);
        continue;
      }
      if (step.kind === "map") {
        const inner = isRecord(step.step) ? [step.step] : [];
        containers.push({
          kind: "map",
          id: step.id,
          over: typeof step.over === "string" ? step.over : "",
          steps: leafStepIds(inner),
        });
        walk(inner, step.id, loop);
        continue;
      }
      nodes.push(nodeOf(step, step.id, container, prompts));
      if (loop) loopOf.set(step.id, loop);
    }
  };
  walk(steps, null, null);

  const order = new Map(nodes.map((node, index) => [node.id, index]));
  const ids = new Set([...order.keys(), ...containers.map((container) => container.id)]);
  const edges: WorkflowEdge[] = [];
  for (const node of nodes) {
    for (const need of node.needs) {
      if (need === "input") {
        edges.push({ from: "input", to: node.id, artifact: need });
        continue;
      }
      const from = producers.get(need) ?? (ids.has(need) ? need : undefined);
      if (!from) continue;
      const edge: WorkflowEdge = { from, to: node.id, artifact: need };
      const sameLoop = loopOf.get(from) !== undefined && loopOf.get(from) === loopOf.get(node.id);
      if (sameLoop && (order.get(from) ?? -1) > (order.get(node.id) ?? -1)) edge.previousRound = true;
      edges.push(edge);
    }
  }

  const containerOf = new Map(nodes.map((node) => [node.id, node.container]));
  groupsFromPlan(steps)
    .filter((group) => group.length > 1)
    .forEach((group, index) => {
      containers.push({
        kind: "parallel",
        id: `parallel-${index + 1}`,
        steps: group,
        parent: containerOf.get(group[0] ?? "") ?? null,
      });
    });

  return { nodes, edges, containers };
}

function nodeOf(
  step: Record<string, unknown>,
  id: string,
  container: string | null,
  prompts: ReadonlyMap<string, ComposedPrompt>,
): WorkflowNode {
  const agent = step.kind === "agent";
  const node: WorkflowNode = {
    id,
    kind: typeof step.kind === "string" ? step.kind : "unknown",
    model: typeof step.model === "string" ? step.model : null,
    needs: strings(step.needs) ?? [],
    produces: typeof step.produces === "string" ? step.produces : null,
    tools: agent ? strings(step.tools) : null,
    skills: agent ? (strings(step.skills) ?? "all") : null,
    schemaFields: [],
    prompt: agent ? promptOf(step.prompt, prompts) : null,
    container,
  };
  if (typeof step.schema === "string") node.schemaName = step.schema;
  else if (isRecord(step.schema) && isRecord(step.schema.inline) && isRecord(step.schema.inline.properties)) {
    node.schemaFields = Object.keys(step.schema.inline.properties);
  }
  return node;
}

function promptOf(prompt: unknown, prompts: ReadonlyMap<string, ComposedPrompt>): NodePrompt | null {
  if (!isRecord(prompt)) return null;
  if (typeof prompt.inline === "string") return { inline: prompt.inline };
  if (typeof prompt.file !== "string") return null;
  const parts = prompts.get(prompt.file);
  if (parts) {
    return {
      preambleRel: parts.preambleRel,
      preamble: parts.preamble,
      factoryRel: parts.factoryRel ?? null,
      factory: parts.factory ?? null,
    };
  }
  // A prompt file Kiln did not render: name it without its absolute location.
  const file = prompt.file;
  return { file: file.startsWith("/") ? (file.split("/").pop() ?? "") : file };
}

function exprText(expr: unknown): string {
  if (typeof expr === "string") return expr;
  if (isRecord(expr) && typeof expr.fn === "string") return expr.fn;
  return "";
}

function strings(value: unknown): string[] | null {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface YakResult {
  stdout: string;
  /** Set when yak did not exit 0: a readable reason, not yet scrubbed. */
  error?: string;
}

/** Spawn yak the way Kiln does, without blocking the event loop. */
function runYak(yakCli: string, args: string[], cwd: string): Promise<YakResult> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [yakCli, ...args],
      { cwd, timeout: YAK_TIMEOUT_MS, maxBuffer: YAK_MAX_OUTPUT, encoding: "utf8" },
      (error, stdout, stderr) => {
        if (!error) {
          done({ stdout });
          return;
        }
        const command = args[0] ?? "";
        if (/unknown command ['"]?(?:inspect|validate)\b/.test(stderr)) {
          done({ stdout, error: NO_INSPECT });
          return;
        }
        const failure = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null };
        if (failure.code === "ENOENT") {
          done({ stdout, error: NO_INSPECT });
          return;
        }
        if (failure.killed || failure.signal) {
          done({ stdout, error: `yak ${command} did not finish within ${YAK_TIMEOUT_MS / 1000}s.` });
          return;
        }
        if (failure.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
          done({ stdout, error: `yak ${command} printed more output than Kiln reads.` });
          return;
        }
        const text = stderr.trim();
        done({ stdout, error: text.length > 0 ? text : `yak ${command} failed: ${error.message}` });
      },
    );
  });
}

const ABSOLUTE_PATH = /(?<![\w.~<>-])\/[^\s'"`(),;:]+/g;

/**
 * Error text safe to send to the browser. A path in the views dir becomes `<name>.yaml`, a path in the Kiln dir becomes
 * `<kiln>/...` relative text, and any other absolute path becomes `<path>`.
 */
export function scrub(text: string, config: Pick<LoadedKilnConfig, "kilnDir">, name: string): string {
  const views = resolve(config.kilnDir, "views");
  const kiln = resolve(config.kilnDir);
  return text.replace(ABSOLUTE_PATH, (path) => {
    if (path === views || path.startsWith(views + sep)) return `${name}.yaml`;
    if (path === kiln) return "<kiln>";
    if (path.startsWith(kiln + sep)) return `<kiln>/${path.slice(kiln.length + 1)}`;
    return "<path>";
  });
}
