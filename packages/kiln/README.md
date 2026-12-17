# Kiln

Kiln runs a workflow against a git checkout. Register any repo, add a job from a markdown spec, a prompt, a directory of tickets, or a Jira Cloud issue, and tick. Tick launches ready jobs in yak worktrees. Status shows each job. Approve or reject answers a human gate. `kiln serve` opens that same derived state in a browser on this machine.

A ready spec is the input. Kiln does not build or iterate requirements.

This repository is public. Checkout paths and jobs stay in `~/.kiln/` (or `$KILN_HOME` when that is set). Do not commit them.

## Install

```bash
npm i -g @lchase/kiln
kiln repo add web /absolute/path/to/web --test "npm test"
kiln repo list
```

Run `kiln repo add <name> <path>` from any directory. The first run creates `~/.kiln/kiln.config.json`. Jobs, logs, and deliveries live in that same directory, whichever directory you run `kiln` from. Set `KILN_HOME` or pass `--config <file>` to use a different kiln home.

If `./.kiln/kiln.config.json` is still in the working directory and the home config does not exist, kiln stops. Move it with `mv ./.kiln ~/.kiln`, or pass `--config` / set `KILN_HOME`. Kiln does not move it for you.

`kiln` is the command. The subcommands in the rest of this file are the same ones. Examples that say `npm run kiln --` are the in-checkout form.

## Develop from a checkout

From `packages/kiln`:

```bash
npm install
npm run build
npm link
kiln repo list
```

`npm link` puts this checkout's `kiln` on your PATH. The bin is `dist/cli.js`, so build before linking, and rebuild after source changes. `npm run kiln --` builds and runs without a global link.

