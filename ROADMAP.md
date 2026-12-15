# Roadmap

This file covers both packages: `@lchase/kiln` (the factory) and `@lchase/yak` (the workflow engine). It lists what
to build next and why, in order. It is a plan, not a promise.

The ordering follows one idea. Generating code is cheap now. What limits a software factory is how safely it can run
agent-written code, and how much of the operator's time each job costs in review. So containment and measurement come
first, then finishing the pull request so the operator stops doing that by hand, the screens that make review fast,
and autonomy once the numbers justify it.

## Where things stand

Already built, so not on this roadmap:

- Intake from a spec file, a prompt, a tickets folder, and Jira. Triggers and routes start work without `kiln add`.
- The `feature`, `investigation`, `review`, and `fix` workflows, with local workflow, prompt, and skill overlays.
- `kiln serve`: a localhost board with an inbox, job detail, Add job, Settings, and desktop notifications.
- Delivery as a draft pull request, stacked jobs, and a bounded fix loop fed by CI failures and review comments.
- Retries with failure classes, loop breakers, a daily dollar cap, pause, and revise with a note.
- An append-only event log, an intervention ledger, and an Evidence section in the pull request body.
- An opt-in Docker sandbox for agent steps, with an egress allowlist enforced by a proxy.
- The desktop app, first slice: a tray icon that starts and stops `kiln serve`, a window around the board, a loading
  screen while the server starts (and, in dev, until the server actually answers), and `kiln://jobs/<id>` deep links.
  Packaging is a Later item.

## Decisions

**Sandbox providers belong in yak.** `sandbox: docker | none` is a field on yak's agent and command steps, and yak's
`claude-code` adapter builds the `docker run` arguments. Kiln only resolves its config and injects that field into
the rendered workflow. A provider interface therefore goes in yak. Kiln gains new `sandbox.mode` values and
preflight checks.

**Kiln is an open source, single-operator, local-first tool.** One person runs it on their own machine, for work
repos and personal repos alike. State stays derived from files in the kiln home. A hosted worker fleet, multi-tenant
scheduling, and org-wide administration are not scheduled. Whether to build any of that is item 50. A remote sandbox
is a place to run one step, not a second control plane.

Two things follow. Nothing specific to one employer goes in this repository: that belongs in the local overlay.
And one operator needs to keep work and personal use apart, which `KILN_HOME` already allows (one kiln home each,
with its own repos, credentials, sandbox settings, and dollar cap).

**The operator merges.** Kiln opens draft pull requests and pushes fixes to them. It does not merge, approve, or push
a base branch. On a pull request Kiln opened, and on repos that opt in, Kiln may also reply to review threads, resolve
the threads it fixed, edit one status comment, and move the pull request between draft and ready (item 4).

**Workflows declare their effects. Agents return data, and Kiln performs the writes.** A workflow names its trigger
and the effects to apply when it ends, from a small typed set that Kiln runs on the host with its own credentials:
`branch.land`, `pr.open`, `pr.reply`, `pr.resolve`, `pr.ready`, `pr.comment`, `jira.update`, `jira.transition`,
`jira.comment`, and `findings.save`. Agents still never push, comment, or call Jira. This replaces the special cases
for `investigation`, `review`, and `fix` in the driver, the job view, and the board (item 22).

**The screens follow a redesign of ten of them.** The redesign covers the Inbox, Evidence review, Automations, the
Repo page, the Pipeline, the Live run, and four Settings screens. Each is one item below, with what is built and what
is left. A feature the redesign implies stays inside its screen's item unless two or more screens need it. Two
features are shared and have their own items: per-criterion proof data (item 11) and usage and outcome stats from the
event log (item 3).

**Open Factory Spec: borrow ideas, don't adopt the format (2026-12-10).** [OFS 0.1](https://github.com/warpdotdev/open-factory-spec/commit/a2e08ab)
is a static config schema with no run, event, or state model and no conformance tests, and Warp's own platform runs
`v1alpha1`. This changes if a second independent runtime ships OFS 0.1, or if Warp aligns to 0.1.

## Now

### 1. Close the gaps in the sandbox

The sandbox contains the agent, but not the code the agent writes. This machine runs with `sandbox.mode: "off"`
today, so every agent step and every `verify` runs on the host with the operator's credentials. The first goal is a
local mode that is on by default. Item 2's microVM provider is the preferred way to get it; the Docker fixes below
stay useful as the fallback on other platforms.

- The `review` workflow reads other people's pull requests. Its agent no longer has a shell, but with the sandbox
  off its Read, Grep, and Glob tools are not confined to the worktree. Force the sandbox on for `review` whatever
  the config says.
- `verify` runs the repo's test command on the host. That executes agent-written code outside the sandbox, which is
  the largest hole. Run it in the sandbox (container or microVM). Yak's command sandbox needs to forward `KILN_TEST`
  and the truncate wrapper, and needs a network policy other than none for test suites that install or fetch. A
  microVM image has no language toolchains, so each repo needs its own checkpoint with its build tools.
- A linked worktree's `.git` points outside the `/workspace` mount, so `git` inside the container cannot see the
  repository. The reviewers are told to run `git diff`. Mount the common git dir read-only.
- Podman works only when `docker` is aliased to it. Detect the runtime, or accept `sandbox.mode: "podman"`. The
  sandbox settings screen (item 19) then offers a real runtime choice instead of repeating this work.

Done when a sandboxed feature job runs spec through approver, including the tests, with no agent-written code
executing on the host, on the microVM provider (item 2) and on Docker and Podman.

Open Factory Spec note. A step lists the secret names it may see. Today credentials reach the agent through the
process environment. Each step also gets a network policy, and an empty allow list means deny all egress.

### 2. A sandbox provider interface in yak, and a microVM provider

