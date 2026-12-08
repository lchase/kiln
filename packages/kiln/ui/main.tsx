import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { AppShell } from "@/components/app-shell";
import { InboxPage } from "@/pages/inbox";
import { JobPage } from "@/pages/job";
import { PipelinePage } from "@/pages/pipeline";

const inbox = location.pathname === "/inbox";
const jobId = /^\/jobs\/([^/]+)$/.exec(location.pathname)?.[1];
const page = jobId ? <JobPage jobId={decodeURIComponent(jobId)} /> : inbox ? <InboxPage /> : <PipelinePage />;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppShell section={inbox ? "inbox" : "pipeline"}>
      {page}
    </AppShell>
  </StrictMode>,
);
