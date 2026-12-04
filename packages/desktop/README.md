# kiln-desktop

Thin Electron shell around `kiln serve`. Not a second UI: the window loads the board.

- Tray menu: Open Kiln, Start/Stop server, Quit. Closing the window keeps the server running.
- Starts `kiln serve --port 0` (uses `node` from PATH) and opens the window once it reports its URL.
- Deep links: `kiln://jobs/<id>` opens that job. Registered with the OS only in a packaged build.
- Notifications: the board's own web notifications, shown natively by Electron.

## Dev

From the repo root:

```bash
npm install --legacy-peer-deps=false
node node_modules/electron/install.js   # npm may block Electron's download script
npm run dev:desktop    # build + watchers + serve on :4100 (KILN_DEV_PORT) + the app pointed at it
```

In that mode a kiln or yak change rebuilds and restarts serve, and the window reloads itself. A change to
`packages/desktop/*.mjs` restarts the app.

```bash
npm start -w @lchase/kiln-desktop   # just the app, spawning its own serve (needs `npm run build` once)
```

`KILN_DESKTOP_URL` points the app at an already-running serve instead of spawning one. Use `KILN_HOME` to keep a
trial run off your real jobs.

## Package

```bash
npm run dist -w @lchase/kiln-desktop   # dmg + zip for arm64 and x64 in packages/desktop/dist (about 300 MB each)
```

`scripts/stage.mjs` packs kiln and yak and installs their production dependencies into `stage/`, which the app ships as
`Resources/kiln-runtime`. The packaged app runs kiln on Electron's own Node (`ELECTRON_RUN_AS_NODE`) and reads the login
shell's PATH at startup so `git`, `gh` and `claude` are found when launched from Finder. Icons: `npm run icons`.

Builds are unsigned: first launch is right-click, Open (or `xattr -dr com.apple.quarantine Kiln.app`).
The `Release desktop app` workflow (manual) builds on macOS and replaces the assets on the rolling `desktop-latest`
release.

## Updates

A packaged app checks `desktop-latest` at start and every 6 hours. It only checks: when a newer version exists the tray
shows "Update available" and links to the release page. macOS cannot install an unsigned update. Once builds are signed
and notarized, turn on `autoDownload` in `update.mjs` and call `quitAndInstall()`.
