# Kiln web UI style

Rules for the React UI in `ui/` (`kiln serve`). It uses Tailwind utility classes and shadcn components. Color, radius
and font tokens are CSS custom properties in `ui/styles.css`; a screen uses the Tailwind names that map to them
(`bg-card`, `text-muted-foreground`, `border-border`, `text-primary`), never a hex value or a raw `px` spacing.

## Themes

- The three themes are `dark`, `light` and `gruvbox`. Each is a `[data-theme="<id>"]` block in `ui/styles.css` that sets
  the same custom properties and a `color-scheme` (`light` for light, `dark` for the others).
- The id is stored at `board.theme` in `kiln.config.json`. The server sets `data-theme` on `<html>` so the first
  paint is already themed. A missing or unknown id resolves to `dark` (`src/theme.ts`).
- Settings > Appearance applies a theme at once and saves it. The swatch previews the page, sidebar, card and accent.
- To add a theme: add its id to `BOARD_THEME_IDS` and `BOARD_THEME_CHOICES` in `src/theme.ts`, a block with every
  property to `ui/styles.css`, and its accent to `THEME_ACCENTS` in `src/favicon.ts`. `test/ui-theme-tokens.test.ts`,
  `test/theme-contrast.test.ts` and `test/favicon.test.ts` fail if a theme omits a token, drops under 4.5:1 text
  contrast, or the tab icon drifts from the accent.

## Components

- Reach for a shadcn component in `ui/components/ui/` first. Add one with `npx shadcn add <name>` and check where it
  wrote the file and what it imports (the CLI reads `tsconfig.json`, not `tsconfig.ui.json`).
- Tags, status, filter chips and count badges are rectangles with one radius. Do not round one and leave the next
  square. The job page's phase pills are the exception: they are steps, not tags.
- Links do not underline. A link is `text-primary` and a title link is `text-foreground`.
- `primary` is for the action (Approve, Add job) and the current step. Do not paint chrome, nav icons or the sidebar
  footer with it, and do not add a second accent color for decoration.

## Don't

- No left, right, top or bottom accent bar on a card, and no one-sided border of any color. A card border is the same
  hairline on all four sides.
- No glow, and no gradient or tinted wash on a card. The List view's Needs you band is the one exception.
- No all-caps marketing eyebrows.

## Motion

- Three things move: the sweep on the current step segment, the dot beside the running step, and the dot on the header
  status line. The step dot stops while the job is quiet or stalled.
- Motion never carries state alone: the words say running, quiet or stalled. Use `motion-safe:` so
  `prefers-reduced-motion: reduce` turns every animation off.

## Content

- An empty list is one sentence that names what is absent ("Nothing queued."), not an error color.
- Times show a local clock and a relative companion, in the browser's zone. Relative time is muted. Never show a raw ISO
  string as the only label. The helpers are in `ui/lib/time.ts`.
- Numbers are end-aligned and mono in tables. Long lists scroll inside the list, not the page.

## Accessibility

- Keep the focus ring. Every control is a button, link, input or select, and the keyboard reaches it.
- Text contrast is at least 4.5:1 on the surface it sits on, in every theme. A state chip includes the state word.
- Icon-only buttons have an `aria-label`. Decorative icons are `aria-hidden`.

## Checklist for any new screen

- Colors and radius come from the tokens, in all three themes. No hex values.
- The screen follows the Don't list.
- A running card shows the step track and liveness. The job page shows the progress row and the open step's log.
- Drawer content is padded on all sides. The footer is sticky, with the primary action on the right and Cancel on its
  left.
- Labels sit above fields. Hints and errors are inline. The primary action stays disabled until the form is valid.
- Empty, error and (if the screen loads) waiting states exist.
- Keyboard and focus rings work without a pointer.
