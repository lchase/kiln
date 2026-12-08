import { buildBoard, statsFor } from "../src/board-view.js";
import type { KilnEvent } from "../src/events.js";
import type { PipelineColumn } from "../src/job-view.js";
import { buildPipelineView, type CardView } from "../src/pipeline-view.js";
import type { StatusJobView } from "../src/report.js";
import { allJobs } from "../src/serve-page.js";

/** The cards the React Pipeline draws for these jobs, in the order `/api/pipeline` sends them. */
export function cardsOf(jobs: StatusJobView[], events: KilnEvent[] = [], now?: number): CardView[] {
  const board = buildBoard(jobs, events);
  return buildPipelineView(allJobs(board), { stallTimeoutMs: 15 * 60 * 1000, ...(now !== undefined ? { now } : {}) }, statsFor(events, { window: "today" })).cards;
}

/** Job ids in one column. */
export function columnIds(jobs: StatusJobView[], column: PipelineColumn, events: KilnEvent[] = []): string[] {
  return cardsOf(jobs, events)
    .filter((card) => card.column === column)
    .map((card) => card.jobId);
}
