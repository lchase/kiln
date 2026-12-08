import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "./paths.js";
import { shellFaviconLink } from "./serve-page.js";
import type { BoardThemeId } from "./theme.js";

/**
 * Routes the React UI (`ui/`, built by Vite into `assets/app/`) serves. Every other route still renders the old
 * pages in `serve-page.ts`. Each migration ticket adds its routes here and deletes the old page.
 */
export const UI_ROUTES: ReadonlySet<string> = new Set(["/", "/board", "/pipeline", "/inbox", "/stats", "/report", "/triggers", "/history", "/repos"]);

const APP_FILES: Readonly<Record<string, string>> = {
  "app.js": "text/javascript; charset=utf-8",
  "app.css": "text/css; charset=utf-8",
};

/** `/assets/app/app.js` and `app.css` from the Vite build, or undefined for any other name or a missing build. */
export function readUiAsset(name: string): { type: string; body: Buffer } | undefined {
  const type = APP_FILES[name];
  const file = join(packageRoot(), "assets", "app", name);
  if (!type || !existsSync(file)) return undefined;
  return { type, body: readFileSync(file) };
}

/** The page the React app mounts into. The theme is set here so the first paint is already themed. */
export function renderUiShell(theme: BoardThemeId, csrf: string): string {
  const built = existsSync(join(packageRoot(), "assets", "app", "app.js"));
  return `<!DOCTYPE html>
<html lang="en" data-theme="${theme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Kiln</title>
${shellFaviconLink(theme)}
${built ? `<link rel="stylesheet" href="/assets/app/app.css">` : ""}
</head>
<body data-csrf="${csrf}">
<div id="root">${built ? "" : "The Kiln UI bundle is missing. Run <code>npm run build</code>."}</div>
${built ? `<script type="module" src="/assets/app/app.js"></script>` : ""}
</body>
</html>
`;
}
