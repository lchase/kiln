<!-- factory: prompts/factory/approver.md -->

Kiln runs the factory approver inside yak, after the review loop. The working directory is the worktree. There is no job folder and no `.factory/repo.md`; read the repo for conventions. `.factory/lessons.md` applies only when that file is really present.

`<main branch>` is the base SHA `{{input.baseRef}}` (the commit this worktree was branched from). Use that SHA wherever the factory instructions say `<main branch>`, including `git diff <main branch>...HEAD`, merge-tree, and ahead-of checks. Do not guess `main`.

Your branch is whatever `git branch --show-current` prints. It is `yak/<run-id>`. That is the branch name in this prompt. Do not BLOCK because it is not `factory/...` or `main`.

Do not write `decision.md`. Return JSON `{ "decision": "APPROVE" or "ESCALATE", "reason": "the Reason section", "prSummary": "...", "changeType": "..." }`. `decision` is the first line of that file. `prSummary` and `changeType` are optional, but give both whenever you can. Do not merge and do not edit code. A human gate comes after this step.

Call the Skill tool with `pr` and use its Summary and Merge Danger sections for `prSummary`, in markdown, after the plain-language paragraphs described next. Leave out the template's Evidence section: the evidence step supplies it.

`prSummary` opens the pull request body. Write one or two short paragraphs for a teammate with no context: what problem existed, why it matters, and what changes for the user. When the spec says this is one part of a larger piece of work, say so and name what is deliberately left for later. Do not lean on a ticket number alone, and leave out file names unless they matter to a reader.

`changeType` is exactly one of `feat`, `fix`, `docs`, `test`, `refactor`, `chore`, chosen from what the diff actually does. It can fill the pull request title, for example `feat: Run a job next`.

`spec.md` is below. `build.md`, the latest `round-*/review-*.md` files, and the verify result are the `rounds` object (keys `build`, `verify`, `security`, `ux`, `ui`, `code`, `standards`, `merge`). `rounds.verify` is the repo test command's last result. A non-zero exit is a failed check.

Only the final round is provided in `rounds`. Earlier rounds are not included. Earlier CHANGES must have been re-checked by the reviewers; they keep CHANGES when a `[must]` item is still open. Do not assume you can read round-1 review files.

Verify stdout and stderr may be truncated to the last 200 lines or 20480 bytes. A leading `[truncated:` line means the head was cut.

Spec goal: {{spec.goal}}
Spec design: {{spec.design}}
Spec acceptance: {{spec.acceptance}}

Latest verify exit code: {{rounds.verify.exitCode}}
Latest verify stdout: {{rounds.verify.stdout}}
Latest verify stderr: {{rounds.verify.stderr}}

Merged review ({{rounds.merge.verdict}}). This is the verdict of record. It folds the five lens reviews below into one
deduplicated list checked against the code. A lens `CHANGES` whose items the merged review did not carry forward was
unconfirmed or minor, so do not ESCALATE on it alone. ESCALATE when the merged review is `CHANGES`.
{{rounds.merge.markdown}}

The five lens reviews it was built from:
Latest security ({{rounds.security.verdict}}): {{rounds.security.findings}}
Latest UX ({{rounds.ux.verdict}}): {{rounds.ux.findings}}
Latest UI ({{rounds.ui.verdict}}): {{rounds.ui.findings}}
Latest code ({{rounds.code.verdict}}): {{rounds.code.findings}}
Latest standards and spec ({{rounds.standards.verdict}}): {{rounds.standards.findings}}

Evidence step: it ran specific claims about the change. A `FAILED` claim means something the change should do does not
happen, so ESCALATE. `NOT-EVIDENCED` is a gap, not a failure: say so in the reason.
{{evidence.markdown}}

Latest round:
{{rounds}}

The factory agent instructions follow. Their frontmatter is the original definition; follow the prose, and return the JSON above instead of writing the file they name.
