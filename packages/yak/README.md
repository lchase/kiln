<p align="center">
  <img src="docs-site/static/img/yak-mascot.png" alt="yak mascot" width="320" />
</p>

# yak

An agentic workflow engine. *It shaves the yak so you don't.*

Reads a YAML DAG, runs steps (shell commands, pure transforms, coding-agent
invocations, human gates), and journals everything to disk so runs resume
exactly where they stopped.

## Install

```bash
npm install -g @lchase/yak
```

## Quickstart

```bash
yak run path/to/workflow.yaml
```

See `docs-site/docs/quickstart.md` (free, no API key, uses a mock adapter)
and `docs-site/docs/tutorial.md` (a real run that finds and fixes an actual
bug) for a guided walkthrough — also live at
[lchase.github.io/yak/docs/tutorial](https://lchase.github.io/yak/docs/tutorial).

## Use from another program

`@lchase/yak` can be imported to start, follow, resume and cancel runs.
Each run is its own process and keeps going if the program that started it
exits.

```ts
import { createRunId, followRun, startRun } from '@lchase/yak'

const cwd = '/path/to/repo'
const runId = createRunId() // save it before starting: the same id never runs twice
const run = await startRun({ cwd, runId, workflow: 'workflow.yaml', isolation: 'worktree' })

for await (const { event, position } of followRun(run, { until: run.exited })) {
  // handle the event and save `position` together
}
```

`followRun` delivers every past event, then new ones as they are written.
After a restart, pass the saved position as `after` to continue with the
next event. It ends when the run finishes or suspends at a gate. To go on
from a gate, call `writeAnswer`, then `resumeRun`, then follow again.

Pass `runsDir` to keep runs, logs and cache out of `cwd`, for example when
`cwd` is a git worktree. Every call about that run needs the same value.

## Capabilities

- **Step kinds:** `command` (streamed shell exec, capture stdout/stderr/
  exitCode, optional `idleTimeoutMs` — SIGTERM then SIGKILL after a grace
  period), `transform` (named pure function from `.yak/transforms.ts`),
  `agent` (prompt from `{ file }`/`{ inline }`, Zod schema validation via
  `.yak/schemas.ts`, schema repair loop with retries), `loop` (bounded by
  `maxIterations`, plus a no-progress exhaustion check), `map`
  (concurrency cap, per-item failure policy, optional
  `isolation: 'worktree'`), and `gate` (human decision point,
  schema-validated answer, optional `skipIf`).
- **Suspend/resume:** a `gate` or an exhausted budget suspends the run
  rather than failing it. `yak pending` lists every run across the repo
  awaiting a human answer; `yak resume <run-id>` replays and continues;
  `--interactive` prompts through open gates inline instead of exiting to
  resume later. `yak cancel <run-id>` terminates a live run's process tree
  and journals a clean `failed`/`cancelled` terminal state, so any
  out-of-process supervisor has a supported kill.
- **Worktree isolation:** `yak run --isolation worktree` runs the whole
  workflow inside a fresh git worktree forked from `HEAD`. `--from <ref>`
  forks that worktree from another commit (`origin/main`, a branch, a
  SHA) without moving the checkout; the ref is resolved once and resume
  reuses that commit. `map` steps can additionally isolate each item
  into its own sibling worktree forked from the run worktree.
- **Introspection:** `yak graph <workflow>` emits a workflow's DAG as
  Mermaid; `yak watch [<run-id>]` live-tails a run's step statuses in a
  terminal UI; `yak artifacts [<run-id>]` lists a `map` step's per-item
  artifact files; `yak status [<run-id>]` reports per-step state
  (`completed`/`cached`/`stale`/`failed`/`pending`).
  `yak validate <workflow> [--isolation worktree|none]` runs the same
  load-time checks `yak run` runs, without running anything: it prints
  nothing and exits 0 when the workflow is valid, otherwise it writes
  yak's error message, unchanged, to stderr and exits 1. Pass the same
  `--isolation` you will run with, since some checks depend on it.
  `yak inspect <workflow>` prints `{ "workflow": ..., "knownTools": [...] }`
  as JSON to stdout: `workflow` is the normalized workflow (the shape a
  run writes to `workflow.json`) and `knownTools` is the list of agent
  tool names the validator accepts. Like `yak graph`, it skips validation,
  so a workflow that fails `yak validate` still inspects; a file that
  cannot be parsed exits 1 with the error on stderr.
- **Caching:** content-addressed — re-runs only what a workflow or
  artifact change actually invalidates, everything else is reused from a
  prior run.
- **Journal:** append-only event log of every step's lifecycle is the
  only durable state — no database.
- **Adapters:** `mock` (fixture-driven, deterministic, free) and
  `claude-code` (real, wraps `@anthropic-ai/claude-agent-sdk`, also works
  against any Anthropic-compatible local model server via
  `ANTHROPIC_BASE_URL`). Selected with `yak run --adapter mock|claude-code`.
- **Skill directories:** an agent step may set `skillDirs` to absolute host
  directories of Claude Code skills (`<name>/SKILL.md`). The claude-code
  adapter offers them to the Skill tool. With `sandbox: docker` it
  bind-mounts only those directories, read-only, and does not mount
  `~/.claude`. Omitting `skillDirs` leaves the spawn arguments unchanged.
- **Skill allowlist:** `skills` lists the skill names (directory names under
  `skillDirs`) the step may use. Omitted means every skill in `skillDirs`. An
  empty list means none. When `tools` is set it must include `Skill`.
- **Skill plugin:** `skillPlugin: <name>` offers those skills as
  `<name>:<skill>` and hides every other one, also the checkout's own. A
  prompt that starts with `/<name>:<skill>` starts that skill, also one that
  the model can't start.
- **Directories to read:** `readDirs` lists absolute host directories that the
  sandbox shows to the agent read-only, at the same path. It needs a
  `sandbox`. No skills or settings are loaded from them.
- **Subagents:** with `Task` in `tools`, `maxSubagents: <n>` lets the agent have
  at most that many others at work at a time. They can't start more, the agent
  waits for them, and the step's tokens and cost include them.

Full behavior reference: `spec.md`. Release process and commit
conventions: `CONTRIBUTING.md`.
