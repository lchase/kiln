import path from 'node:path'
import { defineConfig } from 'vitest/config'

// Runs many Kilns at once and needs the whole machine, so it waits until the other tests are done. Beside them, it
// slows them down past their time limit.
const HEAVY = 'test/run/survives.test.ts'

// Many tests start several real processes, about a second each. On a busy machine that grows past four times as much,
// so the limits stay far from what the tests take on an idle one: under 30 seconds, and about 3 minutes for HEAVY.
const TIMEOUT_MS = 180_000
const HEAVY_TIMEOUT_MS = 900_000

// Separate from vite.config.ts, whose root is the UI.
const ui = { '@': path.resolve(import.meta.dirname, 'ui') }

export default defineConfig({
  test: {
    projects: [
      { resolve: { alias: ui }, test: { name: 'tests', include: ['test/**/*.test.{ts,tsx}'], exclude: [HEAVY], testTimeout: TIMEOUT_MS, sequence: { groupOrder: 0 } } },
      { test: { name: 'survives', include: [HEAVY], testTimeout: HEAVY_TIMEOUT_MS, sequence: { groupOrder: 1 } } },
    ],
  },
})
