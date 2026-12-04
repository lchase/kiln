// Builds kiln + yak, packs them, and installs their production dependencies into ./stage so electron-builder can
// copy stage/node_modules into the app as Resources/kiln-runtime. Run from anywhere: node scripts/stage.mjs
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = join(desktop, "..", "..");
const stage = join(desktop, "stage");
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: "inherit" });

run("npm", ["run", "build"], root);
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage);
for (const pkg of ["yak", "kiln"]) run("npm", ["pack", "-w", `@lchase/${pkg}`, "--pack-destination", stage], root);
const tgz = (name) => readdirSync(stage).find((f) => f.startsWith(`lchase-${name}-`) && f.endsWith(".tgz"));

// kiln pins @lchase/yak by version; the override makes it use the yak tarball built here, not the registry's.
writeFileSync(
  join(stage, "package.json"),
  JSON.stringify(
    {
      name: "kiln-runtime",
      private: true,
      dependencies: { "@lchase/kiln": `file:./${tgz("kiln")}` },
      overrides: { "@lchase/yak": `file:./${tgz("yak")}` },
    },
    null,
    2,
  ),
);
// --install-links copies the tarball contents instead of symlinking, which electron-builder cannot ship.
run("npm", ["install", "--omit=dev", "--install-links", "--ignore-scripts", "--legacy-peer-deps=false"], stage);
