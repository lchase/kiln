# Kiln 2.0 web UI style

Rules for the React UI in `ui/`. This is the target, and the screens do not all follow it yet. Parts marked **today**
already hold.

## The idea

Kiln is a work queue you supervise. Most visits answer one of two questions: *what needs me?* and *can I trust this
change?* A screen puts that answer first, and everything else is quieter.

It should read like a good code review tool, not like a dashboard: rows and documents, not tiles and boxes.

## Color

**Today:** colors come from the tokens in `ui/themes/`. Never write a hex value in a component.

One color per meaning:

| Token         | Means                                  |
| ------------- | -------------------------------------- |
| `human`       | Waiting on you                         |
| `live`        | An agent is working                    |
| `pass`        | Proven, passed                         |
| `changes`     | Changes asked for, a finding to read   |
| `destructive` | Failed, stuck                          |
| `primary`     | The one main action on a screen        |

- In the dark theme, `primary` becomes ember, the orange family that `human` already uses, in place of violet.
  Pick the value against the contrast test.
- A bar that shows how full a limit is (`LimitBar`) is gray, `changes` from 75% and `destructive` from 90%. Its text turns
  `destructive` with it, but stays gray at 75%.
- A normal outcome has no color. A list of finished tasks does not show a green "Done" on every row.

## Type

Source Sans 3 for text. JetBrains Mono for code, paths, ids, costs and durations.

| Role            | Classes                               |
| --------------- | ------------------------------------- |
| Page title      | `text-2xl font-semibold`              |
| Section title   | `text-base font-semibold`             |
| Reading text    | `text-[15px] leading-6 max-w-[70ch]`  |
| Controls, rows  | `text-sm`                             |
| Metadata        | `text-xs text-muted-foreground`       |

- Anything an agent wrote that a person has to read (plan, report, proof) is reading text.
- Numbers in columns use `tabular-nums` and are end-aligned.

## Icons

- Lucide, 15 to 17 px, `aria-hidden` when a word sits beside it.
- Use one for each navigation item, tab, section heading, state, and kind of link (issue, pull request). The word stays.
- One icon per meaning across the app. No icon in running text, and none as a large decoration.

## Surfaces

- The page is the default surface. Separate sections with space, a heading and at most one hairline.
- A list or table sits on one soft surface, without a border. Otherwise a card is only for a thing you act on (an
  approval, a form) or a thing that floats.
- Never a card inside a card. An empty section is one sentence, with no box.
- On the board, each task is a card. Its status is a block inside it, with a margin all around, or it would look like a second
  card. The block has a tint of the one color that fits (`bg-tint-human` and so on), and no tint when nothing stands out.
- Radius: `rounded-md` for everything, `rounded-sm` for a block inside a card, `rounded-full` only for counts and thin bars. Status badges are rectangles.

## Charts

- Only on Results and the pages below it, on Scores, and on the page that compares two factories. `ui/components/chart.tsx` has columns over time and bars, so a new chart looks the same.
- Two colors: `chart-usual` for most of it and `chart-notable` for the part worth a look. People who see red and green alike can tell them
  apart in every theme. Never use them for a state.
- Text is never in a chart color. A small square beside it is.
- One scale in a chart, from zero. No pies, no second axis.
- Each chart has a legend, and its tasks as a list to open, so nothing is only in the picture.

## Layout

- A task page has the tabs Result, Changes, Stages and History. Result also shows GitHub checks and comments.
- One level of tabs. If a tab needs tabs, use sections with headings and in-page links.
- A page opens on what matters now: a running task on its activity, a finished one on its result.
- No tile row for numbers, except on Results, on Scores and on a comparison, where each number comes with its chart.
- Put counts in one line under the page title, and leave out zeros.
- Do not repeat in a column what the group heading already says.
- The folded sidebar still shows its counts, on the corner of each icon.

## Words

- **Today:** plain sentences that say what happened and what to do.
- Say each fact once. No subtitle that only restates the page title.
- A raw label such as "Where it is" or "Source" names what the column holds, such as "Pull request" and "Issue".

## Don't

- No KPI tiles, gradients, glows, accent bars on card edges or all-caps eyebrows.
- No icon without a meaning.
- No new color, radius or text size outside the tables above.

## Before a screen is done

- Checked in dark, light and Gruvbox, at 1440 px and 390 px.
- Keyboard reaches every control, and focus is visible.
- Empty, loading and error states exist.
- Screenshots of before and after are in the pull request.
