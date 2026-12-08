import { JobList } from "@/components/job-list";
import type { CardView } from "@/lib/types";

const finished = (cards: CardView[]) => cards.filter((c) => c.column === "done");

/** Every finished job, newest first. */
export function HistoryPage() {
  return <JobList heading="History" empty="No finished jobs." pick={finished} groupByRepo={false} lanes={["done"]} />;
}
