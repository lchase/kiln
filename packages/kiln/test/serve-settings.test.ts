import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { request as httpRequest } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { packageRoot } from "../src/paths.js";

const root = packageRoot();
const keep: string[] = [];
const children: ChildProcess[] = [];
const TOKEN = "kiln-test-jira-token-do-not-render";
const IMAGE = "kiln-synthetic-image:test";
const SNEAKY = "settings-should-not-store-this-token";

function kilnEnv(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
  delete env.KILN_HOME;
  return env;
}

function workDir(prefix: string): { cwd: string; home: string; configPath: string } {
  const cwd = mkdtempSync(join(tmpdir(), prefix));
  keep.push(cwd);
  const home = join(cwd, "home");
  const web = join(home, "code", "web");
  const docs = join(home, "code", "docs");
  mkdirSync(web, { recursive: true });
  mkdirSync(docs, { recursive: true });
  const configDir = join(home, ".kiln");
  mkdirSync(configDir, { recursive: true });
  const configPath = join(configDir, "kiln.config.json");
  writeFileSync(configPath, `${JSON.stringify(seedConfig(), null, 2)}\n`);
  return { cwd, home, configPath };
}

function seedConfig(): Record<string, unknown> {
  return {
    note: "synthetic bench",
    owner: "synthetic",
    adapter: "mock",
    maxConcurrent: 2,
    sandbox: { mode: "off", image: IMAGE, allowDomains: ["example.com"] },
    workflows: { feature: { sandbox: { mode: "off" } } },
    repos: {
      web: { path: "~/code/web", test: "npm test", deliver: "local", custom: "keep-me" },
    },
    jira: {
      baseUrl: "https://example.atlassian.net",
      email: "dev@example.com",
      apiToken: TOKEN,
    },
  };
}

interface RunningServe {
  url: string;
  child: ChildProcess;
  output: { stdout: string; stderr: string };
}

function startServe(options: { cwd: string; home: string }): Promise<RunningServe> {
  const output = { stdout: "", stderr: "" };
  const child = spawn(process.execPath, [join(root, "dist", "cli.js"), "serve", "--port", "0", "--no-tick"], {
    cwd: options.cwd,
    env: kilnEnv(options.home),
  });
  children.push(child);
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error(`serve did not listen\n${output.stdout}\n${output.stderr}`));
    }, 10_000);
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    child.stdout?.on("data", (chunk: string) => {
      output.stdout += chunk;
      const match = output.stdout.match(/listening (http:\/\/127\.0\.0\.1:\d+)/);
      if (match?.[1]) finish(() => resolve({ url: match[1], child, output }));
    });
    child.stderr?.on("data", (chunk: string) => {
      output.stderr += chunk;
    });
    child.on("error", (error) => finish(() => reject(error)));
    child.on("exit", (code) => {
      finish(() => reject(new Error(`serve exited ${code}\n${output.stdout}\n${output.stderr}`)));
    });
  });
}

function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => child.kill("SIGKILL"), 2000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill("SIGTERM");
  });
}

async function text(url: string, init?: RequestInit): Promise<{ status: number; body: string }> {
  const response = await fetch(url, init);
  return { status: response.status, body: await response.text() };
}

function csrfFrom(html: string): string {
  const match = html.match(/data-csrf="([a-f0-9]+)"/);
  assert.ok(match?.[1], "page is missing a csrf token");
  return match[1];
}

