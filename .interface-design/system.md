# Kiln interface system

What the redesigned screens (Inbox, Pipeline, Add job, Live run, workflow editor) already do. Match this before
inventing anything. The values live in `packages/kiln/ui/styles.css` and the components named below.

## Direction

Kiln is the board a person checks between other work: what is running, what waits on them, what finished. It should
feel calm and exact, like a workshop ledger, not a dashboard. Three themes (dark, light, gruvbox) switch on
`data-theme`; always use semantic tokens (`bg-card`, `text-muted-foreground`, `border`), never raw colours.

Type: Source Sans 3 for text, JetBrains Mono for ids, paths, chips and keys. Hierarchy comes from weight and tone
before size.

## Colour that means something

Status colour is the only colour. `--live` (teal) is working now, `--pass` (green) is done or healthy, `--changes`
(amber) is close to a limit or changes requested, `--human` (orange) is waiting on a person or stopped. Repos get
`--repo-1` to `--repo-6`. One accent (`--primary`, violet) is for the single primary action on a screen.

## Shape and depth

Depth is borders only: a 1px `border` and, on cards, `shadow-xs`. No stacked shadows, no gradients.
Radius scale: `rounded-sm` chips and tags, `rounded-md` buttons, filter chips and inputs, `rounded-lg` cards
and panels. Do not use `rounded-full` except for dots, switches, progress bars and small count badges.
A filter chip is a rounded rectangle, not a pill.

## Patterns

- **Card** (`pipeline-board.tsx`): `flex flex-col gap-2.5 rounded-lg border bg-card p-3.5 shadow-xs`. Top row: workflow
  chip left, state (icon and tone) right. Then a bold title (`text-[15px] font-semibold leading-5`, three lines
  at most). Then a footer of repo (branch icon), cost, fix rounds and age in `text-xs text-muted-foreground`.
  Clickable cards add `hover:border-foreground/40`.
- **Chip** (`CHIP`): `rounded-sm bg-muted px-2 py-0.5 font-mono text-[11px] uppercase tracking-wider`. Names a kind
  (FEATURE, DECIDE, MERGE, ANSWER, STUCK). Kind chips for the Inbox are in `kind-chip.tsx`.
- **Filter chips** (`Pills` in `pages/pipeline.tsx`, Inbox kinds): a small uppercase label (REPO, WORKFLOW), then
  `h-8 rounded-md px-3 text-[13px]`; the selected one is filled with the foreground colour.
- **Lane header**: coloured dot, uppercase label, count pill, one line of note. Empty lanes shrink to a strip.
- **Spend meter** (`SpendMeterView` in `app-shell.tsx`): "Spend today **$6.40** of $25", then a `h-1` bar. Green under
  80%, amber from 80%, orange when the cap blocks runs. No cap means the amount only.
- **Inbox detail** (`pages/inbox.tsx`): kind chip, title, one meta line, a recommended action with a sparkle icon,
  fact tiles, then the notes and the buttons. The primary action is the only filled violet button.
- **Review thread card** (`AskCard`): file and line in mono, Kiln's reason, an optional note, then Fix (filled), Won't
  fix and Later (outline). A thread the person answers leaves the Inbox.
- **Rows that list things** (workflow list, triggers): one sentence per row in plain words, details on demand.

## Rules the work keeps repeating

- Say it in plain words first. "Runs every weekday at 9" before any cron string.
- Every control has hover, focus, disabled and busy states. A refusal from the server shows inline, in words.
- Keyboard first on the Inbox: `j`, `k`, `a`, `v`, `r`, `o`. Show the key on the button (`KeyHint`).
- Use the existing `ui/` primitives (`Button`, `Textarea`, `Badge`, `ScrollArea`). Add a shadcn primitive rather than a
  hand-rolled control.
- Numbers that change use `tabular-nums`. Text that can be long gets `break-words` or `line-clamp`.
- Verify a screen in a running `kiln serve` in dark and light before calling it done.
