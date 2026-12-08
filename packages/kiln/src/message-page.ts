import { escapeHtml } from "./view-helpers.js";
import { DEFAULT_BOARD_THEME, type BoardThemeId } from "./theme.js";

/** A plain page for an error response (not found, bad request). It needs no stylesheet and no script. */
export function renderMessagePage(title: string, message: string, theme: BoardThemeId = DEFAULT_BOARD_THEME): string {
  return `<!DOCTYPE html>
<html lang="en" data-theme="${theme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} - Kiln</title>
<style>
:root { color-scheme: dark light; font-family: system-ui, sans-serif; }
body { margin: 0; display: grid; place-items: center; min-height: 100vh; }
main { max-width: 32rem; padding: 1.5rem; }
a { color: inherit; }
</style>
</head>
<body>
<main>
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(message)}</p>
<p><a href="/">Back to the pipeline</a></p>
</main>
</body>
</html>
`;
}
