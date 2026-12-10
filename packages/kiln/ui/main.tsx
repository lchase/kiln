import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { AppShell } from "@/components/app-shell";
import { HistoryPage } from "@/pages/history";
import { InboxPage } from "@/pages/inbox";
import { JobPage } from "@/pages/job";
import { PipelinePage } from "@/pages/pipeline";
import { ReposPage } from "@/pages/repos";
import { SettingsPage } from "@/pages/settings";
import { StatsPage } from "@/pages/stats";
import { StepPage } from "@/pages/step";
import { TextPage } from "@/pages/text";
import { TodayPage } from "@/pages/today";
import { TriggersPage } from "@/pages/triggers";
import { WorkflowPage } from "@/pages/workflow";
import { WorkflowEditPage } from "@/pages/workflow-edit";

const inbox = location.pathname === "/inbox";
const path = location.pathname;
const jobId = /^\/jobs\/([^/]+)$/.exec(path)?.[1];
const step = /^\/jobs\/([^/]+)\/steps\/([^/]+)$/.exec(path);
const text = /^\/jobs\/([^/]+)\/(spec|log|findings)$/.exec(path);
const settings = path === "/settings" || path.startsWith("/settings/");
const repoName = /^\/repos\/([^/]+)$/.exec(path)?.[1];
const workflowName = /^\/workflows\/([^/]+)$/.exec(path)?.[1];
const workflowEdit = /^\/workflows\/([^/]+)\/edit$/.exec(path)?.[1];
const section =
  path === "/stats" ? "stats"
  : path === "/report" ? "report"
  : path === "/triggers" ? "triggers"
  : path === "/history" ? "history"
  : path === "/repos" || repoName ? "repos"
  : settings || workflowName || workflowEdit ? "settings"
  : inbox ? "inbox"
  : "pipeline";
const page = path === "/history" ? (
  <HistoryPage />
) : path === "/repos" ? (
  <ReposPage />
) : repoName ? (
  <ReposPage repo={decodeURIComponent(repoName)} />
) : path === "/stats" ? (
  <StatsPage />
) : path === "/report" ? (
  <TodayPage />
) : path === "/triggers" ? (
  <TriggersPage />
) : workflowEdit ? (
  <WorkflowEditPage name={decodeURIComponent(workflowEdit)} />
) : workflowName ? (
  <WorkflowPage name={decodeURIComponent(workflowName)} />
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
    <AppShell section={section}>
      {page}
    </AppShell>
  </StrictMode>,
);
