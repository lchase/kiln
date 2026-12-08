import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AppShell } from "@/components/app-shell";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const THEMES = [
  { id: "dark", label: "Dark" },
  { id: "light", label: "Light" },
  { id: "gruvbox", label: "Gruvbox" },
] as const;

/** Stub for the first ported route. Ticket 02 replaces it with the Pipeline board. */
function Preview() {
  const [theme, setTheme] = useState(document.documentElement.dataset.theme ?? "dark");
  const pick = (id: string) => {
    document.documentElement.dataset.theme = id; // preview only: Settings saves the theme through /api/settings
    setTheme(id);
  };
  return (
    <div className="mx-auto max-w-xl">
      <Card>
        <CardHeader>
          <CardTitle>Kiln UI preview</CardTitle>
          <CardDescription>shadcn components under the three Kiln themes.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-2">
          {THEMES.map((t) => (
            <Button key={t.id} variant={t.id === theme ? "default" : "outline"} onClick={() => pick(t.id)}>
              {t.label}
            </Button>
          ))}
          <Badge variant="secondary">needs you</Badge>
        </CardContent>
      </Card>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppShell section="pipeline">
      <Preview />
    </AppShell>
  </StrictMode>,
);
