import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { payloadOf, problems, titleFromMarkdown, titleFromPrompt, type IntakeForm } from "../ui/lib/intake.js";

const form = (patch: Partial<IntakeForm> = {}): IntakeForm => ({
  repo: "web",
  workflow: "feature",
  kind: "prompt",
  prompt: "Show the weekly summary\n",
  specPath: "",
  ticketsDir: "",
  jiraKey: "",
  issue: "",
  title: "",
  titleDirty: false,
  after: [],
  ...patch,
});

describe("add job form", () => {
  it("titles a prompt from its first line and a spec from its first heading", () => {
    assert.equal(titleFromPrompt("\n  Show it  \nmore"), "Show it");
    assert.equal(titleFromPrompt("x".repeat(100)), `${"x".repeat(77)}...`);
    assert.equal(titleFromMarkdown("intro\n# The Heading \n## Sub"), "The Heading");
    assert.equal(titleFromMarkdown("no heading"), "");
  });

  it("names what blocks Add for each source", () => {
    assert.deepEqual(problems(form()), { repo: "", workflow: "", source: "" });
    assert.equal(problems(form({ prompt: "  " })).source, "Prompt is required.");
    assert.equal(problems(form({ kind: "spec" })).source, "Choose a spec file.");
    assert.equal(problems(form({ kind: "tickets" })).source, "Choose a tickets folder.");
    assert.equal(problems(form({ kind: "jira", jiraKey: " " })).source, "Enter a Jira issue.");
    assert.equal(problems(form({ repo: "", workflow: "" })).repo, "Choose a repo.");
    assert.equal(problems(form({ repo: "", workflow: "" })).workflow, "Choose a workflow.");
  });

  it("builds the same body the old drawer sent", () => {
    assert.deepEqual(payloadOf(form(), false), { repo: "web", workflow: "feature", source: { kind: "prompt", text: "Show the weekly summary\n" } });
    // A title is sent only when typed; issue and after ride along; tickets take neither.
    assert.deepEqual(payloadOf(form({ issue: " abc-1 ", title: "T", titleDirty: true, after: ["j1"] }), true), {
      repo: "web",
      workflow: "feature",
      source: { kind: "prompt", text: "Show the weekly summary\n" },
      dryRun: true,
      issue: "abc-1",
      title: "T",
      after: ["j1"],
    });
    assert.deepEqual(payloadOf(form({ kind: "tickets", ticketsDir: "/t", issue: "x", title: "y", titleDirty: true, after: ["j1"] }), false), {
      repo: "web",
      workflow: "feature",
      source: { kind: "tickets", dir: "/t" },
    });
    assert.deepEqual(payloadOf(form({ kind: "jira", jiraKey: " proj-1 ", issue: "x", after: ["j1"] }), false), {
      repo: "web",
      workflow: "feature",
      source: { kind: "jira", key: "proj-1" },
      after: ["j1"],
    });
    assert.deepEqual(payloadOf(form({ kind: "spec", specPath: "/s.md" }), false).source, { kind: "spec", path: "/s.md" });
  });
});