Replace the hard-wired `docker run` call with a small interface: prepare a workspace from a commit, run a step in it,
stream its output, return the resulting branch and artifacts, and tear it down. Ship providers behind it: `none`
(today's host run), `container` (Docker and Podman), and `microvm`. No behaviour changes for the first two. This is
the seam item 5 needs.

The `microvm` provider uses [shuru](https://github.com/superhq-ai/shuru), a local microVM sandbox on Apple's
Virtualization.framework (Apple Silicon, Linux guest). A hand spike found it a good fit, and it becomes the
recommended local mode. The commands, the working call and every gotcha are in `docs/microvm-sandbox-spike.md`:

- A VM boots in about a second. Its disk resets every run. The network is off by default, and `--allow-net` with
  `--allow-host` gives an egress allowlist with no separate proxy to run.
- `--secret NAME=ENV@host` keeps the real token out of the guest: the guest holds a placeholder that the proxy swaps
  for the real value on the allowed host only. This is stronger than the container's env-var passthrough.
- Claude Code runs in a pinned, checksummed `claude-code` recipe checkpoint. It refuses `bypassPermissions` as root, so
  the image needs a non-root user (a derived checkpoint with `useradd`, run with `--user`).
- A linked worktree needs the repo's common `.git` mounted read-only (a read-write one would let the agent rewrite
  hooks and refs). The agent edits files in the read-write worktree and they land on the host, but as a non-root user
  every git write fails (`add`, `commit`, `stash`, `mv`, `checkout -b`, `reset`: "Unable to create index.lock").
  Reads work. So the host must commit. Add a host `command` step after each step that writes (build, merge, and the
  fix workflow's agent) that runs `git add -A && git commit`, so later reviewers' `git diff <base>...HEAD` is not
  empty and new files are not invisible. Tell agents in sandboxed mode not to commit: today `build` and `fix` prompts
  say to commit, and a failed commit would read as a blocker.
- Mount at fixed guest paths (`/gitdir`, `/work`) and symlink the host's absolute `.git` path to `/gitdir`. Mounting at
  the host's long absolute path was unreliable in the spike.
- Mounts must sit under the working directory `shuru` runs in, so run it from the checkout (the worktrees already live
  under it).
- A real model call works. `claude -p "<prompt>" --output-format stream-json --verbose --dangerously-skip-permissions`
  in the VM, with the OAuth token supplied only through `--secret`, wrote the file into the worktree (it appeared on
  the host), streamed events as they happened, and cost about three cents. The guest never held the real token.
- `shuru run` does not forward host stdin (the plain CLI only; stdout streams fine). Yak's `claude-code` adapter
  drives the CLI through the Agent SDK over stdin and stdout, so a `spawnClaudeCodeProcess` that spawns `shuru run`
  never produced a message. Shuru's TypeScript SDK (`@superhq/shuru`) does support stdin: `sb.spawn()` plus
  `proc.write()` echoed two writes live. A shim that gives the Agent SDK a `SpawnedProcess` backed by the shuru SDK's
  process works: a real `query()` call under Bun ran `claude` in the VM and wrote a file to the host. The shuru handle
  has no stdin-EOF call, so the shim must kill the guest process when the SDK closes stdin and report exit code 0
  for it (the SDK waits for the CLI to exit). The one-shot `claude -p` per step stays as a fallback.

Still to check: the shim under Node 22 (the shuru SDK uses `Bun.spawn`, so yak either runs it under Bun or drives
`shuru run --stdio` itself), a repo that needs a real toolchain (the shared `kiln-dev` checkpoint below), and shuru's
stability (it is at v0.13). A full `feature` job on a throwaway repo has run end to end through `microvm` (about $1,
one round, details in the spike doc).

Last, once the provider works: one-command setup for anyone using Kiln. The images are what takes effort, and they
are two `shuru checkpoint create` calls (see the spike doc): the official `claude-code` recipe (about 8 minutes, once)
and a small derived `kiln-agent` checkpoint that adds the non-root user. Add `kiln sandbox setup` that checks shuru is
installed and the machine is Apple Silicon, builds both checkpoints if missing (idempotent, safe to rerun, progress
shown), and prints what it did. The same checks feed the sandbox settings screen (item 19) as a tick list with a
Build button, and a failed check names the one command to run. A repo that needs more than git, ripgrep and the
Claude CLI (node, python, a test runner) gets its own checkpoint derived from `kiln-agent`, built from the repo's
profile. The two checkpoints take about 1.3 GB, so say so before building.

Host steps in the agent's worktree. A microVM contains the agent, but `verify` and `land` run on the host over a
worktree the agent could write. `verify` runs the repo's tests over agent-written code, and `land` runs `git add` and
`git commit` there. The verify wrapper's commit checks that the worktree's `.git` is a registered linked worktree before
it runs git, and the provider refuses a plain checkout. The `land` steps are plain yak commands and are not checked
yet. Close this by running `verify` in the VM (a command step with `sandbox: microvm` already works) and by
committing from the host with a git dir Kiln knows and trusts, not the one the worktree's `.git` file names.

Where this stands, and what is left, in order. Built and merged: the yak provider interface and Docker provider
(#162), the microVM agent provider (#163), command steps in a VM (#164), Kiln's `sandbox.mode: microvm` with preflight,
the host commit before verify and the host-commit prompt note (#165). A full `feature` job has run end to end on a
throwaway repo. Left:

1. `kiln sandbox setup`: checks the machine, builds the `kiln-agent` and a shared `kiln-dev` checkpoint (current Node
   LTS, Python 3, git, build-essential), asks for the Claude token once, stores it in the macOS Keychain, sets
   `sandbox.mode`. One command, see the setup budget below.
2. `verify` in the VM, on `kiln-dev`. A repo's dependencies are not baked into a checkpoint (that goes stale on every
   dependency change): the checkpoint holds the toolchain, and the test command installs dependencies at run time
   through an allowlist of registries (npm, PyPI). An optional `testCheckpoint` per repo overrides `kiln-dev` for an
   unusual stack. Needs the guest to truncate test output (the host script is not there), the repo's test command
   passed in, and the host commit moved off the worktree's own `.git`.
3. Trusted host git: commit and `land` from a git dir Kiln knows, not the one the worktree's `.git` file names, so a
   rewritten `.git` cannot make host git run agent-written config. Replaces the check in the verify wrapper and covers
   the unchecked `land` steps (see "Host steps in the agent's worktree").
4. Map the VM's `/work/...` paths in `filesChanged` back to the worktree. Check who reads `filesChanged` first.
5. A microvm option on the settings screen, and the Keychain read in preflight (it reads the environment only today).
6. Unrelated flake seen while building this: yak's `worktree-from`, `map-isolation` and `run-isolation` tests
   sometimes hit a 5s timeout when the machine is busy. They pass alone.

Setup budget. How much a new user has to do decides whether they adopt this, so the target is fixed up front and a
change that adds a step needs a reason. Today's Docker sandbox needs: install Docker or Podman, build two images, and
export a token in the shell that runs serve. The `microvm` target is two commands, one paste and one wait:

1. `brew install superhq-ai/tap/shuru` (once).
2. `kiln sandbox setup`: checks the machine, asks for a Claude token (from `claude setup-token`) and stores it, builds
   the checkpoints (about 8 minutes the first time, with progress), and sets `sandbox.mode` to `microvm`.

Nothing else: no image names, no config editing, no per-run token. The token is the hard part, because the VM cannot
use the macOS keychain login that host runs use, and a desktop app opened from Finder has an empty environment. Kiln
reads `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` from the environment first (so CI and the shell still work),
then from a macOS Keychain entry that `kiln sandbox setup` writes. It does not go in `kiln.config.json`, which is
plain text. To decide: whether setup may read the Keychain entry that `claude` itself keeps (undocumented, so
probably not), or always asks for a paste.

### 3. Quality and usage metrics from the event log

The board deliberately shows no quality numbers, because none are recorded. The event log already has most of the
inputs, so this is mainly one aggregator, not new events. Build one windowed per-day and per-workflow aggregator
beside the existing stats function. It derives:

- spend per day, and how many times the daily cap was hit;
- stalls, crashes, and auth failures, from the failure reasons on finished runs;
- retries, and how many of them recovered;
- jobs that used up all their fix rounds;
- jobs per workflow;
- first-pass approval rate: jobs whose first approval gate was approved with no revise before it. Define the rule
  and the exact decision values before building.

Add one merged-pull-request source, because Kiln never merges and the log stops at `pr.opened`: poll `gh pr view` for
open pull requests and write a merged event. That gives time from queued to merged, cost per merged pull request, and
merged this week.

Also derive per job and per repo: build and review rounds, fix rounds after the pull request opens, human
interventions, dollars, the pull request merge rate, and `needs-you` threads per pull request (item 4). Group by
workflow, repo, and prompt hash. Show them in `kiln ledger` and on the board.

Skill usage is a later slice: a `skill.used` event written when a step loads a skill, counted over 30 days.

Done when a change to a prompt or a workflow can be judged by comparing these numbers before and after.

Open Factory Spec note. Add scorers: sampled, after-the-fact LLM judges on finished jobs. A rubric maps labels to
scores and sets a `passingScore`, and the sampling rate is configurable. Those scores are the evidence needed
before a risk-based gate (item 9) is trusted.

### 4. Finish the pull request

Kiln is strongest before the pull request: a spec, a review loop, evidence by criterion, and a human gate with a diff.
It is weakest after it. The fix loop sends all feedback to one builder step, nothing reviews the fix, Kiln cannot
answer or resolve a thread, bot reviews are ignored, every red check spends a round, and nothing marks the pull
request ready. The operator does that by hand. Turn the open pull request into a conversation Kiln can finish.

- One work item per unresolved thread, whoever opened it. Bot reviewers count when the repo lists them (for example
  CodeRabbit or Copilot). The fix step returns a disposition for each thread: `fixed <sha>`, `declined <reason>`, or
  `needs-you`. Only `needs-you` threads reach the Inbox. The job keeps going on the rest.
- Kiln posts the replies, resolves the fixed threads, and keeps one status comment up to date: the round, what was
  fixed and declined, and CI at the head.
- After each round, a delta review: the code reviewer checks each prior finding and the diff since the last reviewed
  commit, Verify runs again, and the evidence claims the change touches run again.
- A ready stamp pinned to a commit. Kiln runs `gh pr ready` only when every thread is resolved, checks are green at the
  head, and the delta review was clean at that SHA. A new thread sends it back to draft. The Inbox merge item names
  that SHA.
- Triage CI before spending a round. A failure the change caused starts a round. A failure outside the change is
  rerun once. A red base branch waits and spends nothing.
- Count only rounds that changed something toward `maxFixRounds`, and raise the default from 2 to 4.
- `Closes #N` (or the Jira equivalent) only when every acceptance criterion is proven. Otherwise `Refs`. This needs the
  proof data in item 11.

Done when a pull request with human and bot comments and one flaky check reaches ready with no operator action besides
answering the `needs-you` threads.

Built so far: one work item per unresolved review thread (a thread is one item however many comments it has, and a new
reply opens it again), bot reviewers named in the config (`reviewBots`, top level and per repo, none by default), and a
disposition for every thread from the fix step, kept in the feedback ledger. A thread the agent leaves out is
`needs-you`, never "done". A round where every thread was declined closes as `answered` and the job carries on; any
`needs-you` stops the job with "A review thread needs your answer". With `answerReviews` on (top level or per repo, off
by default), after a round Kiln replies in each thread it fixed ("Fixed in `sha`") or declined (the reason), resolves
the fixed ones, and keeps one status comment up to date. It also revises the plain-language summary at the top of the
pull request description when the fix agent says its change made that summary wrong (see the README). Its comments carry a hidden marker so it never reads them as
feedback. CI is triaged before it costs a round: a failing Actions check is rerun once, a check already red on the
base branch waits and spends nothing, and only a repeat failure starts a round. Only rounds that changed something count
toward `maxFixRounds` (default now 4); a hard cap of three times that ends a job that never settles. Still to build: the
ready stamp (Kiln does not open pull requests as drafts yet, so it comes with the delta review), the delta review, the
panel and Inbox items.

The engine does not wait for screens. A pull request panel on the job page (each thread and its disposition) and
`needs-you` threads in the Inbox (item 10) follow it. The replies and resolves are effects (item 22); until that item
lands they are written as host-side code beside the existing fix loop. SuperPlane publishes a merge-confidence pull
request check and answers review threads in its verify stage
([.superplane/super.yml](https://github.com/superplanehq/superplane/blob/4693a43/.superplane/super.yml)).

### 41. Keep serve responsive

Serve's main thread must never block on `gh` or `git`. Two bugs in a row came from it: a page request on a cold cache
ran `gh pr view` for every open pull request in turn (20s or more with nothing answered, including the desktop's
readiness poll), and a stopped serve left its tick child holding `tick.lock`. Both are fixed (#154, #157), but the
page path still calls `observe` synchronously on a cache miss after the first tick. Move every blocking call off the
main thread or behind the cache, and add a test that serve answers within a couple of seconds of starting with a cold
cache and a slow `gh`. The desktop app depends on this. This id is out of order because it was found later.

## Next

### 5. One remote sandbox provider

Lower priority now that item 2 gives a local microVM. Do it only for a repo that cannot run on this machine.

Start with a spike that scores candidates against the same checklist: runs the Claude Code CLI with our own token,
supports an egress allowlist, start time, cost per job, and whether state can be destroyed on demand. Candidates:
E2B, Daytona, Upstash Box, Modal, and Cloudflare Sandboxes. Then build one. Needs item 2.

A remote sandbox cannot mount a local worktree. Code goes in as a pushed branch or a git bundle and comes back as a
branch. Credentials are short-lived and scoped to that branch. Land, push, and `gh` stay on the host.

### 6. Spec readiness check at intake

Kiln does not refine requirements, and that stays true. It can still refuse to waste a run. Flag a spec that has no
testable acceptance criteria, names no behaviour, is too large for one pull request, is a likely duplicate, or
describes an issue a merged change already delivered, before the job is queued.
The operator can override. SuperPlane scores readiness and asks questions on an unclear draft before the work starts
([draftReadiness.ts](https://github.com/superplanehq/superplane/blob/4693a43/web_src/src/pages/factories/lib/draftReadiness.ts)).

### 7. Replay evals

Record enough of a finished job (spec, base commit, workflow version) to run it again. `kiln replay` reruns a set of
past jobs against a changed prompt, workflow, or model and compares verdicts, rounds, cost, and diff size. This makes
overlay and prompt changes testable instead of a matter of taste.

Open Factory Spec note. Add a configurations matrix (model and provider variants per step) and per-task
`successCriteria`, so one replay compares the variants side by side against the base SHA already stored on the run
as `baseRef`. Provider variants are item 40.

### 8. Bug and security workflows

`bug` reproduces first: a failing test that shows the defect must exist before the fix is written. `security` takes a
finding or an advisory as its spec and adds a regression test.

### 9. Risk-based gates

Every feature job stops at a human gate today. Score each job from its diff size, the paths it touches, the reviewer
verdicts, and whether each acceptance criterion maps to a passing test. On repos that opt in, a low-risk job skips
the gate and goes straight to a draft pull request. This waits for item 3: the metrics have to show the reviewers
can be trusted before a gate is removed.

Open Factory Spec note. Scorer results from item 3 are the evidence for relaxing a gate. A human gate can also stop
only when a predicate holds, for example a schema or public API change. That predicate is a real expression (yak
already evaluates these on `skipIf`), not an LLM reading an English `when` string.

## Next: the screen redesigns

Ten screens, in order of how much operator time each one saves. Each item says what is built and what is left, so it
can be sized without rereading the code. Items 10 to 14 come first. Nothing in this group blocks items 1 to 3, and
none of it is built yet.

### 10. Inbox

Built: the Pipeline page has a "Needs you" column and a "Needs a hand" column, the job page has the decision card
with approve, revise, and reject (a note is required to revise), and the spend header, the `j` and `k` keys, and the
data to count what a job unblocks all exist. `/inbox` redirects to the Pipeline today.

Built: the `/inbox` route laid out like the mock (#193 to #196): a card per item ranked by the jobs it holds up, with a
kind chip, age, the recommendation and why, a detail card with the recommendation callout, facts per kind, a folded ask
or failure detail and a note box, kind filters with counts, `needs-you` pull request threads as `Answer` items, a rule
for stuck jobs' recommendations, the keys `j k a v r o` (a and r ask for a second press), `g i`, and the read-only
sandbox line in the shell footer. Left: the Evidence fact shows "N of M claims proven" until item 11 gives per-criterion
proof, and the mock's DB sign-off and blocked-host items have no backend.

Original delta: an Inbox route with a list on the left and a detail pane on the right. Rank the list by how many jobs each item
unblocks. Each row gets a kind chip (decide, merge, stuck), an age, a one-line reason, and the approver's recommendation
with its reason. Show `needs-you` pull request threads from item 4 as items. Add filters by kind with counts, keys to
approve, revise, reject, and open the selected row, and a read-only sandbox chip in the header. Mostly composition of
existing parts. A recommendation for stuck jobs has no producer yet and needs a simple rule.

### 11. Proof data per criterion

Shared by the Inbox, Evidence review, and Live run.

Built: the evidence step returns free-text claims, each marked proven, failed, or not evidenced. Claims carry no
criterion id and no proof kind, acceptance criteria are one free-text string, and nothing flags a criterion that was
skipped.

Delta: the spec step emits acceptance criteria as a list with ids. Each evidence claim names its criterion and lists
its proofs as kind (test, screenshot, recording, backend output), a reference, and an optional note. A check after
the step marks every criterion with no proof. Screenshots and recorded output need a place to live and a route to
read them. Browser capture is not part of this item (see item 26).

### 12. Evidence review

Built: the job page decision card, an evidence step page, findings grouped by severity with file and line, and a diff
with an expandable patch per file.

Delta, needs item 11: a matrix of criteria against proof kinds, with a warning on empty cells and a reason required
to approve over one. A button on each finding that adds it to the revise note. Fold tests and generated files in the
diff by default, and show moved code as a move. The mock also groups changes by purpose and shows before and after
captures, a recording, and spec drift: those are items 26, 28, and 36.

### 13. Live run

Built: the job page already follows an agent step live, with an activity stream and a raw log polled every two
seconds, a now card, per-step cost, a cancel button, and a revise note after a gate. Nothing streams the browser.

Built, first slices: a tab strip (Activity, Changes, Raw log) over the main panel, the Now strip (state chip, what
the step is doing, "step N of M, elapsed"), "sandboxed" in the run facts, a stacked cost bar in the rail, and a note
for the next round kept in the browser per job and prefilled into the Revise box at the gate.

Delta, needs item 11: claims that land mid-step, and a Preview tab. Claims appear while the step runs, read
from the job's worktree, with a tolerant parser for a half-written file. The Preview tab shows the newest screenshot
the evidence step saved; a true live screencast is not planned, because it widens the sandbox surface. "Pause after this step" is item 27. SuperPlane pushes work-order
updates over a websocket
([useFactoryWebsocket.ts](https://github.com/superplanehq/superplane/blob/4693a43/web_src/src/hooks/useFactoryWebsocket.ts))
and streams active runner logs
([active-runner-task-log-storage.md](https://github.com/superplanehq/superplane/blob/4693a43/docs/design/active-runner-task-log-storage.md)).

### 14. Pipeline

Built (#197, #198 and this change): the Board has four lanes (Queued, Running, Needs you, Done today) laid out like the
mock. Needs you shows the top three Inbox rows with the kind chip, unblocks count and age, plus "+N more in Inbox".
Running cards carry "step N of M", elapsed time and the quiet or stalled line, queued cards the Next up and Waits for
chips, done cards fix rounds. A one-line status header replaced the stat tiles. The views are called Board and Table, and
the Table lists every Inbox row (stuck jobs included) above the running, queued and finished rows. Repo and workflow
filters are pills.

Left: the merged-this-week count (needs item 3) and the reject reason on done cards. A real table, if the banded list is
not enough. Whether "By repo" becomes a toggle on this page (kept as its own page for now).

### 15. Design the three screens that have no mock

History, Stats, and Add job appear in the navigation or the flow but were not part of the redesign. Do a design pass
for each first (rough layout and copy, reacting to what the other ten screens now show), and fold the results back
into this roadmap as items. The Stats build waits for item 3.

Add job is done: a prompt-first composer (source tabs over a large prompt, repo and workflow pills, Issue, Title
and Start after under Details, ⌘↵ to add). Left: History and Stats. A workflow phase-chain preview in the picker
needs `/api/intake` to return each workflow's phases.

### 16. Repo page

Built: a Settings pane with a repo table and one editor, with test command, base branch, delivery mode, PR title
template, branch template, attempts, and fix rounds. The Repos index is the board grouped by repo, not a settings view.

Delta: one page per repo with a rail of repos, a header with the running-job count, and add repo moved in. Fold the
Repos index in: keep the grouped jobs view, link to it from the header, retire the Settings table, and redirect the
old `?repo=&field=` links from launch errors to the page. Show the inherited global value next to attempts and fix
rounds, with an Override toggle. Per-repo sandbox hosts add a third layer after global and workflow. A "what agents see"
panel lists the checkout's `CLAUDE.md` and repo skills with an estimated token size. Per-skill usage over 30 days waits
for the skill usage slice of item 3. Three large deltas are their own items: the health check (item 29), evidence
capture (item 26), and blocked-host requests (item 30).

### 17. Automations

Built: triggers and routes are edited in a Settings pane and shown read-only on a Triggers page. Cron phrasing, next
fire time, last error, and recent trigger events exist.

Delta: show each rule as one sentence, and edit it inline with dropdowns for kind, repo, label, status, action, and job
type (job types come from the workflow list). Honour the per-check cap for Jira triggers, not only review requests.
Fold trigger events into one outcome per fire (made, none, skipped, failed) with a consecutive-failure count, which
means a fire id linking a fire to its routing events. Add Run now through a per-trigger evaluate entry point, and a dry
run that returns what would be created or skipped, with the reason, and writes nothing. Link a Jira error to the Jira
connection (item 20), not to repo settings. Decide whether Jira rules may attach to an existing job.

### 18. Spend and limits

Built: the daily cap with spent today, jobs at once, the retry and stall limits as labelled rows, and an unsaved-changes
bar.

Delta, needs item 3: rewrite the limits as read-aloud sentences, with 0 meaning off. Add a seven-day bar chart, how many
times the cap was hit, and a 30-day line of stalls, retries, recovered, and runs that used all fix rounds. Cost per
merged pull request this week needs the merged source from item 3. A machine hint (cores, a labelled memory estimate
per job) and a forecast for runs in flight are optional: the forecast has no data behind it and can be dropped.

### 19. Sandbox settings

Built: an on or off toggle, a host allowlist textarea with reset to defaults, a workflow-level override, and a problem
message shown when the sandbox is on and a check fails.

Delta: a runtime choice (this machine, Docker, Podman) with detection, which depends on Podman support in item 1. A
tick list of checks (runtime running, agent image, proxy image, credential) with a Check button that works while the
sandbox is off. The host allowlist as rows with a purpose label and an Add host button. A "where each step runs"
diagram of container steps and host steps, which needs a rule for which step kinds run on the host and a check that
the launcher agrees. The blocked-in-seven-days table and its Allow action are item 30.

### 20. Connections and appearance

Built: a token shape check for Claude, Jira fields with the token state, a Jira client that can list fields, ten
themes with an instant picker, and the config path with an Edit the file pane.

Delta: a Test button for each of Claude, GitHub, and Jira. Claude shows the last call's result from the log and an
optional live ping. GitHub runs `gh auth status` and a push check per repo. Jira reuses the existing client, and its
acceptance-criteria field becomes a dropdown fed by the field list. Keep a small persisted record of the last few
checks per connection, shared by all three. Show the token length, a count of the automations that use Jira, five
themes with "show all", and Copy path with a read-only JSON view.

### 21. Workflows and skills

Built: `/workflows.json` returns every workflow with its steps, containers, and skills (#142), but no page renders it.
A skill check lists skill names and folder warnings. Local workflow and prompt overlays exist.

Delta, a workflow designer in three slices. Built-in workflows stay read-only. Yours live in the overlay folder
(`<kiln config dir>/workflows/*.yaml`, set by `overlay.workflows`).

1. A Workflows pane in Settings (matching `SettingsSkills.dc.html`) listing built-in and yours with badges and a compact
   step strip. Copy to edit writes a new YAML into the overlay under a new name, with a comment
   `# kiln: copied from <name>` (found anywhere in the file, so edits above it are fine), and shows a diff against the
   current built-in. Delete is refused while a job or trigger names the workflow. There is no rename: clone to the new
   name and delete the old one.
2. A read-only graph of one workflow (item 49).
3. A full-screen editor page, in two parts. Structure (adding, removing, or reordering steps, and `needs`) is edited in
   the YAML only, and there is no drag-and-drop or drawing of connections.
   - 3a, built: `/workflows/<name>/edit` for your own workflows. A CodeMirror editor (line numbers, theme colours, error
     markers) beside the live graph and step panel. yak checks the text a moment after typing stops and the graph
     redraws when it is valid. Save is blocked while yak refuses the text, and refused with "changed on disk, reload" if
     the file changed since it was opened (a hash of the text, sent back on save). There is no autosave. An edit that
     removes a step the original had among verify, evidence, approver, approve, or land only warns. The text is capped
     at 48 KiB, and a save is written to a side file and renamed into place.
   - 3b, built: the step panel of an agent step edits its model and skills. A change calls `POST /api/workflows/<n>/step`,
     which returns the text with only that value spliced in at the position yak's parser reports (a document
     round-trip would reflow every list), so comments and spacing stay. The editor takes the new text, and it goes
     through the same check and Save as typing. Nothing is written until Save.
   - 3c, to do: Override prompt copies one step's prompt (the preamble and factory body, without the factory directive)
     to `prompts/user/<workflow>-<step>.md` and rewrites only that step in the clone, because the prompts overlay
     resolves `prompts/...` by relative path and a same-path copy would also change every built-in that uses the
     prompt. The panel edits that file with the same hash check as Save. It writes a file, so it gets its own security
     review.

Rules for all three: a save applies to jobs launched after it (a job reads its workflow when it launches, so a queued job
picks up an edit when it launches and a running job does not). The save, clone, and delete endpoints use the existing
CSRF check, accept names matching `^[a-z0-9][a-z0-9-]*$` only, write only inside the overlay folder, and never overwrite
a built-in. Command steps are labelled "runs a command on this machine". Slice 3 gets a security review before merge,
because it writes files from HTTP.

Later, needs item 3 for the rates: job counts and first-pass approval rate per workflow. Also later: a skills table with
the steps that use each, an estimated token size, and a flag for skills no workflow names; per-file prompt override
status (matches or changed since the built-in changed), which needs the built-in hash stored at copy time; and an Add
skill folder picker over the existing file browser.

Open Factory Spec note. Publish JSON Schemas generated from the zod and yak schemas, so editors get autocomplete and
validation for workflow YAML before this editor exists, and reserve an `x-` key prefix as an extension namespace so
a strict schema can still carry annotations. Keep field names close to the spec where the meanings match (`gates`,
`scorers`, `configurations`), so a later exporter stays small.

## Next: workflows and effects

Item 22 has no screen dependency and can run alongside the screens. Items 24 and 25 need the Inbox (item 10).

### 22. Declared triggers and effects

Add `on:` and `effects:` to the workflow format (see the Decisions section). Move `investigation`, `review`, and `fix`
onto them with no change in behaviour, and make the follow-up fix of item 4 a workflow started by pull request events,
not a code path. Done when no file outside the effect runner checks a workflow's name.

### 23. Jira write-back

As effects: move the issue to In Progress when a job starts, comment the pull request link and move it to In Review
when the pull request opens, and close it when the operator merges (seen on the next poll, with the merged source from
item 3). Each is opt-in per trigger. Needs item 22.

An approved spike already writes its findings back to its source issue, as a comment and an attached file. That is the
`post-result` command step in `workflows/investigation.yaml`, a plain step that calls `kiln post-result`. Item 22 would
turn it into a declared `jira.comment` effect.

### 24. A refinement workflow

The operator opts in per Jira label. Rounds of a diligence skill ask questions, each with a recommended answer. The
operator answers in the Inbox. The last round returns a draft: a description and numbered acceptance criteria. On
approve, `jira.update` writes it and `jira.transition` moves the issue to Ready, which the existing Jira trigger already
picks up for `feature`. Needs items 22 and 10.

- Rounds resume the same agent session, so later rounds do not re-read the code. The structured draft is saved after
  each round, so a lost session restarts cleanly.
- Yak needs one of two things: a gate inside a loop body, or resuming a session from an earlier run when a revise
  starts a new one. Choose in a short spike.
- Under the Docker sandbox the SDK keeps sessions in the container. Persist that folder under the run directory, or
  resume fails.

Kiln still does not do product discovery, but it can run a refinement workflow the operator starts and approves.

### 25. Rulings

When the operator answers a question in the Inbox, write the answer as a dated ruling: in the job's spec for that job,
and in `.kiln/rulings.md` for decisions that should hold for the repo. Spec, build, review, and refinement prompts read
it before asking again. This is the first input to the learning loop (item 32). Needs item 10.

## Next: gaps the screens exposed

These are large pieces the redesign implies. They come after the screens, so no screen waits on them.

### 26. Browser capture for evidence

The unattended evidence step runs scripts only: no browser, no video, no screenshots. Give it a writable folder outside
the worktree, mounted in the container, where it records screenshots, video, and request transcripts for the claims that
need them. Add per-repo evidence config: which kinds to capture (screenshots, recording, API calls), a command to start
the app, and a probe for when it is ready. Record a demo with timestamps tied to criteria, capture before and after on
the base commit and the branch, and read a `.kiln/evidence.md` of run notes from the repo into the step. The app and its
port must be reachable inside the sandbox. Shuru's official `browser` recipe (headless Chromium with the DevTools
port) is a candidate for the capture environment. The evidence skill's manifest is the shape Kiln reads. Needs item 1
and item 11.

### 27. Pause after this step

Today the pause stops new jobs from launching and does not touch a running one. Add a per-job pause: yak gets a new
kind of pending request and a scheduler check that stops launching and suspends once every in-flight step has ended,
resumed with `yak resume`. Kiln gets a "paused by you" state that the Inbox does not treat as a decision. Crosses both
packages.

### 28. Spec drift

A reviewer or the approver lists behaviour in the diff that the spec does not mention. The operator can accept it
into the spec, which writes the addition to the job's spec and re-runs the approval. Needs spec criteria with ids
(item 11).

### 29. Repo health check

A Test this repo button on the Repo page that runs six probes with timings: clean checkout, worktree add and remove,
sandbox image, egress, the test command in the sandbox, and a push check. Store the last result and when it ran. Reuses
the sandbox probe and adds the rest. Run the health check automatically when a repo is added, not only from the
button, since a missing test command surfaces only at launch (`configLaunchBlock` in `packages/kiln/src/driver.ts`,
lines 2027-2034).

### 30. Blocked-host requests

The sandbox proxy blocks a host silently. Yak emits the denied host, Kiln writes a `sandbox.blocked` event with the
step and repo, and the Inbox gets a request item that can allow the host once or save it. The sandbox settings screen
gets a blocked-in-seven-days table with an Allow action, and allowlists gain a per-repo layer. Needs item 2 and yak.

## To de-FOG

These are candidates from a SuperPlane comparison on Dec 9, 2026, against that repo's main at `4693a43`. None is
scheduled. Each one goes through a de-FOG pass, which writes down the problem, who it is for, the scope, and the
acceptance checks, before it moves into Now or Next.

### 42. Per-run environment for worktrees

This is the highest-value candidate here. A run worktree is a plain `git worktree add -b yak/<runId>`
(`createWorktree` in `packages/yak/src/util/git.ts`, lines 49-70), called when the run starts
(`packages/yak/src/engine/run.ts`, lines 246-258). Resume recreates a missing worktree
(`materializeRunWorktree` in the same file, lines 144-165, called at lines 396-397) and leaves an existing one in
place. A map
step makes a nested worktree per item (`packages/yak/src/steps/map.ts`, lines 110-135). The environment Kiln adds is
`KILN_*` variables on top of the process environment (`packages/kiln/src/driver.ts`, lines 1807-1815 on a fix round,
lines 2155-2165 on the main launch). Cleanup is git only. `applyOne` in `packages/kiln/src/worktrees.ts` (lines
161-212) snapshot-commits a dirty tree, runs `git worktree remove`, and deletes the branch when that is safe. There
is no teardown command before the remove. Cancelled jobs and failed or dead runs already take that path (`planOne`,
lines 118 and 123). A crash is a dead run. The jobs-at-once cap is factory-wide (`maxConcurrent` in
`packages/kiln/src/config.ts`, line 59). SuperPlane runs setup commands on each runner task after checkout
([workspace_agent_resources.go](https://github.com/superplanehq/superplane/blob/4693a43/pkg/components/runner/workspace_agent_resources.go)),
passes secrets in as environment through `environmentFrom`
([environment.go](https://github.com/superplanehq/superplane/blob/4693a43/pkg/components/runner/environment.go)), and
uses one container per task
([docker_executor.go](https://github.com/superplanehq/superplane/blob/4693a43/pkg/runners/agent/docker_executor.go)).
It has no port slots. Items 1 and 2 contain the agent. This prepares the worktree the repo's own commands run in.

The proposal to de-FOG is a per-repo setup block in the Kiln config: a list of gitignored files to copy into the
worktree (copy, not symlink), a setup command, and a teardown command that runs before `git worktree remove`. Each
concurrent run takes a port slot and exports that base port plus `COMPOSE_PROJECT_NAME=kiln-<runId>`, with the run id
lowercased. An optional per-repo cap limits how many of that repo's runs are in flight. Setup runs again on resume,
including when the worktree was kept, and it applies to map-item worktrees. It has to work on Podman. Whether Podman
compose honours `COMPOSE_PROJECT_NAME` is unverified.

Open questions:

- Which gitignored files are copied, and is that list per repo or a convention in the checkout?
- Does the setup command run on the host, and what is it allowed to start?
- How is a port slot taken and given back on cancel, crash, and resume?
- If Podman compose ignores `COMPOSE_PROJECT_NAME`, what keeps two runs from sharing a project name?

### 43. Steer a running job

A running job cannot take a new instruction. `kiln revise` stores a note and sends the job around again from a gate
(`reviseJob` in `packages/kiln/src/driver.ts`, line 761). `kiln pause` stops new launches and leaves the running job
alone (`packages/kiln/src/cli.ts`, lines 112-113). Item 27 pauses after the current step ends. Steering would send a
message into the step.
SuperPlane's `send_task_message` stores a message for the refinement agent on a draft task and does not wait for a
reply
([tools.go](https://github.com/superplanehq/superplane/blob/4693a43/pkg/mcpserver/tools.go)).
The session records the wait
([factory_planning_session.go](https://github.com/superplanehq/superplane/blob/4693a43/pkg/models/factory_planning_session.go)).
That tool writes to the refinement session on a draft task.

Open questions:

- Should a message reach the agent inside the current step, or only once that step has ended?
- What happens to a message that arrives after the step has finished?
- Is this a separate action from item 27, and does the intervention ledger record it?
- SuperPlane's tool is for a draft. Is the Kiln need a running build, a gate, or both?

### 44. Hand off from the editor over MCP

Jobs are added from the CLI (`kiln add` in `packages/kiln/src/cli.ts`) and from `POST /api/jobs` (`intakeJobs` in
`packages/kiln/src/intake-http.ts`), using a prompt, a spec file, a tickets folder, or Jira. Kiln has no MCP server,
so an editor cannot create a job or read a report except through that CLI or HTTP call. SuperPlane's `create_task`,
`hand_off_task`, and `get_task_report` create a draft, hand a plan to Implement or Verify, and return usage, pull
requests, and runs
([tools.go](https://github.com/superplanehq/superplane/blob/4693a43/pkg/mcpserver/tools.go)).
Verify tracks open pull requests and does not start an agent. The CLI and `POST /api/jobs` remain the intake.
Webhook ingress (item 33) is a separate door.

Open questions:

- Is the caller an editor on the operator's machine, using the same localhost token as the board?
- Does a hand-off create a job from a spec, attach an existing pull request, or both?
- Which of create, hand-off, and report belong in a first slice?
- What should the editor read back while the job is still running?

### 45. Outcome metrics

Item 3 already plans the numbers the board lacks: spend, stalls, retries, first-pass approval, time from queued to
merged, and cost per merged pull request, from the event log plus one merged-pull-request source. This asks whether
merged throughput, cycle time, success rate, and cost per job are that same aggregator or a separate report.
SuperPlane's velocity query lists pull requests that merged or closed unmerged in a window, and the hours from first
execution to close
([factory_velocity.go](https://github.com/superplanehq/superplane/blob/4693a43/pkg/models/factory_velocity.go)).
Cost is recorded on its own spend rows, in micros
([workspace_usage_event.go](https://github.com/superplanehq/superplane/blob/4693a43/pkg/models/workspace_usage_event.go)).

Open questions:

- Once item 3 records a merged pull request, which of these four numbers is still missing?
- Is success a merged pull request, a first-pass approval, or a job that finished without a person?
- Is cost per job the dollars already stored on the job, retries and fix rounds included?
- Who reads the report, and is it `kiln ledger`, the board, or both?

### 46. Visual evidence and a preview-deploy check

The unattended evidence step runs scripts only. Item 26 adds a folder for screenshots, video, and request
transcripts, a per-repo command to start the app, and a probe for when it is ready. A preview deploy, and a check
that the deploy worked, are separate from that. SuperPlane attaches a run that captures screenshots or a short video
to the pull request
([visual_evidence_run.go](https://github.com/superplanehq/superplane/blob/4693a43/pkg/models/visual_evidence_run.go)),
and its verify stage deploys to a preview
([.superplane/super.yml](https://github.com/superplanehq/superplane/blob/4693a43/.superplane/super.yml)).

Open questions:

- Is the preview deploy a check that must pass, or only a place to capture what item 26 stores?
- Who supplies the deploy command, and where does the URL go in the evidence?
- Does a failed preview mean the deploy failed, the probe failed, or a screenshot is missing?
- Does this wait for item 26, or is a preview URL useful before browser capture exists?

### 47. More intake sources

Intake today is a spec file, a prompt, a tickets folder, and Jira, and triggers cover cron, Jira, pull requests, and
review requests (`packages/kiln/src/intake-http.ts`, `packages/kiln/src/triggers.ts`). A further source is added only
when a real one shows up. SuperPlane also starts work from GitHub issues
([issue-intake.canvas.yaml](https://github.com/superplanehq/superplane/blob/4693a43/pkg/grpc/actions/factories/templates/github/issue-intake.canvas.yaml)),
Linear
([linear_intake.go](https://github.com/superplanehq/superplane/blob/4693a43/pkg/grpc/actions/factories/linear_intake.go)),
Sentry
([sentry_intake.go](https://github.com/superplanehq/superplane/blob/4693a43/pkg/grpc/actions/factories/sentry_intake.go)),
Dependabot
([search_dependabot_intake_setup_items.go](https://github.com/superplanehq/superplane/blob/4693a43/pkg/grpc/actions/factories/search_dependabot_intake_setup_items.go)),
and a schedule
([scheduled_intake_template.go](https://github.com/superplanehq/superplane/blob/4693a43/pkg/grpc/actions/factories/scheduled_intake_template.go)).
Cron triggers already start work on a schedule (item 17). A catalog entry that does not ship code is in Not planned.

Open questions:

- Which source has a queue the CLI, the tickets folder, and Jira polling cannot see?
- Does a new source reuse triggers and routes, or does it need its own workflow?
- What would GitHub issues add on top of the pull request and review triggers?
- Is a scheduled intake different from the cron trigger that already creates a job?

### 48. A History tab on the job page

The job page already has an Event history section, one list per run (`timelineOf` in `packages/kiln/src/job-view.ts`,
drawn by `Timeline` in `packages/kiln/ui/components/job-body.tsx`, under the timeline section in
`packages/kiln/ui/pages/job.tsx`). Each run is its own list, under a section on the page. The
History item in the navigation is a list of finished jobs (`packages/kiln/ui/pages/history.tsx`). Item 15 is the
design pass for that page. SuperPlane's task page is one chronological stream of the task's events
([WorkOrderActivityTimeline.tsx](https://github.com/superplanehq/superplane/blob/4693a43/web_src/src/pages/factories/WorkOrderActivityTimeline.tsx)).
The live view of a running step stays item 13.

Open questions:

- Is this a tab on the job page, or one stream in the Event history section that is already there?
- Which events belong in it, and which stay on the live run (item 13)?
- Does the stream cross retries and fix rounds, or stay split by run?
- Does the History page from item 15 stay a list of finished jobs?

### 49. A read-only step graph of a workflow

Built (slice 2 of item 21): a page at `/workflows/<name>`, linked from the Workflows list with View steps. Steps flow
top to bottom in rows by how far they sit from the start, with only direct dependencies drawn, a dashed box around each
loop or map, and a step panel (model, needs, produces, skills, tools, prompt) for the selected step. The layout is
`ui/lib/workflow-layout.ts`, and it needed no graph library: a transitive reduction keeps the edges readable on the
13-step feature workflow. The text below is the plan it followed.

The graph data is already computed. `packages/kiln/src/workflow-view.ts` builds nodes, edges, and containers from
`yak inspect` on the workflow a launch would run, and `GET /workflows.json` returns that (`packages/kiln/src/serve.ts`).
No page draws it. Item 21 is a workflows list with a compact step strip, counts, and rates. This item draws one
workflow and leaves it read-only. It is slice 2 of the workflow designer in item 21, and the editor in slice 3 reuses it.
SuperPlane edits automations on a canvas
([useCanvasData.ts](https://github.com/superplanehq/superplane/blob/4693a43/web_src/src/hooks/useCanvasData.ts)).
A drag-and-drop canvas is in Not planned.

Decided: it is a page for one workflow inside the Workflows pane in Settings. It draws loops, maps, and parallel groups,
not only the leaf steps. A local file that reuses a built-in name is an error entry, not an overlay that replaces it, so
there is nothing to show for that case. Start with a `PhaseChain`-style view with parallel groups drawn as boxes. Add
React Flow (`@xyflow/react`) with ELK for layout only if loops and maps make that unreadable on a real workflow. ELK
rather than dagre, because dagre mislays sub-flows when a node inside a group connects to one outside it. Prototype
both on one real workflow before choosing.

### 50. Multi-user Kiln

Considering, not now. Kiln is one operator on one machine. A second kiln home (`KILN_HOME`) keeps work and personal
use apart, and state stays in files under that home. This asks whether more than one person should use one Kiln, and
it replaces the Not planned line that ruled a hosted, multi-user Kiln out. Building it would pull in organizations
([organization.go](https://github.com/superplanehq/superplane/blob/4693a43/pkg/models/organization.go)),
role-based access
([service.go](https://github.com/superplanehq/superplane/blob/4693a43/ee/rbac/service.go)),
single sign-on
([sso.md](https://github.com/superplanehq/superplane/blob/4693a43/docs/design/sso.md)),
owner suggestions ranked from who recently changed the paths a task touches
([taskowner.go](https://github.com/superplanehq/superplane/blob/4693a43/pkg/factories/taskowner/taskowner.go)),
and cloud runners
([fleets](https://github.com/superplanehq/superplane/blob/4693a43/pkg/fleets/README.md)).
None of these get built before this item is de-FOGged.

Open questions:

- Is this a hosted service or one shared local server, and what identity and auth does that require?
- Where do per-user Jira and Claude credentials live, and how does company config stay out of shared storage?
- Who approves a gate when more than one person can see the job, and is the spend cap per user?
- Does owner routing read a CODEOWNERS file, follow recent authors the way SuperPlane does, or stay undecided until this item says which?

## Later

### 31. Desktop app packaging

Signing, notarization, and automatic updates for the desktop app. Not specified further. Worth doing once the board
has settled.

### 32. A learning loop

Rejection reasons, revise notes, and reviewer findings that repeat in one repo are already in the event log. Rulings
(item 25) are the first input. Distil them into a per-repo profile that the spec and build prompts read, with the
operator approving each addition.

### 33. Webhook ingress

Jira and GitHub are polled. A webhook can call the same issue-to-event function, but it needs a listener that is not
localhost-only, and that needs authentication. Do it only if polling latency becomes a real problem.

Open Factory Spec note. When this is built, copy that webhook design: `authMode` of `token`, `url-token`, or
`signature`, a secret referenced by name, and a `deliveryIdHeader` for dedupe. Never use a credential-bearing
header as the delivery id.

### 34. Multi-repo jobs

One spec that spans repos is split by hand into jobs joined with `--after`. A workspace job would plan the split and
keep the pull requests linked.

### 35. Database change sign-off

A `db-change` workflow for jobs that touch migrations: a statement classifier, a dry run against a branch database, and
a rollback note, surfaced as its own item in the Inbox. It is a per-repo concept with no backend today, so it waits
until someone needs it.

### 36. Changes grouped by purpose

In Evidence review, group the diff by what each change is for and map each group to a criterion, with moved code shown
as a move. Fold rules for tests and generated files ship earlier (item 12). Grouping needs an LLM step or the build
summary, so it waits for the proof data to settle.

### 37. A discoveries queue

Reviewers and builders report things outside their task. An agent checks each against the default branch, merges
duplicates, and proposes: file an issue, add to an existing one, or drop with a reason. The operator approves in the
Inbox, and Kiln files it as an effect (item 22).

### 38. Split an oversized spec

When the readiness check (item 6) finds a spec too large for one pull request, propose sub-issues joined with
`--after`. The operator approves.

### 39. After the merge

Watch merged Kiln pull requests for reverts and follow-up fixes within 14 days, and feed rework into item 3. Add a
judge that flags added tests that would still pass if the change were removed, checked against cases the operator
labels by hand.

### 40. A second agent provider

Once effects are declared (item 22), a step can name a provider. Add one (Codex) for steps where cost or a second
opinion matters, such as one of the reviewers.

## Not planned

- Product discovery. A ready spec is the input. A refinement workflow the operator starts and approves is in scope
  (item 24).
- Merging or approving on the operator's behalf. On its own pull requests Kiln may reply, resolve, and mark ready
  (item 4).
- A live browser screencast. The Live run shows the newest screenshot instead.
- A drag-and-drop workflow canvas. Workflows stay files in the repo and the overlay, so a canvas would be a second
  place they are defined. A YAML editor that writes the same overlay file is in scope (item 21).
- A dashboard or widget builder. The board is a fixed set of screens for reviewing jobs.
- An integration catalog that does not ship code. A source is added when a real queue shows up and the code to read
  it exists (item 47).
- Hosted models or credits. The operator brings their own model credential, and Kiln does not sell model use.
- An LLM foreman that picks the next stage from natural-language transitions. Keep yak's typed, deterministic gates
  and loops.
- A `factory.yaml` committed in the repo. Real config stays in `~/.kiln`.
