import { homedir } from 'node:os'
import path from 'node:path'

/** Kept apart from today's Kiln (`~/.kiln`, port 4100, `kiln/` branches),
 * so both can run on one machine. */
export const DEFAULT_PORT = 4200
export const BRANCH_PREFIX = 'kiln2/'

/** Where Kiln 2.0 keeps its data: `$KILN2_HOME`, or `~/.kiln2`. */
export function kilnHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.KILN2_HOME ? path.resolve(env.KILN2_HOME) : path.join(homedir(), '.kiln2')
}
