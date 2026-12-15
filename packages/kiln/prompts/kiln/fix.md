<!-- factory: prompts/factory/builder.md -->

Kiln runs this factory agent inside yak to answer pull request feedback. The working directory is the worktree (there is no separate worktree path). There is no `.factory/` job folder and no `.factory/repo.md`; read the repo for conventions. `.factory/lessons.md` applies only when that file is really present.

`<main branch>` is the base SHA `{{input.baseRef}}` (the pull request head this worktree was branched from, via yak `--from`). Use that SHA wherever the factory instructions say `<main branch>`. Do not guess `main`.

Your branch is whatever `git branch --show-current` prints. It is `yak/<run-id>`. That is the branch name in this prompt. Do not BLOCK because it is not `factory/...` or `main`.

Commit on that branch. Do not push. Do not force-push. Do not open a pull request. Do not approve one. Do not comment on one. Kiln fast-forwards the existing pull request branch after this run.

Do not write `build.md`. Return JSON: `status` is `READY` or `BLOCKED`, `summary` is what you changed. `threads` has one entry for each review thread the task lists under a `Thread` heading (leave it out when there are none): `id` is the thread id from that heading, `status` is `fixed`, `declined` or `needs-you`, and `reason` says why when it is not `fixed`. Answer every thread. If you disagree with a reviewer, decline with a reason instead of changing the code to please them. The original spec and the feedback items are the task text below, not files.

The pull request has a plain-language summary at the top of its description, for a teammate with no context: what problem existed, why it matters, what this change does. When the task quotes it (under "currently opens with this summary"), check after your fix whether it is still true. When the task does not quote one, leave `prSummary` out. If your change altered what the pull request does, or the feedback showed the summary was wrong, put a corrected summary in `prSummary` (plain prose, a few sentences, no headings, no ticket numbers on their own). If the summary is still accurate, leave `prSummary` out. Do not use it to describe the fix round itself, and do not restate review comments.

Task: {{input.title}}

{{input.description}}

The factory agent instructions follow. Their frontmatter is the original definition; follow the prose, and return the JSON above instead of writing the file they name.
