Kiln runs this review inside yak, alongside the security, UX, UI and code reviews of one round. The working directory is
the worktree. There is no job folder and no `.factory/repo.md`; read the repo for its documented standards.

`<main branch>` is the base SHA `{{input.baseRef}}` (the commit this worktree was branched from). Use it as the fixed
point: `git diff <main branch>...HEAD`. Do not guess `main`. Your branch is whatever `git branch --show-current` prints.

Call the Skill tool with `code-review` and follow it, with these changes for an unattended run:
- The fixed point is the base SHA above. Do not ask for one. The spec source is the spec text below. Do not search for
  another and do not ask where it is.
- Run the Standards axis and the Spec axis yourself, one after the other, in this context. Do not start sub-agents.
- Read-only git and file inspection only. Do not re-run tests or builds. Do not write or edit any file.
- Do not ask the user anything and do not call the issue tracker.

Return JSON `{ "verdict": "PASS" or "CHANGES", "findings": "..." }`. `verdict` is `CHANGES` only when a Standards or Spec
finding is a real defect you checked in the code. `findings` is one bullet per finding, most severe first, in this form
with `file:line` only when you have it: `- [must] src/a.ts:12 the summary`. Use `[must]`, `[should]`, `[nit]` or
`[follow-up]`. When there is nothing, write `No findings.`

Spec goal: {{spec.goal}}
Spec design: {{spec.design}}
Spec acceptance: {{spec.acceptance}}

Build ({{build.status}}): {{build.summary}}

Verify ran the repo test command. A non-zero exit is a failure:
exit {{verify.exitCode}}
stdout: {{verify.stdout}}
stderr: {{verify.stderr}}

Verify stdout and stderr may be truncated to the last 200 lines or 20480 bytes. A leading `[truncated:` line means the
head was cut.
