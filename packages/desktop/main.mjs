// Thin Electron shell: runs `kiln serve`, shows its board in a window, adds a tray and kiln:// links.
// Dev: set KILN_DESKTOP_URL to use an already-running serve (see `npm run dev:desktop`) instead of spawning one.
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserWindow, Menu, Tray, app, nativeImage, nativeTheme, shell } from "electron";
import { boardPath, isWebUrl, sameOrigin, serveUrl } from "./links.mjs";
import { DOWNLOAD_PAGE, watchForUpdates } from "./update.mjs";

const here = dirname(fileURLToPath(import.meta.url));
// Packaged: kiln + yak are installed under Resources/kiln-runtime (see scripts/stage.mjs). Dev: the workspace build.
const cli = app.isPackaged
  ? join(process.resourcesPath, "kiln-runtime", "node_modules", "@lchase", "kiln", "dist", "cli.js")
  : join(here, "..", "kiln", "dist", "cli.js");
const external = process.env.KILN_DESKTOP_URL;

let child;
let base = external;
let win;
let tray;
let pending = "/";
let updateVersion;
// External serve (dev) takes a while to listen after it starts: show the loading screen until it answers.
let externalUp = !external;

function startServer() {
  if (external || child) return;
  if (!existsSync(cli)) {
    console.error(`kiln-desktop: ${cli} missing, run \`npm run build\``);
    return void showLoading(true);
  }
  // Packaged: run kiln on Electron's own Node (kiln re-spawns process.execPath, so the flag must stay in the env).
  // Dev: `node` from PATH.
  child = app.isPackaged
    ? spawn(process.execPath, [cli, "serve", "--port", "0"], {
        stdio: ["ignore", "pipe", "inherit"],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      })
    : spawn("node", [cli, "serve", "--port", "0"], { stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  child.stdout.on("data", (chunk) => {
    process.stdout.write(chunk);
    if (base) return;
    out += chunk;
    base = serveUrl(out);
    if (base) show(pending);
  });
  child.once("exit", () => {
    child = undefined;
    if (!base) showLoading(true); // died before it ever listened
    base = undefined;
    refreshTray();
  });
  refreshTray();
}

function stopServer() {
  child?.kill("SIGTERM");
}

function showLoading(failed = false) {
  if (win && !win.isDestroyed()) void win.loadFile(join(here, "loading.html"), failed ? { hash: "error" } : {});
}

// Opens the window straight away: the loading screen while serve starts, the board once it has a URL.
function show(explicitPath) {
  const path = explicitPath ?? "/";
  const fresh = !win || win.isDestroyed();
  if (fresh) {
    // backgroundColor matches loading.html so the window never flashes white before it paints.
    win = new BrowserWindow({
      width: 1280,
      height: 860,
      title: "Kiln",
      backgroundColor: nativeTheme.shouldUseDarkColors ? "#1e1e2e" : "#eff1f5",
    });
    const openOutside = (url) => {
      if (isWebUrl(url)) void shell.openExternal(url);
    };
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (sameOrigin(url, base)) return { action: "allow" };
      openOutside(url);
      return { action: "deny" };
    });
    // The board is the only page this window may show; anything else goes to the system browser.
    win.webContents.on("will-navigate", (event, url) => {
      if (sameOrigin(url, base)) return;
      event.preventDefault();
      openOutside(url);
    });
    // A load can fail while serve restarts (dev rebuilds restart it, and a restart shorter than the poll in
    // reloadWhenServeRestarts is never seen as down). Without a retry the window stays blank until it is reloaded by
    // hand. -3 is a load another navigation cancelled, which is not a failure.
    win.webContents.on("did-fail-load", (_event, code, _description, url, isMainFrame) => {
      if (!isMainFrame || code === -3 || !base || !sameOrigin(url, base)) return;
      setTimeout(() => {
        if (win && !win.isDestroyed() && !win.webContents.isLoading()) void win.loadURL(url);
      }, 1000);
    });
    win.on("closed", () => (win = undefined));
  }
  if (!base || !externalUp) {
    pending = path;
    startServer();
    if (fresh) showLoading();
    return;
  }
  // Clicking the dock icon or the tray only brings the window back. A link (explicitPath) or a window that is
  // not on the board yet (loading screen) loads a page; otherwise the user stays where they were.
  if (explicitPath === undefined && !fresh && sameOrigin(win.webContents.getURL(), base)) {
    win.show();
    win.focus();
    return;
  }
  void win.loadURL(base + path);
  win.show();
  win.focus();
}

