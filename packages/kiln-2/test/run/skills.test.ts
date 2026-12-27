import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { WorkStage } from '../../src/factory/types.js'
import { Imports } from '../../src/run/imports.js'
import { visitWorkflow } from '../../src/run/visit.js'
import { REPO, setup } from './setup.js'

/** A repository with two skills, and a tag for its only commit. */
function skillRepository() {
  const dir = mkdtempSync(path.join(tmpdir(), 'kiln2-skills-'))
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: dir, encoding: 'utf8' }).trim()
  for (const name of ['tdd', 'secret']) {
    mkdirSync(path.join(dir, name, 'scripts'), { recursive: true })
    writeFileSync(path.join(dir, name, 'SKILL.md'), `---\nname: ${name}\n---\n\nThe first ${name}.\n`)
    writeFileSync(path.join(dir, name, 'scripts', 'run.sh'), '#!/bin/sh\necho hi\n')
  }
  git('init', '--quiet')
  git('add', '-A')
  git('commit', '--quiet', '-m', 'start')
  git('tag', '-a', 'v1', '-m', 'v1')
  return { dir, git, commit: git('rev-parse', 'HEAD') }
}

let k: ReturnType<typeof setup> | undefined
afterEach(() => {
  k?.runner.close()
  k?.store.close()
  k = undefined
})

describe('Imports', () => {
  it('fetches a commit once, and says so when it is not one', async () => {
    const { dir, git, commit } = skillRepository()
    const imports = new Imports(mkdtempSync(path.join(tmpdir(), 'kiln2-imports-')), { 'matt/skills': dir })
    const source = { repo: 'matt/skills', commit }
    expect(imports.find(source)).toEqual({ problem: expect.stringContaining('still fetching') })
    expect(await imports.settled()).toBe(true)
    const found = imports.find(source) as { dir: string }
    expect(readdirSync(found.dir).sort()).toEqual(['secret', 'tdd'])
    expect(await imports.settled()).toBe(false)

    for (const other of ['b'.repeat(40), git('rev-parse', 'v1')]) {
      imports.find({ ...source, commit: other })
      await imports.settled()
      expect(imports.find({ ...source, commit: other })).toEqual({ problem: expect.stringContaining("can't be fetched") })
    }
    expect(readdirSync(path.dirname(found.dir))).toEqual([commit])
  })
})

describe('a task with skills', () => {
  it("starts with its lead, gives only the stage's skills, and keeps them when the source is gone", async () => {
    const { dir, commit } = skillRepository()
    k = setup({ plan: [{ steps: ['Do it'] }], build: ['Built it.'] }, {})
    const runner = (k.runner = k.newRunner({ repos: { [REPO]: k.repo, 'matt/skills': dir } }))
    const write = (file: string, text: string) => {
      mkdirSync(path.dirname(path.join(k!.factoryDir, file)), { recursive: true })
      writeFileSync(path.join(k!.factoryDir, file), text)
    }
    write('skills/implement/SKILL.md', '---\nname: implement\ndisable-model-invocation: true\n---\n\nThe first implement.\n')
    write('imports/matt.yaml', `source: matt/skills@${commit}\nskills: { include: ['*'] }\n`)
    const file = path.join(k.factoryDir, 'factory.yaml')
    const text = readFileSync(file, 'utf8')
    const prompt = '      prompt: { file: stages/build.md }\n'
    expect(text).toContain(prompt)
    writeFileSync(file, text.replace(prompt, `${prompt}      x-kiln: { skill: implement, skills: [tdd] }\n`).replace('        artifacts:\n', '        skills: []\n        artifacts:\n'))

    const id = k.add()
    runner.wake()
    await runner.idle()
    expect(k.store.get(id)).toMatchObject({ state: 'waiting' })

    // Everything it came from is gone or different now.
    rmSync(dir, { recursive: true })
    renameSync(path.join(k.home, 'imports'), path.join(k.home, 'moved'))
    write('skills/implement/SKILL.md', '---\nname: implement\n---\n\nThe second implement.\n')
    runner.answer(id, { approval: 'plan#1/plan_ok', answer: 'approve', by: 'lawrence' })
    await runner.idle()
    expect(k.store.get(id)).toMatchObject({ state: 'done' })

    const taskDir = path.join(k.home, 'tasks', String(id))
    const steps = Object.fromEntries(
      readdirSync(path.join(taskDir, 'visits')).map((name) => {
        const { name: stage, steps } = JSON.parse(readFileSync(path.join(taskDir, 'visits', name), 'utf8')) as {
          name: string
          steps: { agent: { prompt: { inline: string }; tools: string[]; skillDirs?: string[]; skillPlugin?: string } }[]
        }
        return [stage, steps[0]!.agent]
      }),
    )
    expect(steps.plan).not.toHaveProperty('skillDirs')
    expect(steps.plan?.tools).not.toContain('Skill')
    expect(steps.plan?.tools).not.toContain('Task')
    expect(steps.build?.prompt.inline).toMatch(/^\/kiln:implement /)
    expect(steps.build).toMatchObject({ skillPlugin: 'kiln', maxSubagents: 8, tools: expect.arrayContaining(['Skill', 'Task']) })
    const [folder] = steps.build!.skillDirs!
    expect(readdirSync(folder!).sort()).toEqual(['implement', 'tdd'])
    expect(readFileSync(path.join(folder!, 'implement', 'SKILL.md'), 'utf8')).toContain('The first implement.')
    expect(statSync(path.join(folder!, 'tdd', 'scripts', 'run.sh')).mode & 0o111).not.toBe(0)
    expect(existsSync(path.join(k.worktree(id), 'skills'))).toBe(false)
  })

  it('can start agents with only a lead skill, and then has no other skill to start', () => {
    const lead = { name: 'smart-review', dir: 'skills/smart-review' }
    const stage: WorkStage = { kind: 'work', name: 'review', worker: 'w', prompt: '', artifacts: [], checks: [], lead, skills: [], maxQuestions: 0, gates: [], to: [] }
    const { steps } = visitWorkflow({ stage, prompt: 'x', mayAsk: false }) as { steps: { agent: { tools: string[]; maxSubagents?: number } }[] }
    expect(steps[0]?.agent).toMatchObject({ maxSubagents: 8, tools: expect.arrayContaining(['Task']) })
    expect(steps[0]?.agent.tools).not.toContain('Skill')
  })
})
