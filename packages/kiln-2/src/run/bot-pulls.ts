import { BOT, type GitHubApi } from '../github.js'
import { BRANCH_PREFIX } from '../settings.js'
import type { Pull } from '../sources/pulls.js'
import type { BotPull } from '../vulnerability.js'

/** An agent reads all of them, so not too many and only their start. */
const MOST = 50
const TEXT_LENGTH = 1500

/** The open pull requests of bots in this repository, newest first. Never throws: without them the work can still be done. */
export async function findBotPulls(github: GitHubApi, repo: string, signal: AbortSignal): Promise<{ pulls: BotPull[]; problem?: string }> {
  try {
    const open = await github.askAll<Pull>(`/repos/${repo}/pulls?state=open`, signal)
    const byBots = open.filter(({ user, head }) => user && (user.type === 'Bot' || user.login.endsWith(BOT)) && !head.ref.startsWith(BRANCH_PREFIX))
    return { pulls: byBots.slice(0, MOST).map(({ number, title, user, html_url: url, body }) => ({ number, title, by: user!.login, url, text: (body ?? '').slice(0, TEXT_LENGTH) })) }
  } catch (err) {
    return { pulls: [], problem: err instanceof Error ? err.message : String(err) }
  }
}
