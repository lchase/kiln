# MicroVM sandbox spike (shuru)

Findings from a hand spike on 2026-12-05 of [shuru](https://github.com/superhq-ai/shuru) as a local sandbox for Kiln's
agent steps. It backs `ROADMAP.md` items 1 and 2. Read this before building the `microvm` provider. Nothing here is
shipped code: every result came from running `shuru` by hand against throwaway repos and one real model call.

Tested with shuru 0.13.0 on macOS (Apple Silicon), the `claude-code` recipe pinned to Claude Code 2.1.312, and the
Claude Agent SDK from this repo's `node_modules`.

## Why look at it

This machine ran with `sandbox.mode: "off"`: every agent step and every `verify` ran on the host with the operator's
credentials. Docker works only through a Podman alias and still leaves `verify` on the host. Shuru runs each step in a
microVM (its own Linux kernel, Apple's Virtualization.framework), which is stronger isolation than a container and
needs no separate proxy container.

## What was read

Not everything. I used `--help`, the website examples, hands-on runs, `docs/rfcs/0012-guest-api.md` (the stdin and
process sections) and the `@superhq/shuru` README and source. RFC 0012 describes `shuru-node`, a Linux agent that is
still a draft, so it is not the macOS CLI used here. Still unread and likely relevant: 0004 (guest services), 0005
(recipes), 0013 and 0002 (secrets), 0015 (run as user), 0009 and 0010 (snapshots and fast boot).

## What was confirmed

- A VM boots in about 1.2s from the base image and 0.7s from a checkpoint. The disk resets on every run.
- Network is off by default. `--allow-net --allow-host <host>` is an egress allowlist: `api.github.com` answered 200
  and `example.com` was blocked. `--allow-host` alone, without `--allow-net`, allowed nothing.
- `--secret NAME=ENV@host` reads `ENV` from the host process environment. The guest sees a placeholder
  (`shuru_tok_...`), and shuru's proxy swaps in the real value only on requests to the named host. A request to
  `httpbin.org` showed the real value arrive upstream while the guest only held the placeholder.
- Mounts are `--mount HOST:GUEST[:ro|:rw]`, read-only by default. `:rw` needs `--allow-host-writes`. Writes to a
  read-only mount stay in the guest and never reach the host.
- Mounts must sit under the directory `shuru` is run from ("outside the current working directory" otherwise).
- The official `claude-code` recipe is pinned and checksummed, takes credentials only at runtime, and ships `git` and
  `ripgrep`. The base image has only `git` and `curl`: no node, python or `gh`.
- A real step worked. `claude -p` in the VM, with the OAuth token supplied only through `--secret`, created a file in
  the worktree (it appeared on the host), streamed `stream-json` events live, and cost about $0.03.
- Shuru also ships official `browser` (headless Chromium, DevTools port) and `docker` recipes. The browser one is a
  candidate for `ROADMAP.md` item 26.

## What did not work, and what to do

- **`shuru run` does not forward host stdin, but shuru's TypeScript SDK does.** Six variants hung or returned nothing
  through the plain CLI: `echo hi | shuru run -- cat`, a pipe into `read`, a file redirect, `head -c`, `< /dev/null`
  into `cat`, and a here-string. The website examples (`shuru run -- echo ...`) only use stdout, which streams fine
  line by line, so they do not contradict this. Yak's `claude-code` adapter drives the CLI over stdin and stdout
  through the Agent SDK, so a `spawnClaudeCodeProcess` that just spawns `shuru run` never produced a message.
  `@superhq/shuru` 0.6.0 (`Sandbox.start({ from, mounts, secrets, network, allowHostWrites, user })`, then
  `sb.spawn(cmd)` with `proc.write()`, `proc.on("stdout")` and `proc.kill()`) does work: a `cat` echoed two separate
  writes back live. It drives a hidden `shuru run --stdio` mode, ships TypeScript source and uses `Bun.spawn`, and its
  handle has no stdin-EOF call. So the adapter swap is a shim: a `spawnClaudeCodeProcess` that returns an object
  whose `stdin`, `stdout`, `kill` and `exit` map onto the SDK's process. **Tested and it works** (see "The shim
  test" below). Not yet tested: running the SDK from Node (yak is Node 22) instead of Bun.
  The fallback is a one-shot `claude -p` per step (the call below). A one-shot call prints "no stdin data received in
  3s" unless stdin is `< /dev/null`.
- **Claude refuses `--dangerously-skip-permissions` as root.** The recipe image has no normal user. Derive a
  checkpoint with one (see below) and run as it with `runuser -u agent --` (`shuru run --user` needs a user that
  exists in the image).
- **Git writes fail as a non-root user with a read-only `.git`.** With the repo's common `.git` mounted read-only,
  `add`, `commit`, `stash`, `mv`, `checkout -b`, `restore` and `reset` all fail with "Unable to create ...
  index.lock: Permission denied". Reads (`status`, `diff`, `log`, `branch`) work. As root a commit appears to work but
  lives only in the guest layer and is lost. Keep `.git` read-only (a read-write mount would let the agent rewrite
  hooks and refs) and let the host commit.
- **Reviewers would see an empty diff.** Kiln's reviewers run `git diff <base>...HEAD`, and the feature workflow only
  commits in `land`, after approval. With agent commits impossible, that diff is empty and `git diff <base>` misses
  new files. Add a host `command` step (`git add -A && git commit`) after each step that writes, and tell agents in
  sandboxed mode not to commit. `prompts/factory/builder.md` and `prompts/kiln/fix.md` currently tell them to.
- **Long host paths as mount targets were unreliable.** The same command mounted the worktree at its host absolute path
  in some runs and left it missing in others. Mounting at fixed guest paths (`/gitdir`, `/work`) worked every time.
  A worktree's `.git` file holds the host absolute path, so symlink that path to `/gitdir` inside the guest.

## The shim test

`query()` from the Agent SDK in this repo, run under Bun, with `spawnClaudeCodeProcess` returning an object backed by
`Sandbox.spawn(["/opt/claude-code/claude", ...spawnOptions.args], { cwd: "/work", env })`. The sandbox started from
`kiln-agent` as user `agent`, with `/work` mounted `:rw`, `network.allow: ["api.anthropic.com"]` and the token only
as a `secrets` entry. The prompt asked for a file. Result: `subtype: success`, the file appeared on the host, about
1.2s to boot the VM, 4 to 5s to finish, $0.004 to $0.07 per run. Details that mattered:

- `stdin` is a `Writable` whose `write` calls `proc.write()`. The SDK sends the prompt and control messages that way.
- `stdout` is a `PassThrough` fed by `proc.on("stdout")`, ended on `proc.on("exit")`.
- Pass only `CLAUDE_CODE_ENTRYPOINT` and `CLAUDE_AGENT_SDK_VERSION` and a `HOME` into the guest. Do not forward the
  host environment.
- **The missing stdin EOF does matter.** The SDK closes stdin after the result and expects the CLI to exit. The shuru
  handle cannot close stdin, so the CLI stayed up and the script hung. Fix: in the `Writable`'s `final`, kill the
  guest process. That exits it with 143 and the SDK then throws "exited with code 143" after the result was already
  delivered. The shim should report exit code 0 when the exit follows its own stdin close. That mapping is untested;
  until it is, keep an already received result in a try/catch.
- The SDK's stderr is not part of `SpawnedProcess`, so log the guest's stderr from `proc.on("stderr")` yourself.

## A full Kiln job

A `feature` job on a throwaway repo (one commit, a spec for a small shell script, `sh test.sh` as the test command,
delivery `local`, `sandbox.mode: microvm`, a scratch Kiln home) ran spec, build, verify, five reviewers, merge,
evidence, approver and land to `done` for about $1.01 and one round. Checked in the run:

- The builder wrote the files and never tried to commit, following the "Git in this run" note. The host verify
  wrapper made the commit (`kiln: <title>`) before the test ran, and the test passed on the host.
- A reviewer ran `git diff <base>` inside the VM and saw the new files, so reviewers do not get an empty diff.
- The approver's decision, the gate and `kiln approve` (land, then `finished: ok`) worked. Delivery was local, so the
  result is a `yak/<run-id>` branch and `main` is untouched.

It found one bug the unit tests could not. Kiln mounts its built-in skill directories and yak a private wrapper, and
both usually live outside the repo. shuru only mounts directories under the one it runs in, so the common parent of
all mounts became `/`, where shuru refuses: `cannot use mounts when the current working directory is '/'`. The
provider now copies those directories under the repo (`.yak/sandbox-skills/<id>`, removed afterwards) and mounts the
copy at the original path.

Not covered: a repo that needs a real toolchain, which waits on the shared `kiln-dev` checkpoint (roadmap item 2).

## How to reproduce

Build the images once (about 8 minutes for the recipe, seconds for the second):

```
shuru checkpoint create claude-code --recipe claude-code --yes
shuru checkpoint create kiln-agent --from claude-code -- sh -c 'useradd -m -u 1000 agent'
```

Run one real step. `$WT` is a linked worktree, `$GITDIR` is the repo's `.git`, and the command must run from a
directory that contains both. `SPIKE_TOK` holds the token, which is never written to the command line or a log:

```
SPIKE_TOK="$(cat <token file>)" shuru run --from kiln-agent --allow-host-writes --allow-net \
  --allow-host api.anthropic.com \
  --secret CLAUDE_CODE_OAUTH_TOKEN=SPIKE_TOK@api.anthropic.com \
  --mount "$GITDIR":/gitdir --mount "$WT":/work:rw -- sh -c \
  "mkdir -p $(dirname "$GITDIR") && ln -s /gitdir $GITDIR; cd /work && \
   exec runuser -u agent -- /opt/claude-code/claude -p '<prompt>' \
   --output-format stream-json --verbose --max-turns 4 --dangerously-skip-permissions" < /dev/null
```

A long-lived token comes from `claude setup-token`. The token file was created with `umask 077` and deleted after the
run. The two checkpoints take about 1.3 GB (`shuru checkpoint list`, `shuru checkpoint delete <name>`).

## Not yet checked

- A toolchain checkpoint per repo, and running `verify` in the VM with a test suite that needs the network.
- Structured output (`--json-schema`), session resume (`--resume`) and the tool allowlist through the one-shot path.
- Whether the build prompt includes `prompts/factory/builder.md` (`build.md` points at "the factory instructions").
- The shim with exit code 0 on its own stdin close, and a real step with schema output, `--resume` and the tool
  allowlist through the SDK path (the SDK builds those flags itself, so they should pass through).
- Running the shuru SDK from Node, or driving `shuru run --stdio` directly (its protocol is not documented here).
- Shuru's stability: it is at v0.13 and the recipe format is an RFC.
