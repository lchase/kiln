/** The parts of GET /api/board the shell reads. Cards read more of it (see src/board-view.ts). */
export interface BoardPayload {
  inboxCount: number;
  handCount: number;
  history: unknown[];
  repos: { repo: string; jobs: unknown[] }[];
  paused: boolean;
  spend: { usd: number; cap: number | null; blocked: boolean; day: string };
  spendText: string;
  version: string;
  configError: string | null;
}
