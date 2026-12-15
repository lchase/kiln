import type { LoadedKilnConfig } from "./config.js";
import { runTick } from "./driver.js";
import { cachedGitHub, productionHost, type PullRequestViewCache, type PullRequestViewEntry } from "./host.js";
import { recordingFeedback, type PullRequestSnapshotCache, type PullRequestSnapshotEntry } from "./pr-panel.js";

/**
 * One tick for `kiln serve`, in its own process. A tick runs `gh` and `git`
 * synchronously for seconds at a time, and inside the server that held every
 * page request until it finished. The server sends the config it is using
 * and gets back the tick report and the pull request states the tick read.
 */
/**
 * One tick observes the jobs about five times, and each pass asked gh about every open pull request
 * (~0.6s each): a tick took over a minute. An answer read this tick is reused for this long.
 */
const TICK_REUSE_MS = 30_000;

export interface TickRequest {
  config: LoadedKilnConfig;
  triggerStartup: boolean;
}

export interface TickReply {
  report?: string;
  error?: string;
  views: [string, PullRequestViewEntry][];
  /** What the tick read of each open pull request, for the job page. */
  snapshots: [string, PullRequestSnapshotEntry][];
}

process.once("message", (request: TickRequest) => {
  const cache: PullRequestViewCache = new Map();
  const snapshots: PullRequestSnapshotCache = new Map();
  const reply: TickReply = { views: [], snapshots: [] };
  try {
    const host = productionHost();
    reply.report = runTick(
      request.config,
      {
        ...host,
        github: cachedGitHub(host.github, { cache, mode: "refresh", reuseMs: TICK_REUSE_MS }),
        ...(host.feedback ? { feedback: recordingFeedback(host.feedback, snapshots) } : {}),
      },
      { startup: request.triggerStartup, triggerStartup: request.triggerStartup },
    );
  } catch (error) {
    reply.error = error instanceof Error ? error.message : String(error);
  }
  reply.views = [...cache];
  reply.snapshots = [...snapshots];
  process.send?.(reply, () => process.disconnect());
});
