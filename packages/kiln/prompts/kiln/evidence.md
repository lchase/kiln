Kiln runs this step inside yak, after the review loop and before the approver. The working directory is the worktree
with the final change in it. You prove specific claims about the change. You do not review it and you do not change it.

`<main branch>` is the base SHA `{{input.baseRef}}`. Use it for `git diff <main branch>...HEAD`.

Call the Skill tool with `show-evidence` and follow it, with these changes for an unattended run:
- Write 1 to 5 claims from the spec's acceptance criteria and the diff, before you run anything.
- Prove each claim by running something that already exists: a single test file or test name, a CLI call, or a short
  command that prints the value the claim names. Use the script-run surface only. No browser, no video, no screenshots.
- Leave the working tree as you found it. Do not create, edit or delete any file. Run `git status --short` before and
  after, and send any output to the terminal, not to a file in the repo. Local or sandbox only: nothing against
  production or shared data.
- Score each claim PROVEN, FAILED or NOT-EVIDENCED as the skill says. A claim you could not run is NOT-EVIDENCED with the
  reason. Do not rewrite a claim to match what passed. Do not re-run until green.
- Redact anything that looks like a secret before you write it down.

Return JSON `{ "markdown": "...", "claims": [...] }`. `markdown` is the table the skill describes, without a heading:
columns Claim, Status, Why, Re-run (one command from the repo root). `claims` has one object per row with `claim`,
`status`, `why`, and `rerun` when there is one. Keep every cell short.

Spec goal: {{spec.goal}}
Spec design: {{spec.design}}
Spec acceptance: {{spec.acceptance}}

Latest verify exit code: {{rounds.verify.exitCode}}
Latest build ({{rounds.build.status}}): {{rounds.build.summary}}
Merged review ({{rounds.merge.verdict}}):
{{rounds.merge.markdown}}

The verify step already ran the whole test suite. Do not run it again; run the narrowest thing that shows each claim.
