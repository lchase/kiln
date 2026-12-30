import path from 'node:path'
import { defineConfig } from 'vitest/config'

// Runs many Kilns at once and needs the whole machine, so it waits until the other tests are done. Beside them, it
// slows them down past their time limit.
const HEAVY = 'test/run/survives.test.ts'

<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
// Many tests start several real processes, about a second each. On a busy machine that grows past four times as much,
// so the limits stay far from what the tests take on an idle one: under 30 seconds, and about 3 minutes for HEAVY.
const TIMEOUT_MS = 180_000
const HEAVY_TIMEOUT_MS = 900_000
=======
// Many tests start several real processes, about a second each, and on a slow or busy machine several times that. The
// usual 5 seconds are too close to that.
const TIMEOUT_MS = 60_000
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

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
