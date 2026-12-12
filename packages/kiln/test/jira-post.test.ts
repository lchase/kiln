import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { loadKilnConfig, type LoadedKilnConfig } from "../src/config.js";
import { readEvents } from "../src/events.js";
import { writeFindings } from "../src/findings.js";
import { postResultToJira } from "../src/jira-post.js";
import { writeJob } from "../src/jobs.js";

const TOKEN = "kiln-test-token";
const BASE = "https://acme.atlassian.net";
const keep: string[] = [];

after(() => {
  for (const dir of keep) rmSync(dir, { recursive: true, force: true });
});

const FINDINGS = [
  "# Findings: Spike the cache",
  "",
  "## Questions",
  "- Does it scale?",
  "",
  "## Answers",
  "It does. Evidence: `src/cache.ts`.",
  "",
  "## Unconfirmed",
  "Nothing.",
  "",
  "## Implications for dependent tickets",
  "Go ahead.",
].join("\n");

function tempKiln(): LoadedKilnConfig {
  const cwd = mkdtempSync(join(tmpdir(), "kiln-jira-post-"));
  keep.push(cwd);
  const home = join(cwd, "home");
  const kiln = join(home, ".kiln");
  const checkout = join(cwd, "web");
  mkdirSync(kiln, { recursive: true });
  mkdirSync(checkout);
  const configPath = join(kiln, "kiln.config.json");
  writeFileSync(configPath, `${JSON.stringify({ repos: { web: { path: checkout } } })}\n`);
  return loadKilnConfig(configPath, { home });
}

function addJob(config: LoadedKilnConfig, source: { kind: string; ref: string }): string {
  const { job } = writeJob(config, {
    workflow: "investigation",
    repo: "web",
    specText: "Spike the cache.\n",
    title: "Spike the cache",
    dependsOn: [],
    source: source as never,
  });
  return job.id;
}

const env = { JIRA_BASE_URL: BASE, JIRA_EMAIL: "dev@example.com", JIRA_API_TOKEN: TOKEN };

interface Call {
  url: string;
  body: unknown;
  headers: Record<string, string>;
}

/** Answers 201 to a comment and 200 to an attachment. `failAttachment` answers that one with a 500. */
function stub(options: { failAttachment?: boolean } = {}): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, body: init?.body, headers: { ...(init?.headers as Record<string, string>) } });
    if (url.endsWith("/comment")) return new Response(JSON.stringify({ id: "10001" }), { status: 201 });
    if (options.failAttachment) return new Response(JSON.stringify({ errorMessages: ["boom"] }), { status: 500 });
    return new Response(JSON.stringify([{ id: "20002" }]), { status: 200 });
  };
  return { fetch: fetchImpl, calls };
}

function jiraEvents(config: LoadedKilnConfig, name: "jira.posted" | "jira.failed") {
  return readEvents(config.kilnDir, { warn: () => {} }).filter((event) => event.event === name);
}

