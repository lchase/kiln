import { defineConfig } from 'vitest/config'

// Runs many Kilns at once and needs the whole machine, so it waits until the other tests are done. Beside them, it
// slows them down past their time limit.
const HEAVY = 'test/run/survives.test.ts'

// Separate from vite.config.ts, whose root is the UI.
export default defineConfig({
  test: {
    projects: [
      { test: { name: 'tests', include: ['test/**/*.test.ts'], exclude: [HEAVY], sequence: { groupOrder: 0 } } },
      { test: { name: 'survives', include: [HEAVY], sequence: { groupOrder: 1 } } },
    ],
  },
})