function openLink(link) {
  show(boardPath(link));
}

function refreshTray() {
  tray?.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open Kiln", click: () => show() },
      external
        ? { label: `Using ${external}`, enabled: false }
        : child
          ? { label: "Stop server", click: stopServer }
          : { label: "Start server", click: startServer },
      ...(updateVersion
        ? [{ label: `Update available: ${updateVersion}`, click: () => void shell.openExternal(DOWNLOAD_PAGE) }]
        : []),
      { type: "separator" },
      { label: "Quit", click: () => app.quit() },
    ]),
  );
}

// Dev only: dev-serve.mjs restarts the external serve on each rebuild. When it comes back, reload the window.
function reloadWhenServeRestarts() {
  let up = false;
  let probing = false;
  setInterval(async () => {
    if (probing) return;
    probing = true;
    // A real page answers in ~0.3s (more while serve is busy), so a short timeout never saw serve as up.
    const ok = await fetch(base, { signal: AbortSignal.timeout(3000) }).then(
      () => true,
      () => false,
    );
    if (ok && !up && win && !win.isDestroyed()) {
      if (externalUp) {
        console.log("kiln-desktop: serve is back, reloading the window");
        win.webContents.reloadIgnoringCache();
      } else {
        externalUp = true;
        show(pending);
      }
    }
    probing = false;
    up = ok;
  }, 250).unref(); // serve is down for well under a second while it restarts, so poll fast
}

// Launched from Finder, a packaged app gets a bare PATH, so git, gh and claude are not found. Ask the login shell.
function fixPath() {
  if (!app.isPackaged || process.platform !== "darwin") return;
  try {
    const out = execFileSync(process.env.SHELL || "/bin/zsh", ["-ilc", 'printf "__P__%s__P__" "$PATH"'], {
      encoding: "utf8",
      timeout: 5000,
    });
    const path = /__P__(.*)__P__/s.exec(out)?.[1];
    if (path) process.env.PATH = path;
  } catch {
    // keep the bare PATH; kiln reports missing tools itself
  }
}

if (!app.requestSingleInstanceLock()) app.quit();
app.setAsDefaultProtocolClient("kiln");
app.on("open-url", (event, link) => {
  event.preventDefault();
  openLink(link);
});
app.on("second-instance", (_event, argv) => {
  const link = argv.find((arg) => arg.startsWith("kiln://"));
  link ? openLink(link) : show();
});
app.on("before-quit", () => {
  stopServer();
});
// Closing the window leaves the tray (and the server) running.
app.on("window-all-closed", () => {});
app.on("activate", () => show());

// No top-level await: Electron holds `ready` until an ESM main finishes loading, so awaiting it here deadlocks.
void app.whenReady().then(() => {
  fixPath();
  // Dev runs show Electron's own dock icon otherwise; a packaged build already has the icns.
  app.dock?.setIcon(nativeImage.createFromPath(join(here, "assets", "icon.png")));
  // The `Template` suffix makes macOS tint the icon for light/dark menu bars; @2x is picked up automatically.
  tray = new Tray(nativeImage.createFromPath(join(here, "assets", "trayTemplate.png")));
  tray.on("click", () => show());
  refreshTray();
  watchForUpdates((version) => {
    updateVersion = version;
    refreshTray();
  });
  if (external) {
    show();
    reloadWhenServeRestarts();
  } else show(); // loading screen now, the board once serve reports its URL // the window opens once the banner gives the URL
});
