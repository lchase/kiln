import { isMap, isScalar, isSeq, parseDocument, type Document, type Pair, type YAMLMap } from "yaml";

/** A change the step panel asks for. `null` removes the key, which for skills means every skill Kiln has. */
export type StepChange = { model: string | null } | { skills: string[] | null };

export class StepEditError extends Error {}

const WORD = /^[A-Za-z0-9][A-Za-z0-9._:/\-[\]]{0,79}$/;
const SKILL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const MAX_SKILLS = 50;

/** The step with this id, wherever it sits: the top level, a loop body or a map body. */
function findStep(node: unknown, id: string): YAMLMap | undefined {
  if (isSeq(node)) {
    for (const item of node.items) {
      const found = findStep(item, id);
      if (found) return found;
    }
    return undefined;
  }
  if (!isMap(node)) return undefined;
  if (node.get("id") === id) return node;
  for (const key of ["loop", "map"]) {
    const inner = node.get(key);
    if (isMap(inner)) {
      const found = findStep(inner.get("body"), id);
      if (found) return found;
    }
  }
  return undefined;
}

function agentOf(doc: Document, step: string): YAMLMap {
  const found = findStep(doc.get("steps"), step);
  if (!found) throw new StepEditError(`There is no step ${step}.`);
  const agent = found.get("agent");
  if (!isMap(agent)) throw new StepEditError(`${step} is not an agent step, so it has no model or skills.`);
  return agent;
}

/** Where the pair's value sits in the text, when it can be rewritten in place. */
function valueSpan(pair: Pair, text: string): [number, number] | undefined {
  const value = pair.value;
  if (!isScalar(value) && !(isSeq(value) && value.flow)) return undefined;
  const range = value.range;
  return range ? [range[0], text.slice(range[0], range[1]).trimEnd().length + range[0]] : undefined;
}

/** The whole line(s) a pair sits on, when it starts its line. A pair inside `{ ... }` has no line of its own. */
function lineOf(pair: Pair, text: string): [number, number] | undefined {
  const key = pair.key as { range?: [number, number, number] };
  const value = pair.value as { range?: [number, number, number] } | null;
  if (!key.range) return undefined;
  const start = text.lastIndexOf("\n", key.range[0] - 1) + 1;
  if (text.slice(start, key.range[0]).trim() !== "") return undefined;
  const from = value?.range ? value.range[1] : key.range[1];
  const end = text.indexOf("\n", from);
  return [start, end === -1 ? text.length : end + 1];
}

/**
 * The text with one step's model or skills changed, nothing else touched: comments, order and spacing stay.
 * The change is spliced in at the position yak's parser reports, because writing the whole document back would
 * reflow every list. The result is only text. Yak still has to accept it before it can be saved.
 */
export function editStep(text: string, step: string, change: StepChange): string {
  const doc = parseDocument(text);
  if (doc.errors.length > 0) throw new StepEditError("Fix the YAML errors first, then change the step.");
  const agent = agentOf(doc, step);
  const [key, value] = "model" in change ? (["model", change.model] as const) : (["skills", change.skills] as const);
  if (typeof value === "string" && !WORD.test(value)) throw new StepEditError("A model is a name like opus or sonnet.");
  if (Array.isArray(value) && (value.length > MAX_SKILLS || !value.every((skill) => SKILL.test(skill)))) {
    throw new StepEditError("Skills are names like tdd, separated by commas.");
  }
  const rendered = value === null ? null : typeof value === "string" ? value : `[${[...new Set(value)].join(", ")}]`;
  const pair = agent.items.find((item) => isScalar(item.key) && item.key.value === key);
  if (pair && rendered !== null) {
    const span = valueSpan(pair, text);
    if (span) return text.slice(0, span[0]) + rendered + text.slice(span[1]);
  }
  let out = text;
  if (pair) {
    const line = lineOf(pair, text);
    if (!line) throw new StepEditError(`${step} writes its agent on one line. Edit it in the YAML.`);
    out = text.slice(0, line[0]) + text.slice(line[1]);
    if (rendered === null) return out;
  }
  if (rendered === null) return out;
  // A key the step did not have yet goes on its own line, above the agent's first key, at that key's indent.
  const first = agent.items[0];
  const firstKey = first && (first.key as { range?: [number, number, number] }).range;
  const at = firstKey ? lineStartOf(text, firstKey[0]) : undefined;
  if (at === undefined || text.slice(at, firstKey![0]).trim() !== "") throw new StepEditError(`${step} writes its agent on one line. Edit it in the YAML.`);
  const indent = text.slice(at, firstKey![0]);
  const insertAt = pair ? lineOf(pair, text)![0] : at;
  return out.slice(0, insertAt) + `${indent}${key}: ${rendered}\n` + out.slice(insertAt);
}

const lineStartOf = (text: string, index: number): number => text.lastIndexOf("\n", index - 1) + 1;

/** Reads a `{ model } | { skills }` request body into a change, or says what is wrong. */
export function stepChangeOf(body: Record<string, unknown>): { step: string; change: StepChange } {
  const step = body.step;
  if (typeof step !== "string" || step === "") throw new StepEditError("Name the step.");
  if ("model" in body) {
    if (body.model !== null && typeof body.model !== "string") throw new StepEditError("A model is a name like opus.");
    return { step, change: { model: body.model } };
  }
  if ("skills" in body) {
    const skills = body.skills;
    if (skills !== null && !(Array.isArray(skills) && skills.every((s) => typeof s === "string"))) throw new StepEditError("Skills are a list of names.");
    return { step, change: { skills } };
  }
  throw new StepEditError("Send a model or skills.");
}
