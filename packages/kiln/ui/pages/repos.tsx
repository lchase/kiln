import { useMemo } from "react";
import { JobList } from "@/components/job-list";
import type { CardView } from "@/lib/types";

/** Jobs by repo, or one repo's jobs at `/repos/<name>`, each repo split by state. */
export function ReposPage({ repo }: { repo?: string }) {
  const pick = useMemo(() => (cards: CardView[]) => (repo ? cards.filter((c) => c.repo === repo) : cards), [repo]);
  return (
    <JobList
      heading={repo ?? "Jobs by repo"}
      empty="No jobs."
      pick={pick}
      groupByRepo={!repo}
      lanes={["needs-you", "needs-hand", "running", "queued", "done"]}
    />
  );
}