describe("postResultToJira", () => {
  it("posts a formatted comment and attaches the findings, then does nothing the second time", async () => {
    const config = tempKiln();
    const id = addJob(config, { kind: "jira", ref: "ACME-7" });
    writeFindings(config.kilnDir, id, FINDINGS);
    const first = stub();
    const out = await postResultToJira(config, id, { fetch: first.fetch, env });
    assert.match(out, /Posted the comment and attachment to ACME-7/);
    assert.equal(first.calls.length, 2);
    assert.equal(first.calls[0]?.url, `${BASE}/rest/api/3/issue/ACME-7/comment`);
    const comment = JSON.parse(String(first.calls[0]?.body)) as { body: { type: string; content: { type: string }[] } };
    assert.equal(comment.body.type, "doc");
    assert.equal(comment.body.content[0]?.type, "heading");
    assert.equal(first.calls[1]?.url, `${BASE}/rest/api/3/issue/ACME-7/attachments`);
    assert.equal(first.calls[1]?.headers["X-Atlassian-Token"], "no-check");
    const form = first.calls[1]?.body as FormData;
    const file = form.get("file") as File;
    assert.equal(file.name, "ACME-7-findings.md");
    assert.match(await file.text(), /## Implications for dependent tickets/);
    assert.deepEqual(
      jiraEvents(config, "jira.posted").map((event) => (event.event === "jira.posted" ? event.properties.part : "")),
      ["comment", "attachment"],
    );

    const second = stub();
    assert.match(await postResultToJira(config, id, { fetch: second.fetch, env }), /Already posted to ACME-7/);
    assert.equal(second.calls.length, 0);
  });

  it("posts nothing for a job that did not come from Jira", async () => {
    const config = tempKiln();
    const id = addJob(config, { kind: "file", ref: "spec.md" });
    writeFindings(config.kilnDir, id, FINDINGS);
    const calls = stub();
    assert.match(await postResultToJira(config, id, { fetch: calls.fetch, env }), /did not come from Jira/);
    assert.equal(calls.calls.length, 0);
    assert.equal(jiraEvents(config, "jira.failed").length, 0);
  });

  it("records a failed attachment, keeps the comment, and retries only the attachment", async () => {
    const config = tempKiln();
    const id = addJob(config, { kind: "jira", ref: "ACME-8" });
    writeFindings(config.kilnDir, id, FINDINGS);
    const broken = stub({ failAttachment: true });
    await assert.rejects(postResultToJira(config, id, { fetch: broken.fetch, env }), /Could not post to ACME-8 \(attachment\).*HTTP 500/);
    const failed = jiraEvents(config, "jira.failed");
    assert.equal(failed.length, 1);
    assert.equal(failed[0]?.event === "jira.failed" ? failed[0].properties.part : "", "attachment");

    const retry = stub();
    assert.match(await postResultToJira(config, id, { fetch: retry.fetch, env }), /Posted the attachment to ACME-8/);
    assert.deepEqual(
      retry.calls.map((call) => call.url.split("/").pop()),
      ["attachments"],
    );
  });

  it("records missing credentials as a setup failure without calling Jira", async () => {
    const config = tempKiln();
    const id = addJob(config, { kind: "jira", ref: "ACME-9" });
    writeFindings(config.kilnDir, id, FINDINGS);
    const calls = stub();
    await assert.rejects(postResultToJira(config, id, { fetch: calls.fetch, env: {} }), /credentials are missing/);
    assert.equal(calls.calls.length, 0);
    const failed = jiraEvents(config, "jira.failed");
    assert.equal(failed[0]?.event === "jira.failed" ? failed[0].properties.part : "", "setup");
  });

  it("fails when the job has no findings yet", async () => {
    const config = tempKiln();
    const id = addJob(config, { kind: "jira", ref: "ACME-10" });
    await assert.rejects(postResultToJira(config, id, { fetch: stub().fetch, env }), /findings are missing/);
  });

  it("masks secrets in the comment and the attachment", async () => {
    const config = tempKiln();
    const id = addJob(config, { kind: "jira", ref: "ACME-11" });
    const leaky = `${FINDINGS}\n\nIt used ${TOKEN} and ghp_${"a".repeat(30)} in the config.\n`;
    writeFindings(config.kilnDir, id, leaky);
    const calls = stub();
    await postResultToJira(config, id, { fetch: calls.fetch, env });
    const comment = String(calls.calls[0]?.body);
    const attached = await ((calls.calls[1]?.body as FormData).get("file") as File).text();
    for (const text of [comment, attached]) {
      assert.equal(text.includes(TOKEN), false);
      assert.equal(text.includes("ghp_"), false);
    }
  });

  it("trims a long comment at a paragraph break and points at the attachment", async () => {
    const config = tempKiln();
    const id = addJob(config, { kind: "jira", ref: "ACME-12" });
    const long = `${FINDINGS}\n\n${Array.from({ length: 800 }, (_, i) => `Paragraph ${i} ${"x".repeat(40)}.`).join("\n\n")}\n`;
    writeFindings(config.kilnDir, id, long);
    const calls = stub();
    await postResultToJira(config, id, { fetch: calls.fetch, env });
    const comment = String(calls.calls[0]?.body);
    assert.ok(comment.length < 32_000, `comment is ${comment.length} characters`);
    assert.match(comment, /Trimmed for Jira's size limit/);
    assert.match(comment, /ACME-12-findings\.md/);
    const attached = await ((calls.calls[1]?.body as FormData).get("file") as File).text();
    assert.match(attached, /Paragraph 799 /);
  });
});