The web UI is a React app in `ui/` (React 19, Tailwind, shadcn components). `npm run build` also runs `npm run build:ui`
(Vite), which writes `assets/app/app.js` and `app.css`. That folder is gitignored, and `kiln serve` shows a "bundle is
missing" page until it exists. After you pull changes under `ui/`, run `npm run build:ui` again, or the pages show the
old bundle. While you edit the UI, run `npm run dev:ui` in a second terminal: it rebuilds the bundle on each save, and a
browser refresh picks it up. See [CONTRIBUTING.md](CONTRIBUTING.md#working-on-the-web-ui).

Workflows (`workflows/*.yaml`) and prompts (`prompts/`) are read from the package that contains the running file, next to its `package.json`. A global install and `npm link` both resolve them from that package, not from the directory you ran `kiln` in. Local workflows, prompt overrides, and skills live in the kiln home. See [Local overlay](#local-overlay).

## Local overlay

Shipped workflows (`feature`, `investigation`, `review`, `fix`) and their prompts stay in the published package. An operator can add workflow types, replace prompt files, and point the Skill tool at local Claude Code skills without forking Kiln or republishing it.

Those files live in the kiln home, the same directory as `kiln.config.json`: `~/.kiln` by default, or the directory of `$KILN_HOME` / `--config`.

```text
/home/operator/.kiln/workflows/*.yaml
/home/operator/.kiln/prompts/kiln/…
/home/operator/.kiln/prompts/factory/…
/home/operator/.kiln/skills/<name>/SKILL.md
```

Missing `workflows/`, `prompts/`, or `skills/` is fine. Kiln treats each one as empty.

`overlay` in the config can point any of those directories somewhere else. A relative path resolves from the config directory, the same way `reviewPrompt` does. `overlay.skillPaths` adds more skill directories, so a skills checkout can be used without copying it into the kiln home.

```json
{
  "overlay": {
    "workflows": "workflows",
    "prompts": "prompts",
    "skills": "skills",
    "skillPaths": ["/home/operator/skills"]
  }
}
```

Packaged workflows still come from the package `workflows/` directory. `kiln add`, Add job, and `POST /api/jobs` list local names next to the shipped ones once the YAML is present. A local YAML must not reuse a shipped name. Kiln fails at list and load time instead of shadowing `feature.yaml` or the other shipped files. To change an official flow, copy it to a new name, or override a prompt file.

Prompt lookup uses the same relative path as the package (`prompts/kiln/…`, and `prompts/factory/…` when a preamble names one). A file in the local prompts tree wins for that path. Otherwise Kiln reads the packaged file. `reviewPrompt` is the shortcut that overrides `prompts/kiln/review.md`: when it is set, that file wins over both the local tree and the package, through the same lookup. A preamble that starts with `<!-- factory: prompts/factory/<file>.md -->` still combines with that factory body, and a local factory file wins the same way.

Workflow YAML is loaded from the package or from the local workflows directory. It is not loaded from the directory where you ran `kiln`.

`skills/` is a tree of Claude Code skills (`<name>/SKILL.md`). Kiln passes that directory, plus `overlay.skillPaths`, to the agent. With the sandbox off, the Skill tool can load them. With `sandbox.mode` set to `docker`, yak mounts only those directories into the container, read-only, at the same host path. It does not mount `~/.claude`. Skills are not copied into the checkout or into job artifacts. The Skill tool sees each skill under its directory name.

Agents do not load your user Claude Code setup (`~/.claude`): no global CLAUDE.md, plugins, user skills, agents, hooks, or MCP servers. The checkout's project settings still load. This keeps every agent turn small; the user setup added about 120K tokens per turn. A skill an agent needs, such as `smart-review` for the code review, goes in `skills/` or `overlay.skillPaths`. For a skill installed as a plugin, point `skillPaths` at the plugin's `skills` directory, for example `~/.claude/plugins/marketplaces/<marketplace>/plugins/smart-review/skills`. Settings → Local workflows and skills lists the skills agents will see and warns about a skill folder that is missing or holds no skills, so a typo does not silently drop one.

A launch with skill directories set refuses an installed `@lchase/yak` that drops `skillDirs` while loading workflow YAML, so an older package cannot ignore them. Settings does not accept workflow YAML or skill file bodies.

Kiln also ships skills of its own in `skills/` (`pr`, `code-review`, `tdd`, `show-evidence`, `smart-review`). They are copied unchanged from their sources; see `THIRD_PARTY_NOTICES.md` for licences. A step gets them only when its `agent.skills` list names them, so a step that names nothing carries none of them. The `feature` build step names `tdd`. A launch whose workflow names `skills` refuses an installed `@lchase/yak` that drops `agent.skills`. Settings → Local workflows and skills lists the built-in skills apart from your own.

There is no separate `agents/` directory. In this stack, factory agents are prompt files under `prompts/`.

## Prerequisites

- Node.js >= 22.12 (the `engines` field in `package.json`)
- git
- Claude Code, installed and logged in, for a real run. `adapter: "mock"` does not call a model.
- `gh`, installed and logged in, only when a repo uses `deliver: "pr"`.

Each checkout is a git repo with a commit at `HEAD`. `tick` adds a worktree and leaves uncommitted files in the checkout as they are. The job edits the worktree, on branch `yak/<run-id>`. With the default `deliver: "local"`, Kiln does not push. `deliver: "pr"` pushes that branch and opens a draft pull request. See [Delivery and dependencies](#delivery-and-dependencies).

## Sandbox

Sandbox mode is off. Set it in the kiln config when agent steps should run inside yak's Docker sandbox instead of on the machine. A workflow block overrides the global one field by field. `mode` omitted means off at that layer. `allowDomains`, when set, replaces the list.

```json
{
  "sandbox": { "mode": "docker" },
  "workflows": {
    "investigation": { "sandbox": { "mode": "off" } }
  }
}
```

`image` overrides `yak-agent-sandbox:latest`. Leave it unset to use that tag.

With mode `docker`, tick injects `sandbox: docker` and `allowedDomains` under every agent step in the rendered workflow. The default allowlist is exact hostnames, matched by the proxy as `dstdomain` (a subdomain is not implied):

- `api.anthropic.com`
- `registry.npmjs.org`
- `github.com`
- `api.github.com`
- `codeload.github.com`
- `objects.githubusercontent.com`
- `raw.githubusercontent.com`

That is the Anthropic API, the npm registry, and the GitHub hosts a fetch or install dials. It is not the open internet.

| Step | Where it runs |
| --- | --- |
| feature: spec, build, security, ux, ui, code, standards, merge, evidence, approver | Docker sandbox |
| investigation: explore | Docker sandbox |
| fix: build | Docker sandbox. A pull-request fix uses the same allowlist. |
| review: draft | Docker sandbox. Sandbox on or off, this step has no Bash, Write, or Edit. |
| review: diff | Host. It runs `git diff` from the base to the pull request head and nothing from the pull request. |
| feature: verify | Host. It runs `KILN_TEST` through Kiln's truncate wrapper. Yak's command sandbox does not forward that environment and uses `--network none`. |
| approve gates | Host. A person answers them. |
| feature: land, fix: land | Host. `git commit` uses the host git identity. Publishing the fix branch is the kiln process. |
| Pull request open, `git push`, `gh pr view`, feedback reads | Host kiln process. They are not workflow steps. |
| Pull request conflict: plain merge of the base and test run | Host kiln process. It runs the repo `test` command on the merged tree, outside the sandbox. |

`kiln sandbox` prints the resolved mode, the allowlist, and anything still missing. `kiln sandbox build` builds the images yak ships but does not publish, from the tag that matches the installed `@lchase/yak`:

```bash
docker build -t yak-agent-sandbox:latest https://github.com/lchase/yak.git#yak-v0.8.0:docker/agent-sandbox
docker build -t yak-agent-sandbox-proxy:latest https://github.com/lchase/yak.git#yak-v0.8.0:docker/agent-proxy
```

The agent image is `node:22-slim` plus the Claude CLI at `/app/claude-cli`. It has no git. `kiln sandbox build` adds `git` and `ca-certificates` and tags that result `yak-agent-sandbox:latest` as well. The proxy image is `yak-agent-sandbox-proxy:latest` (squid on port 3128). Yak mounts the worktree at `/workspace` and puts the container on an `--internal` network whose only egress is that proxy.

A linked worktree's `.git` file points at the checkout's common git dir, which is outside that mount. `git` inside the container cannot see the repository until yak mounts that dir too. Land stays on the host, where the worktree link works.

Podman works when `docker` is aliased to `podman`. Yak 0.8.0 falls back from the `bridge` egress network to `podman` when `bridge` is absent. `YAK_SANDBOX_EGRESS_NETWORK` overrides that name.

On macOS, Claude subscription auth lives in the keychain. Yak forwards only `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` into the container, and never a `~/.claude` directory. Kiln checks that one of those variables is set before a sandboxed run. It does not print or write the value.

Outside the sandbox, an unset `CLAUDE_CODE_OAUTH_TOKEN` is allowed: Claude Code can use the keychain. A variable that is set but empty, or a `CLAUDE_CODE_OAUTH_TOKEN` that does not start with `sk-ant-oat`, makes `kiln tick` and `kiln serve` refuse to launch. The message names the variable and does not include the value. A later 401, `Invalid bearer token`, or `Failed to authenticate` in the yak failure or the kiln log is `auth-failed`. That attempt is not retried. The board says `Claude login rejected (401) — check CLAUDE_CODE_OAUTH_TOKEN / claude login, then Retry`. `kiln retry` is the way back after the token is fixed.

```bash
claude setup-token
export CLAUDE_CODE_OAUTH_TOKEN
kiln sandbox build
```

Then set the kiln config to `"sandbox": { "mode": "docker" }`.

`kiln tick` and `kiln serve` name what is missing when sandbox mode is on: the docker binary, the docker daemon, each image, and the credential. They also refuse an installed `@lchase/yak` that does not pass `allowedDomains` from the agent step into the sandbox proxy. `@lchase/yak` 0.8.0 does. An older package drops `sandbox`, `image`, and `allowedDomains` while loading YAML and opens the proxy with only `api.anthropic.com`, so the job would run on the host with the open internet. Kiln leaves that job failed until `kiln retry`, after the installed package is 0.8.0 or newer.

A sandbox or container start flake (the container never started, the daemon was unreachable) is transient and retries with the usual backoff. Any other yak `sandbox-error` is not retried. The card shows the failure detail, and a sandboxed job shows `sandbox · docker`.

## Register repos

```bash
npm install
npm run kiln -- repo add web /absolute/path/to/web --test "npm test"
npm run kiln -- repo add api /absolute/path/to/api --test "npm test"
npm run kiln -- repo list
```

`npm run kiln` builds first. `kiln repo add <name> <path>` writes `~/.kiln/kiln.config.json`. When `KILN_HOME` is set it writes `$KILN_HOME/kiln.config.json`. `--config <file>` writes that file instead, and jobs live in the file's directory. A relative path is stored absolute, resolved from the working directory at add time. `~` is expanded from the home directory. `test` is optional on the entry and required before tick can launch a job in that repo.

`repo add` prints the deliver mode in effect and the command that changes it. The default is `local`, and that default is not written into the file until you pass `--deliver`. `kiln repo add <existing-name> <path> --deliver pr` updates that repo in place: a flag you omit keeps the stored test command, deliver mode, base, `prTitle`, and `branch`. `kiln repo list` prints `deliver local` or `deliver pr` for every repo.

```json
{
  "repos": {
    "web": { "path": "/absolute/path/to/web", "test": "npm test" },
    "api": { "path": "~/src/api", "test": "npm test" }
  },
  "maxConcurrent": 2,
  "adapter": "claude-code"
}
```

`repos` is an open map. Any name is allowed. `maxConcurrent` caps how many jobs may be in flight (default 2). `adapter` is `claude-code` (default) or `mock`.

## Add a job

A job is one workflow run. The workflow name is a file `workflows/<name>.yaml` in the package, or the same kind of file in the kiln home. A local name is listed next to the shipped ones and cannot reuse a shipped name. `feature` is the factory loop. `investigation` answers a spike and stops for a person to approve the findings. `fix` is the pull request feedback run: the same builder, on the open pull request head, committing onto a new `yak/<run-id>` that Kiln fast-forwards onto the existing branch. Bug and security workflows are next.

```bash
npm run kiln -- add feature --repo web --spec spec.md --title "Show a Sunday summary"
npm run kiln -- add feature --repo api --spec api-spec.md --after <job-id>
npm run kiln -- add feature --repo web --jira PROJ-123
npm run kiln -- add feature --repo web --spec spec.md --issue ABC-123
```

`--title` defaults to the first `#` heading in the spec, then the file name. `--issue KEY` stores an issue id matching `KEY-123` (uppercased). `--after` may be repeated. Those jobs must already exist. Kiln copies the spec to `~/.kiln/specs/<id>.md` and writes `~/.kiln/jobs/<id>.json`:

```json
{
  "id": "j20261025020600ab12",
  "repo": "web",
  "workflow": "feature",
  "spec": "specs/j20261025020600ab12.md",
  "title": "Show a Sunday summary",
  "issue": "ABC-123",
  "dependsOn": ["j20261025020500cd34"],
  "source": { "kind": "file", "ref": "/home/dev/specs/sunday.md" },
  "createdAt": "2026-10-25T02:06:00.000Z"
}
```

`dependsOn` is omitted when the job has no `--after`. `issue` is omitted when intake had no key. `stack: true` is set by `--stack` and is omitted otherwise. `source` records which intake created the job. Jobs written before intake omit `source` and still run. State is not stored. The pull request url is not stored on the job; Kiln writes it under `~/.kiln/deliveries/`.

## Intake

Every intake writes the same job: `id`, `repo`, `workflow`, `spec`, `title`, optional `issue`, optional `dependsOn`, and `source`. `source` is `{ "kind": "file" | "prompt" | "tickets" | "jira", "ref": "..." }`. Status prints `source <kind> <ref>` when the job has one. Tick, reconcile, and status do not special-case an intake. The adapters are `src/intake/file.ts`, `src/intake/prompt.ts`, `src/intake/tickets.ts`, and `src/intake/jira.ts`.

### File

```bash
npm run kiln -- add feature --repo web --spec spec.md --title "Show a Sunday summary"
```

This copies the markdown file into the kiln directory. `source.kind` is `file`. `source.ref` is the absolute path of the file that was copied. `--title` defaults to the first `#` heading, then the file name. `--after` may be repeated, and those jobs must already exist.

### Prompt

```bash
npm run kiln -- add feature --repo web --prompt "Show a quiet empty state"
npm run kiln -- add feature --repo api --prompt - < notes.md
```

`--prompt -` reads stdin. The text is stored as that job's spec. The title defaults to the first non-empty line, truncated to 80 characters. `source.kind` is `prompt`. `source.ref` is `inline` for an argument and `stdin` when the prompt is read from stdin. `--title` and `--after` work the same way as file intake. Pass one of `--spec`, `--prompt`, or `--jira`.

### Tickets

```bash
npm run kiln -- import ./tickets --repo web
npm run kiln -- import ./tickets --repo web --workflow feature --context spec.md --dry-run
```

`import` reads a directory of `NN-slug.md` files, the shape a Matt Pocock-style `/to-tickets` pass writes. Each file starts with `# NN: Title`, a `**What to build:**` paragraph, and a `**Blocked by:**` line. That line is followed by `None…` or by bullets such as `- 01: Probe the unconfirmed platform facts`. Kiln matches the `NN` number to a filename in the same directory (`01` and `1` are the same number). YAML front matter is also accepted, with `title`, `type`, `issue`, and `blocked-by` (`blocked-by:` as a list, a flow list, or a single number). `issue` must be a `KEY-123` id. A heading or title that already starts with `ABC-123:`, `ABC-123 `, or `[ABC-123]` sets the same field. A numbered heading such as `# 01: Title` does not. The stored title keeps that prefix; the pull request template strips it.

One file becomes one job. Blocked-by becomes `dependsOn` on the imported job ids. An unknown number is an error that names the ticket file, and no new job is written.

`--workflow` defaults to `feature`. Kiln switches a ticket to `investigation` when the ticket is a spike: front matter `type` is `spike`, `investigation`, or `research` (the word after a colon counts, as in `wayfinder:research`), the title contains spike or probe, or the text says "no product code". A body that only mentions an upstream spike stays on the requested workflow.

`--context` defaults to `spec.md` in the parent of the ticket directory when that file is present. The text is appended to every job spec as a `## Background` section. A context file larger than 40KB is not copied in. The spec names its path instead.

Import is idempotent. The key is the ticket directory plus the filename, stored as `source.ref` (an absolute path) with `source.kind` `tickets`. Running import again on the same directory does not create a second job for a file already imported. The report says how many jobs are new and how many are unchanged. `--dry-run` prints each ticket, its workflow, and its dependencies, and writes nothing.

### Jira

```bash
npm run kiln -- add feature --repo web --jira PROJ-123
npm run kiln -- add feature --repo web --jira PROJ-123 --after <job-id> --dry-run
```

`--jira` reads one Jira Cloud issue over REST API v3 and writes the same job as the other intakes. Pass a key (`PROJ-123`) or a browse URL (`https://example.atlassian.net/browse/PROJ-123`). A board link with `selectedIssue=PROJ-123` works too. A URL whose host differs from the configured Jira base URL is rejected. `source.kind` is `jira`. `source.ref` is the issue key (`PROJ-123`). The job's `issue` is that key. The title is the issue summary. `--title` and `--issue` are not needed. `--title` still overrides the summary. `--issue`, when passed, must be that key. The spec heading stays `# PROJ-123: <summary>`, then a `Source:` line with the issue's browse URL, then the description converted from Atlassian document format to markdown.

Set `JIRA_BASE_URL` (for example `https://acme.atlassian.net`), `JIRA_EMAIL`, and `JIRA_API_TOKEN`. Each value falls back to the optional `jira` block in the kiln config (`~/.kiln/kiln.config.json`, or `$KILN_HOME/kiln.config.json` when `KILN_HOME` is set, or the file passed with `--config`). Environment variables override the block:

```json
"jira": {
  "baseUrl": "https://acme.atlassian.net",
  "email": "dev@example.com",
  "apiToken": "<token>"
}
```

Create a token at <https://id.atlassian.com/manage-profile/security/api-tokens>. Kiln sends it as Basic auth and does not write it into the job, the spec, or error text. A missing value is an error that names `JIRA_BASE_URL`, `JIRA_EMAIL`, or `JIRA_API_TOKEN`. `acceptanceField` is an optional custom field id. When it is set, Kiln reads acceptance criteria from that field instead of looking up a field named Acceptance criteria. The board shows whether the token is set and does not send the value.

A Blocks link where this issue is blocked by another key becomes `dependsOn` when a kiln job with `source` `jira` and that key already exists. Otherwise Kiln prints a warning naming the key and still creates the job. `--after` is merged with those ids. Issue type Spike or Research uses the same rule as a spike ticket and is imported as `investigation`. Running add again for the same key prints the existing job id and creates nothing. `--dry-run` prints the job and writes nothing.

`examples/spec.md` is a fictional spec you can copy.

## Serve

```bash
kiln serve
kiln serve --port 4100 --tick 30
kiln serve --no-tick
kiln --version
```

On startup, `kiln serve` prints the kiln version from this package, the `@lchase/yak` version Node resolves for this process (`unknown` if it cannot be resolved), the Node version, the kiln home, and the board URL. The next line is the tick interval (`every 30s`, or `off` with `--no-tick`), whether the factory is paused or running, and sandbox mode (`off` or `docker`). The last line counts local workflows, prompt overrides, and skill directories. `kiln --version` and `kiln -v` print the kiln version and the yak version.

`kiln serve` listens on `127.0.0.1` only (port 4100 unless `--port` is set). It reads the same derived state as `kiln status` and calls the same approve, reject, retry, add, and import functions. Nothing new is stored.

Before each request and each tick, serve stats the kiln config and reloads it when the mtime or size changed. `kiln repo add`, a sandbox mode change, and `maxAttempts` apply on the next request or tick. Leave serve running. When the file does not parse, serve keeps the last good config and shows one monospace line on the board with the config path and the validation message. That line goes away when the file is valid again. Secret redaction uses the reloaded config.

`/` is the Pipeline board, the one place to follow work. It has five columns: Queued, Running, Needs you, Needs a
hand, and Done. A List | Columns switch at the top right shows the same jobs as a list instead: a band for each job that
needs you, then Needs a hand, Running, Queued, and the newest three Finished, with the phase chain on every job in
flight. The choice is saved in a `kiln-board` cookie; columns are the default, and `GET /?view=list` or
`GET /?view=columns` asks for one explicitly. The header line counts them (`2 running, 2 need you, 1 needs a hand`),
with a pulsing dot while something runs. Every card has its title, which links to the job page, the repo with a small icon in that repo's
color, and the workflow in words. No card has a colored edge: the column, the step track, and the words carry the
state.

- Queued is drawn in launch order, the order the next ticks launch jobs. A card shows its place and why it is
  there: `Next up`, `Ready`, `Waits for <job>` with a lock, or `Held`. It has no step track.
- Running: a step track with one segment per step (finished steps filled, the current step wider and animated,
  later steps dim), then the step name with `step N of M` and how long it has run, then the agent's newest note on
  one line. A quiet job says `quiet for Nm` and a stalled one says `stalled`. A failed job waiting out its
  automatic retry also sits here with `Retrying <time>`; it is not in the needs-you count.
- Needs you: the full track, one sentence (`Pull request #91 conflicts with main`, `Pull request #92 is ready to
  merge`, `Waiting for your decision on the build`), the cost, and Review. Review opens the job page, which has
  Approve, Reject, and Revise.
- Needs a hand: the track with the failed step marked, the reason with a warning icon, the cost, and Retry when Kiln
  can retry the job. A launch blocked on a repo setting links to that setting.
- Done: three lines. The title, the outcome (`Merged #88`, `Landed`, `Rejected`, or `Cancelled`) with the repo,
  then the metrics Kiln has for that job: cost, run time (first `run.started` to last `run.finished`), lines added
  and removed, files changed, and fix rounds (`pr.feedback` rounds, for a job with a pull request). A metric Kiln
  cannot derive is left out, not shown as zero. Lines and files come from the branch diff against the pull request
  base, read once per job while serve runs; once the branch is gone they are left out.

`/inbox` lists everything waiting on a person, most blocking first (the jobs a job holds up, then the longest wait),
with the open item's decision card, failure card, or pull request link beside the list. Each row has a kind chip
(Decide, Merge, Answer for a pull request thread only you can answer, Stuck), an age, a reason, and a one-line
suggestion. `?kind=` filters it and `?job=` opens a row. `/hand` redirects to `/inbox?kind=stuck` (303). The
sidebar has Pipeline, Inbox with the count of jobs waiting on you, then Repos, History, Stats, Today, Triggers, and
Settings. `g i` goes to the Inbox. Repo and workflow chips filter the cards. An empty column can collapse to a narrow strip with its name
written down it; the choice is stored in `localStorage`. On a window narrower than 960px the columns stack and
nothing scrolls sideways. With `prefers-reduced-motion: reduce` the track and the dots stay still. The Repos and
History lists keep one row per job with the stepper, review rounds, and pull request feedback rounds (`CI failed`,
`changes requested`, then `pushed` or `fixed`). Timestamps use the browser's local time; stored values stay ISO
UTC. Add job sits in the sidebar and opens a drawer, not a second page: repo chips, a workflow from the package and from
the kiln home `workflows/*.yaml`, then Prompt, Spec file, Tickets folder, or Jira. An optional issue id (`ABC-123`) is
the same field as `kiln add --issue` for a prompt or a spec. Jira asks for a key or a browse URL and does not show Issue
or Title. Preview fetches the issue and shows the summary as the title. The title starts as the spec's first heading or
the prompt's first line, and stays editable. After lists jobs that are not done. Submit closes the drawer and the new job
shows in Queued on the next poll. A tickets folder can be previewed first; the drawer shows the jobs and the dependency graph and
writes nothing until Add. The file list starts at the selected repo when that path is under the home directory, and
remembers the last directory in `localStorage`. `/board` is the same page. The document title is `(N) Kiln`, where N is
the needs-you count
from the attention view (gates, dead runs, failures with no automatic retry left, and open pull requests). A job
waiting out its backoff is not included, and it does not fire the desktop notification. The page polls every 3
seconds and updates the cards, the counts, and the title in place, without reloading. After you opt in from the
sidebar, a desktop notification fires when that count goes up.

A job's step list (the card's step track, the job page's progress row, and its step sections) names each step once. The
approver agent is "Approver" and your gate is "Your decision". A loop such as `revise` is not listed: its body steps
(Build, Verify, the reviews) are, and a second round shows as `#2` on Build.

`GET /jobs/<id>/findings` renders the approved findings markdown as text. HTML in that file is escaped. The page is read-only.

`GET /api/jobs` and `GET /api/jobs/<id>` return that view as JSON, including the attention sections. `GET /api/status` is that same list plus `repos` (name and path) and `configError` (`null`, or the validation message). `GET /api/jobs` carries those two fields too, and the page polls it every 3 seconds, so a repo added from the CLI shows up on the Add job chips without a separate reload. `POST /api/jobs` adds work through the intake adapters. The body is `{ repo, workflow, title?, issue?, after?, stack?, dryRun?, source }` where `source` is `{ kind: "prompt", text }`, `{ kind: "spec", path }`, `{ kind: "tickets", dir, context? }`, or `{ kind: "jira", key }`. `issue` is an optional `KEY-123` id, the same field `kiln add --issue` stores. With `deliver=pr` the draft title is `[ABC-123] Title` and the remote branch is `ABC-123-slug`. A Jira `key` is `PROJ-123` or a browse URL. The source stores that issue key when `issue` is omitted, and rejects a different key. A tickets import does not take `issue`; each file has its own. `dryRun: true` previews a tickets import or a Jira issue and writes nothing. A Jira preview includes the fetched summary as the title. The response is `{ ids: string[] }`. Spec and ticket paths must be absolute and under the home directory.

`GET /jobs/<id>` is one page that reads top to bottom. A header with one meta line (repo, workflow, started, attempt, cost, job id) and the job actions. A progress row of named pills, one per step in run order: a check when done, an x when failed, a dot while it runs (orange while it waits on you), dimmed before it starts. Steps that run at the same time, such as the five reviews, sit together in one dashed group, each with its own state; a group that has not started is one dimmed pill with a count. The groups come from the run's `workflow.json`, so another workflow shows its own. Then one card: what the job is doing now while it runs, your decision (the approver's and each review's verdict, with Approve, Reject, and Revise) while it waits on you, or the failure and Retry when it failed. Below that, one section per started step, newest first: the running step shows its activity in its own scroll box, which follows the newest line until you scroll up and resumes from "Jump to latest"; "Expand" opens it at full height. A finished step is one line with a "Show activity" disclosure. The diff and the event history are at the end. A side column lists the changed files with line counts, what happens next, and links to the spec, the raw log, and the event history; on a narrow window it moves below. Old links with `?tab=live`, `?tab=changes`, or `?tab=timeline` still open the page and land on that part (`?tab=overview` lands at the top). Any other `tab` value is a 400.

`GET /jobs/<id>/steps/<step>` opens one step in full. The job header stays on top. The workflow's steps run down
the left as links, with the five reviews under a Reviews label; a step that has not started is listed but is not a
link. The selected step shows its round, state, duration, and the agent and model that ran it, the number of
commands it ran and files it edited, then two views. Activity (the default) is that step's events in the same
following scroll box as the job page. Result (`?view=result`) is what the step produced: the spec, the build
summary, the verify output tail and exit code, a review's verdict and findings, or the approver's decision and
reason, read from the latest round. Raw log links to the job's log. Reach it from a step name in the job page's
progress row (a pill links once its step has started) or a step section's heading; the job title links back.
A step the workflow does not have (`revise`, `fix-N`), one that has not started, or an unknown job is a 404. Any
other `view` value is a 400. On a narrow window the step list moves above the step.

Each step that has run shows the model it ran on and what it cost: on its line in the job page's step sections and
in the step view's header, beside the agent. The model is the exact id the step's session recorded on its first
assistant message (`.runs/<run id>/sessions/<step>.jsonl`, for example `claude-opus-5-5`). Until a session records
one, the step shows the workflow's family name marked "(configured)", for example `opus (configured)`. The cost and
token count come from the session's result lines. A step that ran more than once lists each round and its total
(`round 1 $0.40, round 2 $0.25, total $0.65`). A step whose session reports no cost says "cost unknown", never
`$0.00`. Command, gate, and transform steps have no session and show neither. The job total stays in the header's
meta line. "partial" beside it means the steps' amounts do not cover the whole total: an agent step has no recorded
cost, or some spend is not itemized by step (for example an earlier attempt, whose run is not read). No other number
is shown in its place. `GET /api/jobs` and `GET /api/jobs/<id>` carry the same figures as `stepUsage`: one entry per
agent step with `stepId`, `model`, `modelSource` (`session` or `workflow`), `rounds` (`usd`, `tokens`), and the
step's `usd` and `tokens` (set only when every round reported them). A session file is read again only when its size
or modification time changes, and then only the bytes appended since the last read. Secrets are masked, and a model
value that does not look like a model id is dropped.

A job's activity feed (`GET /api/jobs/<id>/activity`) reads plainly. A command that starts with `cd` into the run's worktree drops that `cd`, or shows the subdirectory once (`Ran in packages/kiln: grep ...`), and paths inside the worktree show relative to it. The expanded line has the full original command and the end of its output. Each event has a `role`: `note` for the agent's own words, `action` for tool calls and commands. A running job's view carries `latestNote` and `latestNoteAt`, its newest note, and omits them until the agent writes one. Secrets stay masked in all of these.

`POST /api/jobs/<id>/approve`, `POST /api/jobs/<id>/reject`, `POST /api/jobs/<id>/retry`, `POST /api/jobs/<id>/cancel`, and `POST /api/jobs/<id>/remove` call the same functions as the CLI. Every POST requires the CSRF token embedded in the page (`X-Kiln-CSRF`, or a `csrf` field on the approve forms). A request whose Origin or Host is not this localhost port is rejected. That check also covers `GET /api/fs`. `GET /api/fs?path=` lists directories and `.md` files under the home directory. A chosen `.md` file returns its first 40 lines. Paths outside the home directory, hidden directories, and other files are refused. The page and the stylesheet ship inside the package (`assets/serve.css`, `assets/serve.js`, read from the package root).

A page does not ask GitHub for a pull request's state on every request. The tick reads it with `gh pr view` and the board answers from that for up to 45 seconds, so a merge can take until the next tick to show. A merged pull request is not asked about again while serve is running. `kiln status` and `kiln tick` on the command line always ask.

Approve, Reject, Revise, and Retry on the board show the action in progress on the button and lock the row until the page changes, so one click posts once.

`kiln retry <jobId>` relaunches a failed or dead job with the same launch tick uses, and clears `<kiln-dir>/attempts/<job-id>.json`. A landed job that only failed to open its pull request is delivered again instead. The board's Retry button calls that same function.

By default, serve runs `kiln tick` once when it starts and then every 30 seconds. `--tick <seconds>` changes the interval. `--no-tick` leaves the factory where it is. The tick uses the same lock as `kiln tick`, so a second tick exits with "another kiln tick is running" instead of launching twice. The tick re-reads the config first, so a repo registered while serve is open is launchable on the next tick.

The Jira API token is not rendered. Do not commit checkout paths or job files.

## Triggers

A trigger starts work without `kiln add`. `kiln serve` evaluates triggers on each tick. `kiln tick` does the same pass once. Config is the `triggers` and `routes` arrays in `kiln.config.json`, re-read when the file changes.

Two triggers are built in. `review-requests` is a schedule, cron `0 * * * *` (minute 0 of every hour, local time). `pr-activity` reads Kiln-owned pull requests from the same snapshot the fix loop already fetched. It does not poll a second time. Add a Jira trigger per repo when you want one:

```json
{
  "triggers": [
    { "id": "sample-ready", "kind": "jira", "repo": "web", "every": "5m", "label": "sample", "status": "Ready" }
  ],
  "routes": [
    { "id": "sample-ready", "trigger": "sample-ready", "action": "create", "workflow": "feature", "repo": "web" }
  ]
}
```

`every` defaults to `5m` (`30s`, `5m`, `1h`). `label` and `status` compile to JQL. A `jql` string replaces them. `enabled` defaults to true. The Triggers page shows each trigger's schedule, whether it is enabled, and, for `review-requests`, the label and the two caps. Times on that page are the browser's local time.

Settings (`/settings`) edits triggers, routes, Jira, overlay paths, and the rest of the file. Its sections are listed
down the side: Repos, Limits and retries, Sandbox, Triggers (with routes under them), Jira, Local workflows and skills,
Appearance, and Edit the file. Each has its own address, such as `/settings/triggers`. A bar at the bottom lists unsaved
changes and has Discard and Save changes.

Repos is a table: each repo's name and path, how it delivers ("Pull request to main" or "Local branch"), and its test
command. A repo with no test command says "Not set. Jobs cannot start." Edit opens that repo's form under the table:
the test command, the base branch (shown only for a pull request), "When a job is approved" (open a draft pull request,
or keep a local branch), and a closed "Naming and limits for this repo" section with the pull request title and branch
templates, max attempts, and max fix rounds. Add repo asks for a name and a path first. Remove repo asks on the page,
and the repo stays in the file until Save changes. To rename a repo or change its path, use Edit the file.

Limits and retries and Sandbox are rows with a plain label and one line on what each does. Limits and retries has Jobs
at once, Daily spending cap (in dollars, with what has been spent today; blank means no cap), Stop a silent run after
(in minutes, saved as `stallTimeoutMs` in milliseconds; 0 warns that a hung run will not be stopped), Attempts per job,
Stop after the same failure, Fix rounds on a pull request, Agent (Claude Code, or Mock for testing), and Keep finished
worktrees. Sandbox has a Run agents in Docker switch, which warns when it is off, and Sites agents may reach, one host
per line, with Reset to default list. When the sandbox is on and a run cannot start, the section shows what
`kiln sandbox` reports.

Local workflows and skills lists the skill names agents will see, read from the saved skills folder and extra skill
folders. A folder that does not exist, or holds no `<name>/SKILL.md`, gets a warning that names it as you typed it.
The warning does not stop a save. A blank Skills folder uses the Kiln home `skills` folder, which may be missing, so it
gets no warning. The list and warnings refresh after a save, not while you type.

A cron fires once per slot. While serve was down, startup fires the latest missed slot once and does not replay the ones behind it. A Jira poll that was missed does the same: one search, not one per skipped interval. The router writes `trigger.routed` with a `dedupe` property (`review:<repo>:<number>:<head sha>`, `jira:<trigger>:<issue>`, `pr:<job>:<comment>`). A later tick that sees that value does not create another job. Comments and commits from `kiln`, a `[bot]` login, a `kiln:` subject, or a `Kiln-Job` trailer are ignored.

A failed fire stores `last_error` and `lastErrorAt` under `<kiln-home>/triggers/state.json`, appends `trigger.failed`, and waits for the next slot. It does not retry on the next tick. Pause and the daily dollar cap append `trigger.skipped` with reason `paused` or `capped` and do not queue the fire. A review over the per-fire cap is `burst-cap`. A review that would pass the number of queued or running review jobs is `queued-cap`. Those two are not queued, so the next fire can pick them up. A disable is read again after the pull-request list returns and before each job is created, including the startup fire, so a trigger that is already disabled does not fire.

`review-requests` lists open pull requests where your `gh` user is the requested reviewer and the pull request carries a label (`gh pr list --search 'review-requested:@me label:"kiln-review"'` in each registered GitHub repo). The label defaults to `kiln-review` when `triggers[].label` is omitted. That is opt-in: unlabeled pull requests are not picked. Set `label` on the `review-requests` trigger to use a different one. `repos.<name>.reviewLabel` overrides it for that checkout. One fire creates at most `maxNew` new review jobs (default 3). At most `maxQueued` review jobs may be queued or running at once (default 5). A review waiting on your decision in Needs you does not count. A pull request already drafted at that head SHA is skipped and does not use a slot. The `review` workflow runs a spec gate first, then six independent reviewers in parallel (correctness, security, performance, design, tests, and standards; the method is in each prompt). A host step also fetches the comments already on the pull request. A last step merges the reviews: it dedupes, drops findings the existing comments already raise, drops any finding it cannot confirm by reading the cited line, ranks the rest, and returns findings (severity, file, line, suggested comment). It stops on a gate in Needs you. A review costs about eight agent runs, so lower `maxNew` and `maxQueued` if that matters. A pull request is someone else's code and text, so no review agent has a shell: their tools are Read, Grep, and Glob, and none has the Skill tool, because a skill in the pull request's own `.claude/skills` could shadow a packaged one. The checkout's project settings still load for every agent (see above); sandboxing that is a yak change. A host step runs `git diff --stat` and `git diff` from the base commit (`repos.<name>.base`, or origin's default branch) to the pull request head, with external diff drivers and textconv filters off, and the prompt carries that output, cut at 200KB. A `reviewPrompt` file of your own replaces the correctness reviewer's prompt and reads it as `{{diff.stdout}}`; it must return `{ "findings": "<markdown>" }`. Approving that gate posts the draft as a pull request comment (`COMMENT` only) under your `gh` user: the markdown is the body, and findings with a file and line are inline comments. Kiln does not approve the pull request or merge it. Rejecting or revising the gate does not post. Pause and the daily cap do not post. Posting the same repo, pull request, and head SHA again does not create a second review. A failed post stays in Needs a hand with `review.failed` and does not count as posted. `reviewPrompt` is a path to your own prompt file. Omitted, Kiln uses `prompts/kiln/review.md`.

```json
{
  "triggers": [
    { "id": "review-requests", "kind": "schedule", "label": "kiln-review", "maxNew": 3, "maxQueued": 5 }
  ]
}
```

`kiln cancel --queued` cancels jobs that have not started. `--repo` and `--workflow` narrow it. `POST /api/jobs/cancel` with `{ "queued": true }` does the same for the board. Both are idempotent: a second call cancels nothing new and writes no second `job.cancelled` event. Running, blocked, and finished jobs stay. Cancelling does not delete branches.

`kiln cancel <jobId>` stops one job, whatever it is doing. A queued or blocked job becomes `cancelled`. A running
run has its whole process tree killed, `yak cancel` closes its journal, and it is not retried; the branch stays,
and the next tick removes the worktree (see [Worktree cleanup](#worktree-cleanup)). A gated job's gate is closed
without an approve or reject, and nothing is posted or landed.
An in-review job stops being watched; its pull request stays open for you. A done or rejected job is left alone
and the command says there is nothing to stop. The job file is stamped first and one `job.cancelled` records the
prior state (`was`). Running it again writes nothing and prints `<id> already cancelled`.

`kiln remove <jobId>` deletes Kiln's own records for a job that is not running, approved, gated, or in review: the
job file, its spec copy under the kiln home, its rendered workflow, its attempt and feedback ledgers, its delivery
record, its launch files, and its log. It refuses an active job (`Run kiln cancel <id> first.`) and a job another
job depends on, naming those jobs. `events.jsonl` keeps the job's history and gains one `job.removed`. Git is not
touched: the command prints the `yak/<run-id>` branch so you can delete it with `git branch -D`.

`POST /api/jobs/<id>/cancel` and `POST /api/jobs/<id>/remove` call the same two functions. They need the CSRF
token like every POST, and a GET changes nothing. A job id with `/`, `..`, or any character outside
`A-Z a-z 0-9 . _ -` is rejected by both commands and both routes before any file is read. The job page shows
"Stop job" while a job can be stopped and "Remove job" once it can be removed; each opens an in-page confirm
button before it posts. `kiln ledger` counts a stop of a running, approved, or gated job as `stopped by hand`. A
queued cancel is not counted.

Kiln launches the oldest ready job first, by the time it was added. Three commands change that for a job that has
not started (queued, blocked, or failed and waiting to retry):

- `kiln next <jobId>` moves it to the front. When several jobs have been moved, the most recent move goes first.
  Dependencies still win: a blocked job keeps its front place and launches first once its dependencies are met.
- `kiln hold <jobId>` keeps it from launching and from retrying on its own, across ticks and restarts, until
  released. A held job takes no slot.
- `kiln release <jobId>` ends the hold. The job goes back to where its other ordering puts it.

Each writes one event (`job.prioritized`, `job.held`, `job.released`) and nothing else; the order is read back from
the event log, never from the job file, so a job with no such events launches exactly as before. A running, gated,
in-review, done, rejected, or cancelled job is refused with `kiln: <id> is <state>; <command> only applies to jobs
that have not started`, and nothing is written. A repeat writes nothing: `kiln: <id> already first`,
`kiln: <id> already held`, or `kiln: <id> is not held`. Moving a held job to the front says it is still held; it
keeps that place once released. `kiln pause` still stops every launch, and `kiln cancel` still cancels a held job.

`kiln queue` prints every job that has not started, in the order the next ticks will launch them, one line each:
position, id, repo, title, and why it is there. Due retries come first, then ready jobs, then blocked jobs and retries
that are not due yet, then held jobs. The reason is `moved to front`, `ready`, `waits for <job>`,
`retries at <time>`, or `held`. Prints `queue empty` when nothing is waiting.

`POST /api/jobs/<id>/next`, `POST /api/jobs/<id>/hold`, and `POST /api/jobs/<id>/release` call the same functions.
They need the CSRF token like every POST, reject a bad job id before any file is read, answer 404 for an unknown
job, and return `{ ok, changed, message, job }` for JSON or redirect back for a form. On the board, a job that has
not started shows "Run next" and "Hold" on the Repos list and the job page, and a held job shows "Release" and the
word "Held". The Queued column lists cards in launch order. `kiln ledger` counts a move to the front as
`moved to front by hand` and a hold as `held by hand`. A release is not counted.

Jira search sends `JIRA_API_TOKEN` only as a Basic header in a child process. The token is not written into the job, the spec, or the event log. Polling is the only Jira ingress. A webhook can later call the same issue-to-event function.

## Tick, status, approve

```bash
npm run kiln -- tick
npm run kiln -- status
npm run kiln -- approve <job-id>
npm run kiln -- reject <job-id>
```

`tick` launches at most one ready job and returns. Run it again until nothing is left to launch:

```bash
while true; do npm run kiln -- tick; sleep 30; done
```

A job is ready when its dependencies are met and the number of jobs in flight is under `maxConcurrent`. The default is after merged: every job in `dependsOn` is `done`. `--stack` is met when that one upstream has landed. A rejected gate does not unblock the next job. An ok run with no readable approval does not either. An authentication failure does not either: reason `auth-failed` stays in Needs human until `kiln retry`.

`stallTimeoutMs` (default `900000`, 15 minutes), `maxAttempts` (default `3`), and `maxFixRounds` (default `2`) live in the kiln config. `stallTimeoutMs` of `0` or below turns stall detection off. A running job with no yak journal event, no log output, and no agent session output (the newest mtime under `.runs/<run id>/sessions/`) for that long is killed, process tree included, and marked failed with reason `stalled`. A process that is already gone when `kiln tick` or `kiln serve` starts is `orphaned`. An agent or launch crash is `crashed`. A non-zero exit that is not a gate rejection is `failed`. Those four retry on their own after `10s × 2^(n-1)`, capped at 5 minutes. A rejected gate, a cancelled run, and an ok run with no readable approval do not. After `maxAttempts` the failure is class `budget` and the job is `needs-human`. The same fingerprint does that after `maxSameFingerprint` (default 3) even sooner. A test, build, or type error is class `deterministic` and is not retried. `repos.<name>.maxAttempts` and `repos.<name>.maxFixRounds` override the global caps. `dailyDollarCap`, when set, blocks new runs once today's recorded dollars reach it. `kiln pause` does the same until `kiln resume`. In-flight runs finish. `kiln revise <id> --note <text>` sends a gated job around again with that note in the next prompt. Each attempt is a file under `<kiln-dir>/attempts/<job-id>.json`, so state stays derived. Status prints `attempts`, `reason`, and `next retry` from the same view `readStatus` returns. On the board, a dead card in Needs human shows `attempt N/M` and the reason. A failure that still has a scheduled retry stays in its stage column instead, with `retrying` and the local time.

While a `deliver=pr` job is `in-review`, tick reads that pull request with `gh`: check runs for the head, reviews, and unresolved review comments. The operator's inline comments and unresolved threads count; a top-level note counts only when it starts with `/kiln`, and that prefix is left out of the fix prompt. Comments from `kiln` or a `[bot]` login are ignored, and a resolved thread does not start a round. Pending checks are ignored. A completed failing check on a head that no round has recorded, or review feedback newer than the last round, starts `workflows/fix.yaml` with `yak run --from` that head. The prompt is the original spec plus the failing check names (with a short log excerpt) and the review comment bodies, including file and line. The agent commits on `yak/<run-id>` and does not push. Kiln fast-forwards the open pull request branch. It does not open a second pull request, force-push, merge, approve, or comment. The same head and the same feedback do not start two runs. Each round is a file under `<kiln-dir>/feedback/<job-id>.json`. A stall or crash during a fix uses the attempt ledger above. After `maxFixRounds` the job is `needs-human` with reason `feedback-exhausted`. Feedback Kiln cannot classify is `needs-human` with reason `feedback-ambiguous`. A fix run that commits nothing leaves the pull request head where it was, so the same failing check would be seen again and no round could start. That round is recorded as `unchanged` (shown as `no change`) and the job is `needs-human` with reason `feedback-no-change`. Fix or re-run the pull request yourself, or reject the job. A conflict with the base is feedback too: when `gh pr view` says `mergeable` is `CONFLICTING`, Kiln first merges `origin/<base>` into the branch itself, with no agent, runs the repo test command, and pushes that merge commit. When the merge conflicts or the tests fail, a fix round tells the agent to merge the base, resolve the conflicts, and run the tests. Kiln only merges: it never rebases and never force-pushes. The board shows `Conflicts with <base>, fixing` while that happens, and the job is not in Needs you. After `maxFixRounds` the job is `needs-human` with reason `pr-conflict` and the conflicting files. `kiln retry` clears that stop. The person merges the pull request. With `answerReviews` on (top level or per repo, off by default), Kiln also writes to the pull request after a round: a reply in each thread it fixed or declined, a resolved fixed thread, one status comment, and a revised summary. The summary is the plain-language opening of the description, kept between `<!-- kiln:summary -->` markers. When the fix agent returns `prSummary` because its change made that opening wrong, Kiln replaces only the text between the markers, once per round. A description with no markers (a pull request opened before they existed) or an opening someone edited by hand is left as it is.

`npm run kiln -- status` lists jobs across repos. When a job has `source`, status prints `source <kind> <ref>`. For `needs-human` it prints `approve: kiln approve <id>` and `reject: kiln reject <id>`. Run those as `npm run kiln -- approve <id>` and `npm run kiln -- reject <id>`. `kiln status <job-id>` also prints one line per agent step that has run, with its model and cost (`step build claude-opus-5-5, round 1 $0.40, round 2 $0.25, total $0.65, 1600 tokens`); `kiln status` with no id does not. For `done` and `in-review` it prints the branch. `deliver=local` prints `branch yak/<run-id>`. `deliver=pr` prints the remote branch name recorded on the delivery, and the pull request url once one exists. `auth-failed` prints `Claude login rejected (401) — check CLAUDE_CODE_OAUTH_TOKEN / claude login, then Retry`. For an investigation whose findings file exists, it prints `findings <path>`. That path is `findingsPath` on the same status view `kiln serve` renders, and the console links it. For `blocked` on a dependency id that has no job file, it prints `blocked on missing job <id>`. While an upstream pull request is open, it prints `waiting for PR #N to merge`. `npm run kiln -- retry <id>` relaunches a failed or dead job, or delivers again when the only failure is opening the pull request, and clears the attempt ledger.

`npm run kiln -- ledger` prints today's recorded dollars against `dailyDollarCap` (or `no cap`) and counts human interventions from `<kiln-home>/events.jsonl`: a rejected gate, a job retried by hand, an edit noted on a gate answer, and a needs-human stop. `--since 7d` (also `12h`, `30m`, `45s`, or an ISO time) keeps events at or after that instant. `--repo <name>` limits the count to one repo. A failed append is reported and does not fail the job. `GET /api/events?job_id=` on `kiln serve` returns that job's lines. A pull request body gains a short Evidence section from the same lines, with tokens and secret env values masked.

State is derived from the yak journal, the gate files, and (for `deliver=pr`) `gh pr view`:

| State | Meaning |
| --- | --- |
| `queued` | Dependencies are met, and the job has not started |
| held | Not a state: a held job keeps its derived state (`queued`, `blocked`, or `failed` awaiting retry). It never launches or retries on its own and takes no slot. Status prints `held`, `kiln queue` prints reason `held`, and the board says "Held" |
| `cancelled` | Any job that was not done or rejected, stopped by `kiln cancel`. Tick does not launch, retry, deliver, or watch it. Dependents, after-merged and stacked, stay `blocked`. Its worktree is removed; a branch is deleted only when no commit is lost |
| `blocked` | An after-merged dependency is not `done`, or a stacked dependency has not landed. A missing job id is named |
| `running` | Yak is alive, or the launch process is alive and has not written a journal |
| `needs-human` | A gate is open, feedback is exhausted, ambiguous, or a fix run changed nothing, the pull request still conflicts with its base after `maxFixRounds`, the attempt cap is used, or the same fingerprint has failed `maxSameFingerprint` times. `kiln retry` clears an attempt-cap, fingerprint, or `pr-conflict` stop. `kiln revise --note` sends a gate back with a note |
| `approved` | The gate says approve and the run has not finished. This still holds a slot |
| `rejected` | The run finished ok and the gate says reject |
| `failed` | The run failed, the launch died before a journal, the run finished ok with no readable approval, a pull request could not be opened, a Claude login was rejected (`auth-failed`, not retried), or a transient failure is waiting to retry |
| `dead` | A journal whose process is already gone, before the next tick records it. Status prints the cancel command when a process is gone |
| `in-review` | `deliver=pr` and the run has landed. The pull request is open, or the next tick still has to open it |
| `done` | `deliver=local`: the run finished ok and the gate says approve. `deliver=pr`: that pull request has merged. An investigation is `done` when the gate says approve, including when the repo is `deliver=pr`. It does not enter `in-review` |

## Worktree cleanup

Every run gets its own git worktree at `<checkout>/.yak/worktrees/<run-id>` on branch `yak/<run-id>`. After each
tick, Kiln removes a run's worktree once nothing will use it again:

- the job is `done` (merged, or landed with `deliver: local`), `rejected`, or `cancelled`;
- the run failed or died and is not live, including an earlier attempt that a retry or revise replaced;
- a fix run whose round has settled (pushed or fixed);
- the run landed with `deliver: pr` and its branch was pushed for the pull request. Fix rounds cut their own
  worktree from the pull request head.

A worktree stays while its run is alive, waiting on a gate, launching, part of a fix round in progress, or landed
and still waiting for Kiln to push it. A directory under `.yak/worktrees/` that no Kiln job owns (including runs of
a job removed with `kiln remove`) is never touched. `.runs/<run-id>` journals always stay.

No work is lost. A dirty worktree is first committed to its own `yak/<run-id>` branch as a snapshot commit by
`kiln <kiln@localhost>` whose message says Kiln made it and why. Kiln never pushes that commit. Ignored files such as
`node_modules` are not saved. After the worktree is removed, `yak/<run-id>` is deleted only when its tip is on a
remote or is an ancestor of the base branch (the pull request base, else the checkout's `HEAD`). A branch with a
commit found nowhere else stays, and so does a branch a not-yet-launched `--stack` job will be cut from. A failed
snapshot or `git worktree remove` (a locked worktree, for example) keeps the worktree. Each outcome is recorded once
in the event log as `worktree.cleaned` or `worktree.kept`, with the reason, the snapshot sha, and whether the
branch was deleted. A snapshot keeps every untracked, non-ignored file the agent left, so a stray `.env` or
credentials file can end up in a kept local branch; check snapshot branches before sharing them. Once a branch is
gone, the job page says its changes are no longer available locally.

```bash
npm run kiln -- clean                  # list every worktree, its size, job, state, and what would happen
npm run kiln -- clean --apply          # remove the ones listed as removable
npm run kiln -- clean --repo web       # limit to one registered repo
```

`kiln clean` with no flags changes nothing. `--apply` removes exactly the entries it listed as `remove` or
`snapshot-remove`; a second run removes nothing. Set `"keepWorktrees": true` in the kiln config (or tick Keep
worktrees in Settings) to stop the tick from removing anything. `kiln clean --apply` still removes when it is set.

## What a feature job runs

`npm run kiln -- tick` starts `yak run --isolation worktree --from <sha>` in the repo, tagged `kiln:<jobId>`, with logs in `<kiln-dir>/logs/<jobId>.log`. Kiln passes `title`, the spec text as `description` and `acceptance`, `baseRef` (the commit the worktree is cut from), and `runNonce`. For `deliver=local` that commit is checkout `HEAD`. For `deliver=pr` it is `origin/<base>` after `git fetch`, or the upstream branch tip when the job is stacked. The test command is `KILN_TEST`. `--from` is that same commit. Yak cuts the worktree from it and leaves the checkout's `HEAD` and files where they are.

The job runs the factory loop from Lawrence Chase's factory plugin v0.7.0 (MIT), copied from commit `4c84a2ce7fbde5ac298c0de9f0b90141eac4ed98`: spec, then up to two rounds of build, verify, the security, ux, ui, code, and standards reviewers, and one merge step, then an evidence step, the approver, a human gate, and a commit. The prompts in `prompts/factory/` are those agent files, copied verbatim. `prompts/kiln/` maps the factory's job-folder files onto the artifacts yak passes in. `npm run kiln -- tick` writes a per-run copy of the workflow under the kiln directory, with absolute prompt paths, before it starts yak.

Verify runs the repo's `test` command with `failOn: never`. Stdout and stderr stored from verify are cut to the last 200 lines or 20KB. One round is build, then verify, then the five reviewers, then the merge step. The loop asks for `concurrency: 5`, but yak runs at most 4 steps at once, so the fifth review starts when one of the first four finishes. Build stays first. The approver runs after the loop. Each reviewer needs `spec`, `build`, and `verify`, and inherits `input` so the preamble can still read `baseRef`. The reviewer prompts run `git diff <main branch>...HEAD`, so Bash stays. The kiln preambles tell them to use the verify output and not re-run tests, builds, or anything else that writes. Yak 0.8.0 still warns: it treats Bash as write-capable (`WRITE_CAPABLE_TOOLS` in `src/ir/validate.ts`) and has no way to mark a shell step read-only. The only fixes yak offers are `concurrency: 1` or dropping Bash. Neither is right here. Parallel reviews stay, and silencing that warning needs a yak change. The `code` review runs the `smart-review` skill and the `standards` review runs Matt Pocock's `code-review` skill (Standards and Spec axes, no sub-agents), both from the built-in skills. The merge step (`prompts/kiln/merge.md`) reads the five reviews, combines findings that describe the same problem, drops any `[must]` or `[should]` it cannot confirm by reading the cited code, and ranks the rest. It returns `verdict`, `markdown` (what the next build and the approver read), and a structured `findings` list (`severity`, optional `file` and `line`, `summary`, `lenses`). `CHANGES` means a confirmed `[must]` is left. A `CHANGES` merge verdict, a `BLOCKED` build, or a non-zero verify starts another build, at most twice. The loop then continues to the approver. The evidence step (`prompts/kiln/evidence.md`, skill `show-evidence`) runs after the loop. It writes 1 to 5 claims from the spec, proves each by running something that already exists, scores each PROVEN, FAILED or NOT-EVIDENCED, and leaves the worktree unchanged. The approver reads it (a FAILED claim means ESCALATE) and uses the `pr` skill for its summary. The pull request body shows the claims table under Evidence. After an approved gate, the run commits on `yak/<run-id>` with message `kiln: <title>`. A reject skips that commit. `adapter: "mock"` reads fixtures at `test/fixtures/kiln-feature/<step>.json` and does not call a model.

The first launch adds `.runs/` and `.yak/` to that checkout's `.git/info/exclude`.

## What an investigation job runs

A spike, probe, or research ticket runs `workflows/investigation.yaml`. One agent explores the worktree. It may run commands and scripts. It must not change product code: the step has no Write or Edit tool, and the prompt forbids creating, editing, deleting, committing, and pushing. The agent returns a markdown document with four sections: Questions, Answers (each answer includes evidence: file paths and command output), Unconfirmed, and Implications for dependent tickets.

The run then suspends on a human gate. There is no build, review, verify, or land step. `npm run kiln -- approve <job-id>` stores that markdown at `<kiln-dir>/findings/<job-id>.md` and the job is `done`. Writing the same text again does not change the file. `npm run kiln -- reject <job-id>` is `rejected` and writes no findings file. A rejected investigation does not unblock a dependent.

`deliver=pr` does not change this. Kiln does not push the investigation branch and does not run `gh pr create`.

A job that came from a Jira issue (`kiln add ... --jira KEY`) is also written back to that issue. After the gate is approved, the workflow's last step, `post-result`, runs `kiln post-result <job-id>` on the host: Kiln posts the findings as one formatted comment (cut at a paragraph break to stay under Jira's size limit) and attaches the full markdown as `<KEY>-findings.md`. Secrets are masked first. The agent never sees the Jira token. The token needs permission to comment and attach, which `kiln add --jira` alone does not. A failure does not fail the run: it is recorded as `jira.failed` on the job's activity, and `kiln post-result <job-id>` tries again and posts only the part that is missing (`jira.posted` marks each part that landed). A job from any other source posts nothing. The step is plain workflow YAML, so a workflow of your own can add the same step.

A later job whose `dependsOn` includes that investigation receives the findings in the spec yak sees. Kiln appends a `## Findings from <title>` section for each investigation dependency. The copy under `<kiln-dir>/specs/` is left as it was. After merged still waits until the investigation is `done`. `--stack` onto an investigation is an error: there is no branch to target.

`adapter: "mock"` reads `test/fixtures/kiln-investigation/explore.json` from the checkout. The prompt is `prompts/kiln/investigation.md`. The published package includes `prompts` and `workflows`.

## Delivery and dependencies

`deliver` is set on the repo. The default is `local`: the job is `done` when the run lands on `yak/<run-id>`, and Kiln does not push. Existing repos and tests stay on that path. `kiln repo add` prints that mode. `kiln repo list` shows it. The board card does too.

```bash
npm run kiln -- repo add web /absolute/path/to/web --test "npm test" --deliver pr --base main
```

`deliver` is `local` or `pr`. `base` is the pull request base branch. When `base` is omitted, Kiln uses origin's default branch, from `refs/remotes/origin/HEAD` after `git fetch`. Running `repo add` again for the same name updates the entry in place.

With `deliver=pr`, the tick after an approved land pushes the local `yak/<run-id>` ref to a readable remote branch and runs `gh pr create --draft --head <that name>`. Yak keeps the local branch. The delivery record stores the remote name, and later ticks, including a fix round that fast-forwards the open pull request, use that name. A name already recorded for this run is reused, including an older record that stored `yak/<run-id>`.

The default remote name is `<issue>-<slug>` when the job has an issue, and `kiln/<slug>-<short id>` otherwise. `slug` is the title in kebab case, at most 50 characters, with a leading issue prefix removed. `short id` is the four hex digits at the end of a kiln job id. A remote branch that already points at a different commit gets `-<short id>` appended, or the full job id when the short id is already on the name. A branch that already points at this commit is ours.

The default pull request title is `[ABC-123] Title` when `issue` is set: template `[{issue}] {title}`. Before that template is applied, a leading `ABC-123:`, `ABC-123 `, or `[ABC-123]` is stripped, so a Jira `KEY: summary` title is not written twice. Set `prTitle` on the repo (`{issue}`, `{type}`, and `{title}`) for another convention. A template that uses `{issue}` applies only when the job has an issue, and a job with no issue keeps its title. A template without `{issue}` applies to every job. `{type}` is the approver's `changeType` (`feat`, `fix`, `docs`, `test`, `refactor`, or `chore`), and with `{type}` in the template a leading imported ticket number such as `01: ` is dropped from `{title}`. When the approver gave no change type (an older run, or the fix workflow), a `{type}` template falls back to the default title, so no literal `{type}` shows. Set `branch` (`{issue}`, `{slug}`, `{jobId}`) for another remote name.

```json
"web": {
  "path": "/absolute/path/to/web",
  "test": "npm test",
  "deliver": "pr",
  "base": "main",
  "prTitle": "[{issue}] {title}",
  "branch": "{issue}-{slug}"
}
```

For a repo released by release-please, `"prTitle": "{type}: {title}"` gives titles like `feat: Run a job next`, so Kiln's pull requests land in the changelog without a rename at merge.

The body starts with the approver's plain-language summary when it wrote one (`prSummary`), then the spec's first paragraph, the line `Kiln job: <id>`, the security, ux, ui, code, standards, merge, and approver verdicts, and the evidence claims table. The branch, pull request number, and url are written to `~/.kiln/deliveries/<job-id>.json`, not the job file. A later tick looks up an existing pull request for that remote branch and does not push when origin already has the same commit. Deleting the delivery file and ticking again finds that pull request by the remote name. Kiln does not merge, and it does not push the base branch. An investigation is not delivered this way: approve stores findings and the job is `done`.

If `gh` is missing or not authenticated, that job becomes `failed` and status prints what to run (`gh auth login`, then `kiln tick`). The rest of the tick still runs. The next tick tries again.

`done` for `deliver=pr` is `gh pr view --json state,mergedAt`. A squash merge counts. Kiln does not ask git whether the landed commit is an ancestor of the base.

### After merged and stacked

The default is after merged. A job stays `blocked` until every upstream is `done`. Status says `waiting for PR #N to merge` while an upstream pull request is open. A `deliver=pr` worktree is cut from `origin/<base>` after `git fetch`, not from checkout `HEAD`.

`--stack` on `kiln add` or `kiln import` waits for one upstream to be approved and landed, then cuts the worktree from that upstream's local `yak/<run-id>` branch. The pull request targets the upstream's remote branch name. `stack` with any count other than one dependency is an error at add time, and the upstream job has to be in the same repo. Stacking onto an investigation is an error, because that job does not land a branch. Stacked work does not wait for the upstream pull request to merge.

```bash
npm run kiln -- add feature --repo web --spec spec.md --after <job-id> --stack
npm run kiln -- import ./tickets --repo web --stack
```

## Not included

No requirement refinement. Bug and security workflows are not in this repo yet. Kiln does not merge, approve, or comment on pull requests, and it does not push the base branch.
