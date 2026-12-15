import { performAction, type ActionReply, type WorkerRequest } from "./actions.js";
import { cachedGitHub, defaultHost, type PullRequestViewCache } from "./host.js";

/**
 * One button action for `kiln serve`, in its own process (see `actions.ts`). The server sends the config,
 * the request and its pull request states, and gets back the result or the error.
 */
process.once("message", (message: WorkerRequest) => {
  const host = defaultHost();
  const cache: PullRequestViewCache = new Map(message.views);
  const reply: ActionReply = performAction(message.config, message.request, {
    ...host,
    github: cachedGitHub(host.github, { cache, mode: "read", stale: message.stale }),
  });
  process.send?.(reply, () => process.disconnect());
});
