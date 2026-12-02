# Third-party notices

Kiln ships these skills in `skills/`, the built-in skills agents can use. Each `SKILL.md` and its files are copied
unchanged from the source named here.

## From mattpocock/skills (MIT)

Source: https://github.com/mattpocock/skills, plugin version 1.3.2, copied 2026-12-01.
Copyright (c) 2026 Matt Pocock. Licence text: `licenses/MIT-mattpocock-skills.txt`.

- `skills/pr`
- `skills/code-review`
- `skills/tdd`

The Summary section of `skills/pr/SKILL.md` is derived from the `show-me` skill by Dex Horthy in
https://github.com/humanlayer/humanlayer, which is licensed under Apache-2.0 and carries this notice:

> HumanLayer
> Copyright 2025-2026 QueryTale, Inc. d/b/a HumanLayer

Licence text: `licenses/Apache-2.0-humanlayer.txt`. `skills/pr/CREDITS.md` is kept as shipped.

## From lchase (MIT, same licence as Kiln)

Written by Lawrence Chase and copied from the `show-evidence` plugin 0.1.2 and the `smart-review` plugin 0.7.0.

- `skills/show-evidence`
- `skills/smart-review`

`smart-review` names subagent types (`smart-review:correctness-reviewer` and others) that live in the plugin, not in
this folder. Inside Kiln use its single-pass `min` mode.
