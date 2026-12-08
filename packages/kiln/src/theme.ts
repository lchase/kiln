/**
 * Board color themes. Each id matches a `[data-theme]` block in the React UI stylesheet
 * (`ui/styles.css`) and an entry in `THEME_ACCENTS` (`favicon.ts`).
 * Missing or unknown values resolve to `dark`.
 */
export const BOARD_THEME_IDS = ["dark", "light", "gruvbox"] as const;

export type BoardThemeId = (typeof BOARD_THEME_IDS)[number];

export const DEFAULT_BOARD_THEME: BoardThemeId = "dark";

export const BOARD_THEME_CHOICES: readonly { id: BoardThemeId; label: string }[] = [
  { id: "dark", label: "Dark" },
  { id: "light", label: "Light" },
  { id: "gruvbox", label: "Gruvbox" },
];

/** Ids a config file may still hold from before there were three themes, mapped to the nearest one. */
const LEGACY_THEME_IDS: Readonly<Record<string, BoardThemeId>> = {
  kiln: "dark",
  nord: "dark",
  "catppuccin-mocha": "dark",
  "catppuccin-macchiato": "dark",
  "catppuccin-frappe": "dark",
  "monospace-dark": "dark",
  "catppuccin-latte": "light",
  "monospace-light": "light",
  "gruvbox-dark": "gruvbox",
  "gruvbox-light": "gruvbox",
};

export function resolveBoardTheme(value: unknown): BoardThemeId {
  if (typeof value !== "string") return DEFAULT_BOARD_THEME;
  if ((BOARD_THEME_IDS as readonly string[]).includes(value)) return value as BoardThemeId;
  return LEGACY_THEME_IDS[value] ?? DEFAULT_BOARD_THEME;
}
