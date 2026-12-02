import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { overlaySkillReport } from "../src/config.js";
import { builtinSkillsDir, packageRoot } from "../src/paths.js";
import { injectSkillDirs, installedYakLoadsSkills, materializeWorkflow, workflowNamesSkills } from "../src/workflow.js";

const keep: string[] = [];
after(() => {
  for (const dir of keep) rmSync(dir, { recursive: true, force: true });
});

const SHIPPED = ["code-review", "pr", "show-evidence", "smart-review", "tdd"];
const YAML = [
  "steps:",
  "  - id: plain",
  "    agent:",
  "      prompt: { inline: hi }",
  "  - id: picky",
  "    agent:",
  "      prompt: { inline: hi }",
  "      skills: [tdd]",
].join("\n");

describe("built-in skills", () => {
  it("ships the five skills with a licence notice for each", () => {
    const dir = builtinSkillsDir();
    assert.ok(dir, "skills/ is in the package");
    const notices = readFileSync(join(packageRoot(), "THIRD_PARTY_NOTICES.md"), "utf8");
    for (const name of SHIPPED) {
      assert.ok(existsSync(join(dir, name, "SKILL.md")), `${name}/SKILL.md`);
      assert.ok(notices.includes(`skills/${name}`), `${name} named in THIRD_PARTY_NOTICES.md`);
    }
    for (const file of ["MIT-mattpocock-skills.txt", "Apache-2.0-humanlayer.txt"]) {
      assert.ok(existsSync(join(packageRoot(), "licenses", file)), file);
    }
    const files = JSON.parse(readFileSync(join(packageRoot(), "package.json"), "utf8")).files as string[];
    for (const entry of ["skills", "licenses", "THIRD_PARTY_NOTICES.md"]) assert.ok(files.includes(entry), entry);
  });

  it("lists them in the skill report, apart from the operator's own", () => {
    const home = mkdtempSync(join(tmpdir(), "kiln-builtin-"));
    keep.push(home);
    const report = overlaySkillReport(join(home, ".kiln"), home, undefined);
    assert.deepEqual(report.builtin, SHIPPED);
    assert.deepEqual(report.skills, []);
    assert.deepEqual(report.skillDirs, []);
  });

  it("adds the shipped directory only to a step that names skills", () => {
    const out = injectSkillDirs(YAML, ["/u/skills"], ["/b/skills"]).split("\n");
    const plain = out.slice(0, out.indexOf("  - id: picky"));
    const picky = out.slice(out.indexOf("  - id: picky"));
    assert.deepEqual(plain.filter((line) => line.includes('"/')), ['        - "/u/skills"']);
    assert.deepEqual(picky.filter((line) => line.includes('"/')), ['        - "/b/skills"', '        - "/u/skills"']);
  });

  it("adds nothing to a step with no skills when the operator has no skill folders", () => {
    const out = injectSkillDirs(YAML, [], ["/b/skills"]);
    assert.equal((out.match(/skillDirs:/g) ?? []).length, 1);
    assert.equal(injectSkillDirs(YAML, [], []), YAML);
  });

  it("gives each named step only the skills it names, and no other step the built-in directory", () => {
    const home = mkdtempSync(join(tmpdir(), "kiln-builtin-"));
    keep.push(home);
    const builtin = builtinSkillsDir() as string;
    const path = materializeWorkflow(home, "jbuiltin", "feature", { builtinSkillDirs: [builtin] });
    const text = readFileSync(path, "utf8");
    const skillsByStep = new Map<string, string>();
    for (const part of text.split(/\n\s*- id: /).slice(1)) {
      const id = part.split("\n")[0] ?? "";
      const skills = /skills: \[([^\]]+)\]/.exec(part)?.[1];
      if (skills) skillsByStep.set(id, skills);
    }
    assert.deepEqual(
      [...skillsByStep],
      [["build", "tdd"], ["code", "smart-review"], ["standards", "code-review"], ["evidence", "show-evidence"], ["approver", "pr"]],
    );
    assert.equal(text.split(`"${builtin}"`).length - 1, 5, "one skillDirs entry per step that names skills");
    assert.ok(workflowNamesSkills(text));
    const plain = materializeWorkflow(home, "jfix", "fix", { builtinSkillDirs: [builtin] });
    assert.doesNotMatch(readFileSync(plain, "utf8"), /skillDirs:/);
    assert.equal(workflowNamesSkills(readFileSync(plain, "utf8")), false);
  });

  it("recognises an installed yak that keeps agent.skills", () => {
    assert.equal(installedYakLoadsSkills(), true);
  });
});
