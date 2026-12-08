import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { AppShell } from "@/components/app-shell";
import { PipelinePage } from "@/pages/pipeline";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppShell section="pipeline">
      <PipelinePage />
    </AppShell>
  </StrictMode>,
);
