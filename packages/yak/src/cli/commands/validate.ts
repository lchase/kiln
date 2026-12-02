import { loadWorkflowYaml } from '../../ir/load.js'
import { normalizeWorkflow } from '../../ir/normalize.js'
import type { RunIsolation } from '../../ir/types.js'
import { validateWorkflow } from '../../ir/validate.js'

/** Runs the same load -> normalize -> validate checks `yak run` runs, and
 * nothing else: no run dir, journal, worktree or adapter. Valid: prints
 * nothing, returns 0. Invalid: yak's own error message, unchanged, on
 * stderr, returns 1. */
export async function validateCommand(
  workflowPath: string,
  opts: { isolation?: RunIsolation } = {},
): Promise<number> {
  try {
    const raw = await loadWorkflowYaml(workflowPath)
    const workflow = normalizeWorkflow(raw)
    await validateWorkflow(workflow, process.cwd(), opts.isolation ?? 'none')
    return 0
  } catch (err) {
    console.error((err as Error).message)
    return 1
  }
}
