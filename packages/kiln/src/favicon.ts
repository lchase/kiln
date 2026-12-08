import type { BoardThemeId } from "./theme.js";

/** Each theme's `--primary` and `--primary-foreground` in `ui/styles.css`. A test keeps the two in step. */
export const THEME_ACCENTS: Readonly<Record<BoardThemeId, { fill: string; stroke: string }>> = {
  dark: { fill: "#6d4aff", stroke: "#ffffff" },
  light: { fill: "#6f4cde", stroke: "#ffffff" },
  gruvbox: { fill: "#fe8019", stroke: "#1d2021" },
};

/** Same badge as the sidebar logo tile: 28px, 4px radius, 16px glyph. */
const BADGE = 28;
const RADIUS = 4;
const GLYPH = 16;

function faviconSvg(fill: string, stroke: string): string {
  const offset = (BADGE - GLYPH) / 2;
  const mark = `<svg x="${offset}" y="${offset}" width="${GLYPH}" height="${GLYPH}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="${stroke}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12V6l5-3 5 3v6l-5 3-5-3z"/><path d="M3 6l5 3 5-3M8 9v6"/></svg>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${BADGE} ${BADGE}"><rect width="${BADGE}" height="${BADGE}" rx="${RADIUS}" fill="${fill}"/>${mark}</svg>`;
}

/** The tab icon href for a theme. */
export function shellFaviconHref(theme: BoardThemeId): string {
  const { fill, stroke } = THEME_ACCENTS[theme];
  return `data:image/svg+xml,${encodeURIComponent(faviconSvg(fill, stroke))}`;
}

export function shellFaviconLink(theme: BoardThemeId): string {
  return `<link rel="icon" type="image/svg+xml" href="${shellFaviconHref(theme)}">`;
}
