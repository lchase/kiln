import { describe, expect, it } from 'vitest'
import { narrow } from '../../src/run/narrow.js'

const PACKAGES: Record<string, object> = {
  'package.json': { name: 'root', scripts: { test: 'npm run build && vitest run', all: 'npm test -w a && npm test -w b', lint: 'eslint .', loose: 'vitest run; echo done' } },
  'packages/app/package.json': { name: '@me/app', scripts: { test: 'vitest run', 'test:unit': 'NODE_ENV=test jest --ci', e2e: 'playwright test', cover: 'vitest run --coverage', some: 'vitest run test/unit' } },
}
const FILES = ['packages/app/test/a.test.ts', 'packages/app/test/[b] c.test.ts']
const read = async (name: string) => (PACKAGES[name] ? JSON.stringify(PACKAGES[name]) : undefined)
const run = (check: string, files = FILES) => narrow(check, files, read, ['.', 'packages/app'])
const command = async (check: string, files?: string[]) => (await run(check, files))?.command

describe('a check for a few test files', () => {
  it('names them from the folder where the runner starts', async () => {
    const inApp = "test/a.test.ts 'test/[b] c.test.ts' --coverage.enabled=false"
    for (const check of ['npm test -w @me/app', 'npm run test --workspace=packages/app', 'npm --prefix packages/app test', 'cd packages/app && npm test']) {
      expect(await run(check)).toEqual({ command: `${check} -- ${inApp}`, files: FILES })
    }
    expect(await command('npm test -w @me/app -- --project unit')).toBe(`npm test -w @me/app -- --project unit ${inApp}`)
    expect(await command('cd packages/app && yarn test')).toBe(`cd packages/app && yarn test ${inApp}`)
    expect(await command('npm test', ['test/a.test.ts'])).toBe('npm test -- test/a.test.ts --coverage.enabled=false')
    expect(await command('npx vitest run', ['test/a.test.ts'])).toBe('npx vitest run test/a.test.ts --coverage.enabled=false')
  })

  it('writes a name as a pattern where the runner reads one', async () => {
    expect(await command('npm run test:unit -w @me/app')).toBe("npm run test:unit -w @me/app -- 'test/a\\.test\\.ts' 'test/\\[b\\] c\\.test\\.ts' --coverage=false")
    expect(await command('npm run e2e -w @me/app', FILES.slice(0, 1))).toBe("npm run e2e -w @me/app -- 'test/a\\.test\\.ts'")
  })

  it('runs no tests when none of the files is in its folder', async () => {
    expect(await run('npm test -w @me/app', ['test/x.test.ts'])).toEqual({ command: 'npm test -w @me/app -- ../../test/x.test.ts --coverage.enabled=false --passWithNoTests', files: [] })
  })

  it('stays whole when Kiln does not know for sure what it does', async () => {
    const unsure = [
      'pytest', 'make test', 'npm run all', 'npm run loose', 'npm run lint', 'npm run gone', 'npm test -ws', 'npm test -w @me/other', 'npm test | cat', 'npm test; true', 'npm test || true', 'npm test $(x)', '(npm test)', 'npm test > out',
      // Already only a part of the tests, or a coverage that a few files can't reach.
      'npm run some -w @me/app', 'npm run cover -w @me/app', 'npx vitest run --shard=1/2', 'npx vitest related a.ts', 'npx vitest run --changed', 'npx jest --shard 1/2', 'npx playwright show-report', 'cd - && npx vitest run', '',
    ]
    for (const check of unsure) expect([check, await run(check)]).toEqual([check, undefined])
    expect(await run('npm test', [])).toBeUndefined()
  })
})
