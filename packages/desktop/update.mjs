// Update check only. macOS cannot install an unsigned update, so this never downloads: it tells the tray that a newer
// build exists and the tray links to the download page.
// ponytail: once builds are signed + notarized, set `autoUpdater.autoDownload = true` and call `quitAndInstall()`.
import { app } from "electron";
import electronUpdater from "electron-updater";

export const DOWNLOAD_PAGE = "https://github.com/lchase/kiln/releases/tag/desktop-latest";
const SIX_HOURS = 6 * 60 * 60 * 1000;

/** Calls `onVersion(v)` when a newer version than the running one is published. No-op unless packaged. */
export function watchForUpdates(onVersion) {
  if (!app.isPackaged) return;
  const { autoUpdater } = electronUpdater;
  autoUpdater.autoDownload = false;
  autoUpdater.on("update-available", (info) => onVersion(info.version));
  autoUpdater.on("error", (error) => console.error(`kiln-desktop: update check failed: ${error.message}`));
  const check = () => void autoUpdater.checkForUpdates().catch(() => {}); // the error event already logged it
  check();
  setInterval(check, SIX_HOURS).unref();
}
