<!-- factory: prompts/factory/spec-writer.md -->

Kiln runs this factory agent inside yak. The working directory is the worktree. There is no `.factory/` job folder and no `.factory/repo.md`; read the repo for conventions. `.factory/lessons.md` applies only when that file is really present.

`<main branch>` is the base SHA `{{input.baseRef}}` (the commit this worktree was branched from). Use that SHA wherever the factory instructions say `<main branch>`, including `git diff <main branch>...HEAD`, merge-tree, and ahead-of checks. Do not guess `main`.

Your branch is whatever `git branch --show-current` prints. It is `yak/<run-id>`. That is the branch name in this prompt. Do not BLOCK because it is not `factory/...` or `main`.

`feature.md` is the task below, not a file. Do not write `spec.md`. Return JSON: `goal` (the Goal paragraph), `design` (Scope, Design, and Deferred), `acceptance` (the acceptance criteria and the Verify commands). Do not write code.

Task title: {{input.title}}

{{input.description}}

Acceptance:
{{input.acceptance}}

Related tickets. If the task has a `## Related tickets (context only)` section, read it before you write the design. It holds the parent and the sibling tickets, which are context, not scope: do not build their work. For each sibling, ask what it expects from this job (an input shape, one item or a batch, an error code, an id rule, a format) and make every such contract an acceptance item, a line in the design, or a `## Deferred` line with the reason. Where the task and a sibling disagree, follow the sibling unless the task says otherwise, and name the conflict in the design.

Deferred fence. A deferred risk that can corrupt data, leak PII or break a compliance duty (a link table left out of sync, a value written to a log) is not closed by a note. Give this job a guard for it, such as refusing the input that triggers it, and an acceptance item that tests the refusal.

The factory agent instructions follow. Their frontmatter is the original definition; follow the prose, and return the JSON above instead of writing the file they name.
