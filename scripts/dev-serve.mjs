// Runs `kiln serve` from the built workspace and restarts it when a rebuild lands.
// Not `node --watch`: kiln forks a tick worker that inherits the flag, and a
// watch-mode child sends its own IPC messages that serve takes for the tick reply.
import { spawn } from "node:child_process";
import { existsSync, watch } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "packages", "kiln", "dist", "cli.js");
const args = process.argv.slice(2);

let child;
let timer;
let stopping = false;

function start() {
  if (stopping) return;
  if (!existsSync(cli)) return; // mid-rebuild: the next change event restarts us
  child = spawn(process.execPath, [cli, "serve", ...args], { stdio: "inherit" });
  child.once("exit", () => {
    child = undefined;
  });
}

function restart() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (!child) return start();
    child.once("exit", start);
    child.kill("SIGTERM");
  }, 500);
}

for (const pkg of ["kiln", "yak"]) {
  watch(join(root, "packages", pkg, "dist"), { recursive: true }, restart);
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    stopping = true;
    child?.kill("SIGTERM");
    process.exit(0);
  });
}

start();
