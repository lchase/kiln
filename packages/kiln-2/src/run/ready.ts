import { type GitHubApi, RefusedError } from '../github.js'

const READY = 'mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }'

/** Turns a draft into a pull request that people are asked to review. Throws when it has other commits than the one you looked at. */
export async function markReady(github: GitHubApi, repo: string, pull: number, commit: string): Promise<void> {
  const { signal } = new AbortController()
  const found = await github.ask<{ node_id: string; draft: boolean; state: string; head: { sha: string } }>(`/repos/${repo}/pulls/${pull}`, signal)
  if (found.state !== 'open') throw new Error('The pull request is closed.')
  if (found.head.sha !== commit) throw new Error('The pull request has a new commit since. Kiln asks again once its checks have passed.')
  if (!found.draft) return
  try {
    await github.askGraph(READY, { id: found.node_id }, signal)
  } catch (err) {
    if (!(err instanceof RefusedError)) throw err
    throw new Error(`${err.message.replace(/\.$/, '')}. Your GitHub token needs write access to pull requests. You can also mark it as ready on GitHub.`)
  }
}
