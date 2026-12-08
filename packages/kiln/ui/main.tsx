import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { AppShell } from "@/components/app-shell";
import { InboxPage } from "@/pages/inbox";
import { JobPage } from "@/pages/job";
import { PipelinePage } from "@/pages/pipeline";
import { SettingsPage } from "@/pages/settings";
import { StatsPage } from "@/pages/stats";
import { StepPage } from "@/pages/step";
import { TextPage } from "@/pages/text";
import { TodayPage } from "@/pages/today";
import { TriggersPage } from "@/pages/triggers";

const inbox = location.pathname === "/inbox";
const path = location.pathname;
const jobId = /^\/jobs\/([^/]+)$/.exec(path)?.[1];
const step = /^\/jobs\/([^/]+)\/steps\/([^/]+)$/.exec(path);
const text = /^\/jobs\/([^/]+)\/(spec|log|findings)$/.exec(path);
const settings = path === "/settings" || path.startsWith("/settings/");
const page = path === "/stats" ? (
  <StatsPage />
) : path === "/report" ? (
  <TodayPage />
) : path === "/triggers" ? (
  <TriggersPage />
) : settings ? (
  <SettingsPage />
) : jobId ? (
  <JobPage jobId={decodeURIComponent(jobId)} />
) : step?.[1] && step[2] ? (
  <StepPage jobId={decodeURIComponent(step[1])} stepId={decodeURIComponent(step[2])} />
) : text?.[1] && (text[2] === "spec" || text[2] === "log" || text[2] === "findings") ? (
  <TextPage jobId={decodeURIComponent(text[1])} kind={text[2]} />
) : inbox ? (
  <InboxPage />
) : (
  <PipelinePage />
);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppShell section={path === "/stats" ? "stats" : path === "/report" ? "report" : path === "/triggers" ? "triggers" : settings ? "settings" : inbox ? "inbox" : "pipeline"}>
      {page}
    </AppShell>
  </StrictMode>,
);
