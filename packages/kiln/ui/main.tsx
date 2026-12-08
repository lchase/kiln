import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { AppShell } from "@/components/app-shell";
import { InboxPage } from "@/pages/inbox";
import { PipelinePage } from "@/pages/pipeline";

const inbox = location.pathname === "/inbox";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppShell section={inbox ? "inbox" : "pipeline"}>
      {inbox ? <InboxPage /> : <PipelinePage />}
    </AppShell>
  </StrictMode>,
);