function raw(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: string },
): Promise<{ status: number; body: string }> {
  const parsed = new URL(url);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: `${parsed.pathname}${parsed.search}`,
        method: options.method ?? "GET",
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

function putSettings(
  url: string,
  csrf: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string }> {
  return text(`${url}/api/settings`, {
    method: "PUT",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-Kiln-CSRF": csrf,
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

interface SettingsDoc {
  path: string;
  revision: string;
  repos: Record<string, { path?: string; test?: string; deliver?: string; base?: string; prTitle?: string; branch?: string }>;
  maxAttempts?: number;
  stallTimeoutMs?: number;
  keepWorktrees?: boolean;
  maxFixRounds?: number;
  sandbox?: { mode?: string; allowDomains?: string[]; image?: string };
  defaults: {
    deliver: string;
    prTitle: string;
    branch: string;
    maxAttempts: number;
    stallTimeoutMs: number;
    maxFixRounds: number;
    sandboxMode: string;
    sandboxDomains: string[];
  };
}

after(async () => {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  }
  await Promise.all(
    children.map(
      (child) =>
        new Promise<void>((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) {
            resolve();
            return;
          }
          child.once("exit", () => resolve());
        }),
    ),
  );
  for (const dir of keep) rmSync(dir, { recursive: true, force: true });
});

describe("serve settings", () => {
  it("round-trips a valid save, keeps unknown keys, and lists the new repo without a restart", async () => {
    const { cwd, home, configPath } = workDir("kiln-settings-ok-");
    const server = await startServe({ cwd, home });
    try {
      const homePage = await text(`${server.url}/history`);
      assert.equal(homePage.status, 200);
      assert.match(homePage.body, /<div id="root">/);
      // /settings is the React shell: the page itself is built in the browser from /api/settings.
      const page = await text(`${server.url}/settings`);
      assert.equal(page.status, 200);
      assert.match(page.body, /<div id="root">/);
      assert.equal(page.body.includes(TOKEN), false);
      const csrf = csrfFrom(page.body);

      const loaded = await text(`${server.url}/api/settings`);
      assert.equal(loaded.status, 200, loaded.body);
      assert.equal(loaded.body.includes(TOKEN), false);
      assert.equal(loaded.body.includes("keep-me"), true);
      const before = JSON.parse(loaded.body) as SettingsDoc;
      assert.equal(before.keepWorktrees, undefined);
      assert.equal(before.path, configPath);
      assert.match(before.revision, /^[a-f0-9]{64}$/);
      assert.equal(before.repos.web?.path, "~/code/web");
      assert.equal(before.repos.web?.test, "npm test");
      assert.equal(before.sandbox?.mode, "off");
      assert.deepEqual(before.sandbox?.allowDomains, ["example.com"]);
      assert.equal(before.sandbox?.image, undefined);
      assert.equal(before.defaults.deliver, "local");
      assert.equal(before.defaults.prTitle, "[{issue}] {title}");
      assert.equal(before.defaults.branch, "{issue}-{slug}");
      assert.equal(before.defaults.maxAttempts, 3);
      assert.equal(before.defaults.stallTimeoutMs, 15 * 60 * 1000);
      assert.equal(before.defaults.maxFixRounds, 4);
      assert.equal(before.defaults.sandboxMode, "off");
      assert.ok(before.defaults.sandboxDomains.includes("api.anthropic.com"));
      // The shell for each known section; anything else is a 404.
      assert.match((await text(`${server.url}/settings/limits`)).body, /<div id="root">/);
      assert.equal((await text(`${server.url}/settings/nope`)).status, 404);
      const loadedDoc = JSON.parse(loaded.body) as SettingsDoc & {
        jira: { token: string };
        file: {
          sandbox?: { image?: string };
          jira?: { apiToken?: string };
          repos: { web: { custom?: string } };
        };
      };
      assert.equal(loadedDoc.jira.token, "set in file");
      assert.equal(loadedDoc.file.jira?.apiToken, "<redacted>");
      assert.equal(loadedDoc.file.sandbox?.image, IMAGE);
      assert.equal(loadedDoc.file.repos.web.custom, "keep-me");
      assert.equal((before.repos.web as { custom?: string }).custom, undefined);

      const saved = await putSettings(server.url, csrf, {
        revision: before.revision,
        repos: {
          web: {
            path: "~/code/web",
            test: "npm test",
            deliver: "pr",
            base: "main",
            prTitle: "[{issue}] {title}",
            branch: "{issue}-{slug}",
          },
          docs: { path: "~/code/docs", test: "npm test", deliver: "local" },
        },
        maxAttempts: 4,
        stallTimeoutMs: 60_000,
        keepWorktrees: true,
        maxFixRounds: 5,
        sandbox: { mode: "docker", allowDomains: ["example.com"] },
      });
      assert.equal(saved.status, 200, saved.body);
      assert.equal(saved.body.includes(TOKEN), false);
      const afterSave = JSON.parse(saved.body) as SettingsDoc;
      assert.notEqual(afterSave.revision, before.revision);
      assert.equal(afterSave.repos.web?.deliver, "pr");
      assert.equal(afterSave.repos.web?.base, "main");
      assert.equal(afterSave.repos.web?.prTitle, "[{issue}] {title}");
      assert.equal(afterSave.repos.web?.branch, "{issue}-{slug}");
      assert.equal(afterSave.repos.docs?.path, "~/code/docs");
      assert.equal(afterSave.maxAttempts, 4);
      assert.equal(afterSave.stallTimeoutMs, 60_000);
      assert.equal(afterSave.keepWorktrees, true);
      assert.equal(afterSave.maxFixRounds, 5);
      assert.equal(afterSave.sandbox?.mode, "docker");
      assert.deepEqual(afterSave.sandbox?.allowDomains, ["example.com"]);

      const again = JSON.parse((await text(`${server.url}/api/settings`)).body) as SettingsDoc;
      assert.equal(again.revision, afterSave.revision);
      assert.deepEqual(again.repos, afterSave.repos);
      assert.equal(again.maxAttempts, 4);
      assert.equal(again.keepWorktrees, true);
      assert.equal(again.sandbox?.mode, "docker");

      const file = JSON.parse(readFileSync(configPath, "utf8")) as {
        note: string;
        owner: string;
        adapter: string;
        maxConcurrent: number;
        keepWorktrees?: boolean;
        sandbox: { mode: string; image: string; allowDomains: string[] };
        workflows: { feature: { sandbox: { mode: string } } };
        repos: { web: { custom?: string; deliver?: string }; docs: { path: string } };
        jira: { apiToken: string };
      };
      assert.equal(file.note, "synthetic bench");
      assert.equal(file.owner, "synthetic");
      assert.equal(file.adapter, "mock");
      assert.equal(file.maxConcurrent, 2);
      assert.equal(file.keepWorktrees, true);
      assert.equal(file.sandbox.image, IMAGE);
      assert.equal(file.sandbox.mode, "docker");
      assert.deepEqual(file.sandbox.allowDomains, ["example.com"]);
      assert.equal(file.workflows.feature.sandbox.mode, "off");
      assert.equal(file.repos.web.custom, "keep-me");
      assert.equal(file.repos.web.deliver, "pr");
      assert.equal(file.repos.docs.path, "~/code/docs");
      assert.equal(file.jira.apiToken, TOKEN);

      const jobs = JSON.parse((await text(`${server.url}/api/jobs`)).body) as { repos: { name: string }[] };
      assert.deepEqual(
        jobs.repos.map((repo) => repo.name),
        ["docs", "web"],
      );
      assert.equal(server.output.stdout.includes(TOKEN), false);
      assert.equal(server.output.stderr.includes(TOKEN), false);
      assert.equal(server.output.stdout.includes(IMAGE), false);
    } finally {
      await stop(server.child);
    }
  });

  it("round-trips every overlay setting byte for byte, and ignores an echoed skills report, spend, and sandbox check", async () => {
    const { cwd, home, configPath } = workDir("kiln-settings-overlay-");
    mkdirSync(join(home, "plug", "skills", "foo"), { recursive: true });
    writeFileSync(join(home, "plug", "skills", "foo", "SKILL.md"), "# foo\n");
    const config = {
      ...seedConfig(),
      overlay: {
        workflows: "my-workflows",
        prompts: "my-prompts",
        skills: "~/my-skills",
        skillPaths: ["~/plug/skills", join(home, "missing")],
      },
    };
    const contents = `${JSON.stringify(config, null, 2)}\n`;
    writeFileSync(configPath, contents);
    const server = await startServe({ cwd, home });
    try {
      const csrf = csrfFrom((await text(`${server.url}/settings/workflows`)).body);
      const loaded = await text(`${server.url}/api/settings`);
      assert.equal(loaded.status, 200, loaded.body);
      const doc = JSON.parse(loaded.body) as SettingsDoc & {
        overlay: Record<string, unknown>;
        skillCheck: { skills: string[]; folders: { typed: string; exists: boolean }[] };
        spentToday: number;
        sandboxCheck: { on: boolean; problem?: string };
      };
      assert.deepEqual(doc.overlay, config.overlay);
      assert.equal(doc.spentToday, 0);
      assert.deepEqual(doc.sandboxCheck, { on: false }, "the sandbox is off, so docker is not probed");
      assert.deepEqual(doc.skillCheck.skills, ["foo"]);
      assert.deepEqual(
        doc.skillCheck.folders.map((folder) => [folder.typed, folder.exists]),
        [["~/my-skills", false], ["~/plug/skills", true], [join(home, "missing"), false]],
      );
      const saved = await putSettings(server.url, csrf, {
        revision: doc.revision,
        repos: doc.repos,
        adapter: "mock",
        maxConcurrent: 2,
        sandbox: { mode: "off", allowDomains: ["example.com"] },
        jira: { baseUrl: "https://example.atlassian.net", email: "dev@example.com", acceptanceField: "" },
        overlay: doc.overlay,
        skillCheck: doc.skillCheck,
        spentToday: 12.5,
        sandboxCheck: { on: true, problem: "echoed" },
      });
      assert.equal(saved.status, 200, saved.body);
      const savedDoc = JSON.parse(saved.body) as { spentToday: number; sandboxCheck: unknown };
      assert.equal(savedDoc.spentToday, 0);
      assert.deepEqual(savedDoc.sandboxCheck, { on: false });
      assert.equal(readFileSync(configPath, "utf8"), contents);
    } finally {
      await stop(server.child);
    }
  });

  it("rejects an invalid save with field errors and leaves the file unchanged", async () => {
    const { cwd, home, configPath } = workDir("kiln-settings-bad-");
    const server = await startServe({ cwd, home });
    try {
      const csrf = csrfFrom((await text(`${server.url}/history`)).body);
      const before = JSON.parse((await text(`${server.url}/api/settings`)).body) as SettingsDoc;
      const original = readFileSync(configPath, "utf8");

      const missing = await putSettings(server.url, csrf, {
        revision: before.revision,
        repos: { web: { path: "~/code/missing" } },
      });
      assert.equal(missing.status, 400, missing.body);
      const missingBody = JSON.parse(missing.body) as { error: string; fields: Record<string, string> };
      assert.match(missingBody.fields["repos.web.path"] ?? "", /does not exist or is not a directory/);
      assert.equal(readFileSync(configPath, "utf8"), original);
      assert.equal(missing.body.includes(TOKEN), false);

      const empty = await putSettings(server.url, csrf, {
        revision: before.revision,
        repos: { web: { path: "" } },
      });
      assert.equal(empty.status, 400, empty.body);
      assert.equal(JSON.parse(empty.body).fields["repos.web.path"], "Path is required.");
      assert.equal(readFileSync(configPath, "utf8"), original);

      const attempts = await putSettings(server.url, csrf, {
        revision: before.revision,
        repos: { web: { path: "~/code/web" } },
        maxAttempts: 0,
      });
      assert.equal(attempts.status, 400, attempts.body);
      assert.match(JSON.parse(attempts.body).fields.maxAttempts, /at least 1/);
      assert.equal(readFileSync(configPath, "utf8"), original);

      const token = await putSettings(server.url, csrf, {
        revision: before.revision,
        repos: { web: { path: "~/code/web" } },
        jira: { apiToken: SNEAKY },
      });
      assert.equal(token.status, 400, token.body);
      assert.match(JSON.parse(token.body).fields["jira.apiToken"] ?? "", /JIRA_API_TOKEN/);
      assert.equal(token.body.includes(SNEAKY), false);
      assert.equal(token.body.includes(TOKEN), false);
      assert.equal(readFileSync(configPath, "utf8"), original);
      assert.equal(readFileSync(configPath, "utf8").includes(SNEAKY), false);
    } finally {
      await stop(server.child);
    }
  });

  it("rejects a missing CSRF token and a cross-origin write", async () => {
    const { cwd, home, configPath } = workDir("kiln-settings-csrf-");
    const server = await startServe({ cwd, home });
    try {
      const csrf = csrfFrom((await text(`${server.url}/history`)).body);
      const before = JSON.parse((await text(`${server.url}/api/settings`)).body) as SettingsDoc;
      const original = readFileSync(configPath, "utf8");
      const body = JSON.stringify({
        revision: before.revision,
        repos: { web: { path: "~/code/docs", test: "npm test" } },
      });

      const missing = await text(`${server.url}/api/settings`, {
        method: "PUT",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body,
      });
      assert.equal(missing.status, 403);
      assert.match(missing.body, /CSRF token rejected/);
      assert.equal(readFileSync(configPath, "utf8"), original);

      const evil = await putSettings(
        server.url,
        csrf,
        { revision: before.revision, repos: { web: { path: "~/code/docs" } } },
        { Origin: "http://evil.example" },
      );
      assert.equal(evil.status, 403);
      assert.match(evil.body, /Cross-origin request rejected/);
      assert.equal(readFileSync(configPath, "utf8"), original);

      const evilHost = await raw(`${server.url}/api/settings`, {
        method: "PUT",
        headers: {
          Host: "evil.example",
          Accept: "application/json",
          "Content-Type": "application/json",
          "X-Kiln-CSRF": csrf,
        },
        body,
      });
      assert.equal(evilHost.status, 403);
      assert.match(evilHost.body, /Cross-origin request rejected/);
      assert.equal(readFileSync(configPath, "utf8"), original);
    } finally {
      await stop(server.child);
    }
  });

  it("rejects a stale write with 409 and does not clobber the file", async () => {
    const { cwd, home, configPath } = workDir("kiln-settings-stale-");
    const server = await startServe({ cwd, home });
    try {
      const csrf = csrfFrom((await text(`${server.url}/history`)).body);
      const before = JSON.parse((await text(`${server.url}/api/settings`)).body) as SettingsDoc;
      const disk = JSON.parse(readFileSync(configPath, "utf8")) as { note: string; repos: { web: { test?: string } } };
      disk.note = "edited on disk";
      writeFileSync(configPath, `${JSON.stringify(disk, null, 2)}\n`);

      const stale = await putSettings(server.url, csrf, {
        revision: before.revision,
        repos: {
          web: { path: "~/code/web", test: "npm run replaced" },
        },
        maxAttempts: 9,
      });
      assert.equal(stale.status, 409, stale.body);
      assert.match(stale.body, /changed on disk/);
      assert.equal(stale.body.includes(TOKEN), false);

      const file = JSON.parse(readFileSync(configPath, "utf8")) as {
        note: string;
        maxAttempts?: number;
        repos: { web: { test?: string } };
      };
      assert.equal(file.note, "edited on disk");
      assert.equal(file.repos.web.test, "npm test");
      assert.equal(file.maxAttempts, undefined);
    } finally {
      await stop(server.child);
    }
  });

  it("serves the React Pipeline whatever the view cookie says, since the view is chosen in the page, and serves every list page the same way", async () => {
    const { cwd, home } = workDir("kiln-view-");
    const server = await startServe({ cwd, home });
    try {
      const page = async (path: string, cookie?: string) => {
        const html = await (await fetch(`${server.url}${path}`, cookie ? { headers: { Cookie: cookie } } : {})).text();
        return html.includes('<div id="root">') ? "react" : "old";
      };
      for (const cookie of [undefined, "kiln-board=list", "kiln-board=columns", "kiln-board=bogus"]) {
        assert.equal(await page("/", cookie), "react", String(cookie));
      }
      assert.equal(await page("/?view=list"), "react");
      assert.equal(await page("/pipeline", "kiln-board=list"), "react");
      assert.equal(await page("/history", "kiln-board=list"), "react");
    } finally {
      await stop(server.child);
    }
  });

  it("serves the bundled fonts from its own origin and does not call a font host", async () => {
    const { cwd, home } = workDir("kiln-fonts-");
    const server = await startServe({ cwd, home });
    try {
      const page = await fetch(`${server.url}/history`);
      // The UI bundle is a build output CI does not have, so read the stylesheet it is built from.
      const html = readFileSync(join(root, "ui", "styles.css"), "utf8");
      assert.match(html, /@font-face/);
      assert.doesNotMatch(html, /fonts\.googleapis\.com|fonts\.gstatic\.com/);
      assert.match(page.headers.get("content-security-policy") ?? "", /font-src 'self'/);
      for (const name of ["source-sans-3-latin.woff2", "jetbrains-mono-latin.woff2"]) {
        const font = await fetch(`${server.url}/assets/fonts/${name}`);
        assert.equal(font.status, 200, name);
        assert.equal(font.headers.get("content-type"), "font/woff2");
        assert.equal(Buffer.from(await font.arrayBuffer()).subarray(0, 4).toString(), "wOF2");
      }
      const other = await fetch(`${server.url}/assets/fonts/..%2F..%2Fpackage.json`);
      assert.notEqual(other.status, 200);
    } finally {
      await stop(server.child);
    }
  });

  it("serves the React shell for the Pipeline and Inbox, and their JSON", async () => {
    const { cwd, home, configPath } = workDir("kiln-ui-shell-");
    const config = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    config.board = { theme: "nord" }; // an old id: resolves to dark
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
    const server = await startServe({ cwd, home });
    try {
      for (const path of ["/", "/pipeline", "/board", "/inbox", "/inbox?kind=stuck&job=x"]) {
        const shell = await fetch(`${server.url}${path}`);
        const html = await shell.text();
        assert.equal(shell.status, 200, path);
        assert.match(html, /<html lang="en" data-theme="dark">/);
        assert.match(html, /<div id="root">/);
        assert.match(shell.headers.get("content-security-policy") ?? "", /script-src 'self'/);
      }
      for (const path of ["/history", "/repos"]) {
        const list = await fetch(`${server.url}${path}`);
        assert.match(await list.text(), /<div id="root">/, path);
        assert.match(list.headers.get("content-security-policy") ?? "", /script-src 'self'/);
      }
      assert.match(await (await fetch(`${server.url}/settings`)).text(), /<html lang="en" data-theme="dark">/);

      const view = (await (await fetch(`${server.url}/api/pipeline`)).json()) as { cards: unknown[]; counts: unknown; inbox: unknown; stats: { cap: unknown } };
      assert.deepEqual(view.cards, []);
      assert.deepEqual(view.counts, { running: 0, needsYou: 0, hand: 0, queued: 0 });
      assert.deepEqual(view.inbox, { total: 0, items: [] });
      assert.equal(view.stats.cap, null);

      const inbox = (await (await fetch(`${server.url}/api/inbox`)).json()) as { items: unknown[]; counts: unknown };
      assert.deepEqual(inbox.items, []);
      assert.deepEqual(inbox.counts, { all: 0, decide: 0, merge: 0, answer: 0, stuck: 0 });

      const payload = (await (await fetch(`${server.url}/api/board`)).json()) as { spendText?: string; version?: string; paused?: boolean; sandbox?: string; tickSeconds?: number | null };
      assert.match(payload.spendText ?? "", /^today \d{4}-\d{2}-\d{2} {2}\$0\.00 \/ /);
      assert.equal(typeof payload.version, "string");
      assert.equal(payload.paused, false);
      assert.equal(payload.sandbox, "off");
      assert.ok(payload.tickSeconds === null || typeof payload.tickSeconds === "number");
      assert.equal((await fetch(`${server.url}/assets/app/nope.js`)).status, 404);
      assert.equal((await fetch(`${server.url}/assets/app/..%2F..%2Fpackage.json`)).status, 404);
    } finally {
      await stop(server.child);
    }
  });

  it("edits triggers, routes, jira, and the raw file without leaking the token", async () => {
    const { cwd, home, configPath } = workDir("kiln-settings-file-");
    const server = await startServe({ cwd, home });
    try {
      const page = await text(`${server.url}/settings`);
      const csrf = csrfFrom(page.body);
      assert.match((await text(`${server.url}/triggers`)).body, /<div id="root">/);
      const triggerRowsDoc = JSON.parse((await text(`${server.url}/api/triggers`)).body) as { id: string; recent: unknown[] }[];
      assert.ok(triggerRowsDoc.some((row) => row.id === "review-requests" && Array.isArray(row.recent)));
      const before = JSON.parse((await text(`${server.url}/api/settings`)).body) as SettingsDoc & {
        file: Record<string, unknown>;
      };
      assert.equal(JSON.stringify(before).includes(TOKEN), false);

      const saved = await putSettings(server.url, csrf, {
        revision: before.revision,
        repos: before.repos,
        maxConcurrent: 3,
        adapter: "mock",
        triggers: [{ id: "sample-ready", kind: "jira", repo: "web", every: "5m", label: "sample", status: "Ready" }],
        routes: [{ id: "sample-ready", trigger: "sample-ready", action: "create", workflow: "feature", repo: "web" }],
        jira: {
          baseUrl: "https://example.atlassian.net",
          email: "dev@example.com",
          acceptanceField: "customfield_10001",
        },
        overlay: { workflows: "workflows", skillPaths: ["/tmp/example-skills"] },
      });
      assert.equal(saved.status, 200, saved.body);
      assert.equal(saved.body.includes(TOKEN), false);
      const written = JSON.parse(readFileSync(configPath, "utf8")) as {
        owner: string;
        maxConcurrent: number;
        adapter: string;
        triggers: { id: string; every?: string }[];
        routes: { id: string }[];
        jira: { apiToken: string; acceptanceField: string; baseUrl: string };
        overlay: { workflows: string; skillPaths: string[] };
      };
      assert.equal(written.owner, "synthetic");
      assert.equal(written.maxConcurrent, 3);
      assert.equal(written.adapter, "mock");
      assert.equal(written.jira.apiToken, TOKEN);
      assert.equal(written.jira.baseUrl, "https://example.atlassian.net");
      assert.equal(written.jira.acceptanceField, "customfield_10001");
      assert.equal(written.triggers.some((item) => item.id === "sample-ready" && item.every === "5m"), true);
      assert.equal(written.routes.some((item) => item.id === "sample-ready"), true);
      assert.deepEqual(written.overlay.skillPaths, ["/tmp/example-skills"]);
      const savedDoc = JSON.parse(saved.body) as { revision: string; file: { jira?: { apiToken?: string } } };
      assert.equal(savedDoc.file.jira?.apiToken, "<redacted>");

      const broken = await text(`${server.url}/api/settings`, {
        method: "PUT",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "X-Kiln-CSRF": csrf,
        },
        body: "{",
      });
      assert.equal(broken.status, 400, broken.body);
      assert.match(broken.body, /not JSON/);
      assert.equal(JSON.parse(readFileSync(configPath, "utf8")).jira.apiToken, TOKEN);

      const current = JSON.parse((await text(`${server.url}/api/settings`)).body) as {
        revision: string;
        file: Record<string, unknown>;
      };
      const disk = JSON.parse(readFileSync(configPath, "utf8")) as { note?: string };
      disk.note = "on disk";
      writeFileSync(configPath, `${JSON.stringify(disk, null, 2)}\n`);
      const stale = await putSettings(server.url, csrf, { revision: current.revision, file: { ...current.file, note: "stale" } });
      assert.equal(stale.status, 409, stale.body);
      assert.equal(stale.body.includes(TOKEN), false);
      assert.equal(JSON.parse(readFileSync(configPath, "utf8")).note, "on disk");

      const fresh = JSON.parse((await text(`${server.url}/api/settings`)).body) as {
        revision: string;
        file: { jira?: { apiToken?: string }; maxConcurrent?: number };
      };
      assert.equal(JSON.stringify(fresh).includes(TOKEN), false);
      assert.equal(fresh.file.jira?.apiToken, "<redacted>");
      const round = await putSettings(server.url, csrf, {
        revision: fresh.revision,
        file: { ...fresh.file, maxConcurrent: 4 },
      });
      assert.equal(round.status, 200, round.body);
      assert.equal(round.body.includes(TOKEN), false);
      const afterRound = JSON.parse(readFileSync(configPath, "utf8")) as {
        maxConcurrent: number;
        note: string;
        jira: { apiToken: string };
        adapter: string;
      };
      assert.equal(afterRound.maxConcurrent, 4);
      assert.equal(afterRound.note, "on disk");
      assert.equal(afterRound.jira.apiToken, TOKEN);

      const planted = structuredClone(fresh.file) as { jira?: { apiToken?: string } };
      if (!planted.jira) planted.jira = {};
      planted.jira.apiToken = SNEAKY;
      const rejected = await putSettings(server.url, csrf, {
        revision: JSON.parse(round.body).revision as string,
        file: planted,
      });
      assert.equal(rejected.status, 400, rejected.body);
      assert.match(JSON.parse(rejected.body).fields["file.jira.apiToken"] ?? "", /JIRA_API_TOKEN/);
      assert.equal(rejected.body.includes(SNEAKY), false);
      assert.equal(rejected.body.includes(TOKEN), false);
      assert.equal(JSON.parse(readFileSync(configPath, "utf8")).jira.apiToken, TOKEN);

      const invalid = await putSettings(server.url, csrf, {
        revision: JSON.parse(round.body).revision as string,
        file: { ...fresh.file, adapter: "nope" },
      });
      assert.equal(invalid.status, 400, invalid.body);
      assert.ok(JSON.parse(invalid.body).fields.adapter);
      assert.equal(JSON.parse(readFileSync(configPath, "utf8")).adapter, afterRound.adapter);
      assert.equal(JSON.parse(readFileSync(configPath, "utf8")).jira.apiToken, TOKEN);
    } finally {
      await stop(server.child);
    }
  });
});

const SECTIONS = ["repos", "limits", "sandbox", "triggers", "jira", "workflows", "appearance", "file"];

describe("settings sections", () => {
  it("serves the React shell at each section's address and 404s anything else", async () => {
    const { cwd, home } = workDir("kiln-settings-sections-");
    const server = await startServe({ cwd, home });
    try {
      for (const path of ["/settings", ...SECTIONS.map((id) => `/settings/${id}`)]) {
        const page = await text(`${server.url}${path}`);
        assert.equal(page.status, 200, path);
        assert.match(page.body, /<div id="root">/, path);
        assert.equal(page.body.includes(TOKEN), false, path);
      }
      for (const path of ["/settings/global", "/settings/routes", "/settings/overlay", "/settings/advanced", "/settings/nope", "/settings/repos/x"]) {
        assert.equal((await text(`${server.url}${path}`)).status, 404, path);
      }
    } finally {
      await stop(server.child);
    }
  });

  it("serves the tab icon for a theme, and the same default for an unknown one", async () => {
    const { cwd, home } = workDir("kiln-settings-icon-");
    const server = await startServe({ cwd, home });
    try {
      const fill = async (theme: string) => {
        const reply = await text(`${server.url}/api/favicon?theme=${theme}`);
        assert.equal(reply.status, 200);
        const href = (JSON.parse(reply.body) as { href: string }).href;
        assert.ok(href.startsWith("data:image/svg+xml,"));
        return /<rect[^>]*fill="([^"]+)"/.exec(decodeURIComponent(href.slice("data:image/svg+xml,".length)))?.[1];
      };
      const dark = await fill("dark");
      const gruvbox = await fill("gruvbox");
      assert.ok(dark && gruvbox);
      assert.notEqual(dark, gruvbox);
      assert.equal(await fill("nope"), dark);
    } finally {
      await stop(server.child);
    }
  });
});
