// Runs the desktop app for `npm run dev:desktop` and restarts it when its own source (packages/desktop/*.mjs) changes.
// Kiln/yak changes are handled elsewhere: dev-serve.mjs restarts serve, and the app reloads its window when serve is back.
import { spawn } from "node:child_process";
import { watch } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import electron from "electron";

const app = join(dirname(fileURLToPath(import.meta.url)), "..", "packages", "desktop");
let child;
let timer;
let restarting = false;

function start() {
  child = spawn(electron, [app], { stdio: "inherit" });
  child.once("exit", () => {
    child = undefined;
    if (restarting) {
      restarting = false;
      return start();
    }
    process.exit(0); // the user quit the app
  });
}

watch(app, (_event, file) => {
  if (!file?.endsWith(".mjs") || !child) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    restarting = true;
    child?.kill("SIGTERM");
  }, 300);
});

for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child?.kill(signal) ?? process.exit(0));
start();
