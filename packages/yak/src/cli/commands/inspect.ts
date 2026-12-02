import { loadWorkflowYaml } from '../../ir/load.js'
import { normalizeWorkflow } from '../../ir/normalize.js'
import { KNOWN_AGENT_TOOLS } from '../../ir/validate.js'

/** Prints `{ workflow, knownTools }` as JSON: the normalized workflow (the
 * shape a run writes to `workflow.json`) and the agent tool names the
 * validator accepts. Like `graph`, it deliberately skips
 * `validateWorkflow`, so a workflow that fails validation still inspects.
 * Load or normalize errors go to stderr, returning 1. */
export async function inspectCommand(workflowPath: string): Promise<number> {
  try {
    const raw = await loadWorkflowYaml(workflowPath)
    const workflow = normalizeWorkflow(raw)
    console.log(JSON.stringify({ workflow, knownTools: [...KNOWN_AGENT_TOOLS] }, null, 2))
    return 0
  } catch (err) {
    console.error((err as Error).message)
    return 1
  }
}
