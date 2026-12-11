import { useCallback, useState, type ReactNode } from "react";
import {
  Bell,
  BellOff,
  BarChart3,
  CalendarDays,
  GitBranch,
  History,
  Inbox,
  Keyboard,
  LayoutGrid,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  Plus,
  Settings,
  Zap,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useBoard } from "@/hooks/use-board";
import { useNotify } from "@/hooks/use-notify";
import { useShortcuts } from "@/hooks/use-shortcuts";
import { AddJob } from "@/components/add-job";
import { post } from "@/lib/api";
import { cn } from "@/lib/utils";
import { sandboxLine } from "@/lib/sandbox-line";
import { spendMeter } from "@/lib/spend-meter";

function SpendMeterView({ spend, sandbox }: { spend: { usd: number; cap: number | null; blocked: boolean }; sandbox: string | undefined }) {
  const meter = spendMeter(spend);
  const tone = { pass: "bg-pass", changes: "bg-changes", human: "bg-human" }[meter.tone];
  return (
    <div className="flex flex-col gap-1.5 px-1 text-xs text-muted-foreground">
      <p>
        Spend today <strong className="font-semibold text-foreground tabular-nums">{meter.spent}</strong>
        {meter.cap ? <> of {meter.cap}</> : null}
        {spend.blocked ? <span className="ml-2 text-human">cap hit</span> : null}
      </p>
      {meter.percent !== undefined && (
        <div
          role="progressbar"
          aria-label="Spend today"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(meter.percent)}
          className="h-1 overflow-hidden rounded-full bg-muted"
        >
          <div className={cn("h-full rounded-full", tone)} style={{ width: `${meter.percent}%` }} />
        </div>
      )}
      {sandbox && <p>{sandbox}</p>}
    </div>
  );
}

export type NavSection = "pipeline" | "inbox" | "repos" | "history" | "stats" | "report" | "triggers" | "settings";

const SHORTCUTS: [string, string][] = [
  ["g p", "Go to Pipeline"],
  ["g i", "Go to Inbox"],
  ["g r", "Go to By repo"],
  ["g h", "Go to History"],
  ["g t", "Go to Triggers"],
  ["g s", "Go to Settings"],
  ["j / k", "Inbox: next or previous item"],
  ["a / r", "Inbox: approve or reject, press again to confirm"],
  ["v / o", "Inbox: write a revise note, open the job"],
  ["[", "Collapse or expand the sidebar"],
  ["?", "Show or hide this list"],
];

const NAV_KEY = "kiln-nav"; // same key as the old pages

/** The sidebar and top-level layout every ported page sits in. Links to pages not yet ported load the old page. */
export function AppShell({ section, children }: { section: NavSection; children: ReactNode }) {
  const { board, failed, refresh } = useBoard();
  const notify = useNotify(board?.inboxCount);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(NAV_KEY) === "collapsed");
  const [help, setHelp] = useState(false);
  // `/?add=1` (an old link) opens the drawer too.
  const [adding, setAdding] = useState(() => /[?&]add=1(&|$)/.test(location.search));
  const toggleNav = useCallback(
    () =>
      setCollapsed((was) => {
        localStorage.setItem(NAV_KEY, was ? "open" : "collapsed");
        return !was;
      }),
    [],
  );
  const toggleHelp = useCallback(() => setHelp((was) => !was), []);
  useShortcuts(toggleNav, toggleHelp);

  const paused = board?.paused === true;
  const togglePause = () => void post(paused ? "/api/resume" : "/api/pause").then(refresh, refresh);

  const link = (href: string, id: NavSection, label: string, Icon: typeof Inbox, count?: number) => (
    <a
      key={id}
      href={href}
      title={label}
      aria-current={section === id ? "page" : undefined}
      className={cn(
        "flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground",
        section === id && "bg-accent text-accent-foreground",
      )}
    >
      <span className="flex items-center gap-2">
        <Icon className="size-4 shrink-0" aria-hidden="true" />
        {!collapsed && label}
      </span>
      {!collapsed && count ? <Badge variant="secondary">{count}</Badge> : null}
    </a>
  );

  return (
    <div className="flex h-screen">
      <aside aria-label="Kiln" className={cn("flex shrink-0 flex-col border-r bg-card", collapsed ? "w-14" : "w-60")}>
        <div className="flex items-center justify-between gap-2 p-3">
          <div className="flex items-center gap-2">
            <span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
              <svg viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 12V6l5-3 5 3v6l-5 3-5-3z" />
                <path d="M3 6l5 3 5-3M8 9v6" />
              </svg>
            </span>
            {!collapsed && (
              <div className="flex items-baseline gap-2">
                <h1 className="text-lg font-semibold">Kiln</h1>
                {board?.version && board.version !== "unknown" ? (
                  <span className="text-xs text-muted-foreground">v{board.version}</span>
                ) : null}
              </div>
            )}
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={toggleNav}
            aria-expanded={!collapsed}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            title={`${collapsed ? "Expand" : "Collapse"} sidebar ([)`}
          >
            {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
          </Button>
        </div>
        <ScrollArea className="min-h-0 flex-1 px-2">
          <nav aria-label="Sections" className="flex flex-col gap-0.5">
            {link("/", "pipeline", "Pipeline", LayoutGrid)}
            {link("/inbox", "inbox", "Inbox", Inbox, board ? board.inboxCount + board.handCount : undefined)}
            {link("/repos", "repos", "By repo", GitBranch)}
            {!collapsed &&
              location.pathname.startsWith("/repos") &&
              board?.repos.map((group) => (
                <a
                  key={group.repo}
                  href={`/repos/${encodeURIComponent(group.repo)}`}
                  title={group.repo}
                  className="flex items-center justify-between rounded-md py-1 pr-2 pl-8 text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                >
                  {group.repo}
                  <Badge variant="secondary">{group.jobs.length}</Badge>
                </a>
              ))}
            {link("/history", "history", "History", History, board?.history.length)}
            {link("/stats", "stats", "Stats", BarChart3)}
            {link("/report", "report", "Today", CalendarDays)}
            {link("/triggers", "triggers", "Triggers", Zap)}
            {link("/settings", "settings", "Settings", Settings)}
          </nav>
          <Button variant="outline" className="mt-3 w-full" title="Add job" onClick={() => setAdding(true)}>
            <Plus aria-hidden="true" />
            {!collapsed && "Add job"}
          </Button>
        </ScrollArea>
        <footer className="flex flex-col gap-1 border-t p-2 text-sm">
          <div className="flex items-center gap-2 px-1">
            <span
              aria-hidden="true"
              className={cn("size-2 rounded-full", paused ? "bg-changes" : "bg-live")}
            />
            {!collapsed && <span>{paused ? "Paused" : "Running"}</span>}
            <Button
              variant="ghost"
              size="icon"
              className="ml-auto"
              onClick={togglePause}
              aria-pressed={paused}
              aria-label={paused ? "Resume" : "Pause"}
              title={paused ? "Resume" : "Pause"}
              disabled={!board}
            >
              {paused ? <Play /> : <Pause />}
            </Button>
          </div>
          {!collapsed && board && (
            <SpendMeterView spend={board.spend} sandbox={sandboxLine(board)} />
          )}
          <Button
            variant="ghost"
            className="justify-start"
            onClick={notify.toggle}
            disabled={notify.mode === "unavailable" || notify.mode === "blocked"}
            aria-pressed={notify.mode === "on"}
          >
            {notify.mode === "on" ? <Bell /> : <BellOff />}
            {!collapsed &&
              (notify.mode === "unavailable"
                ? "Notifications unavailable"
                : notify.mode === "blocked"
                  ? "Notifications blocked"
                  : notify.mode === "on"
                    ? "Notifications on"
                    : "Notify me")}
          </Button>
          {!collapsed && notify.mode === "blocked" && (
            <p className="px-1 text-xs text-muted-foreground">Allow notifications for this site in the browser.</p>
          )}
          <Button variant="ghost" className="justify-start" onClick={toggleHelp}>
            <Keyboard />
            {!collapsed && "Shortcuts"}
          </Button>
        </footer>
      </aside>
      <main className="min-w-0 flex-1 overflow-auto p-6">
        {board?.configError ? (
          <p role="status" className="mb-4 rounded-md border border-destructive p-3 text-sm text-destructive">
            {board.configError}
          </p>
        ) : null}
        {failed && !board ? <p role="status" className="text-sm text-muted-foreground">Could not reach Kiln.</p> : null}
        {children}
      </main>
      <Dialog open={help} onOpenChange={setHelp}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Keyboard shortcuts</DialogTitle>
            <DialogDescription>Keys work anywhere you are not typing in a field.</DialogDescription>
          </DialogHeader>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            {SHORTCUTS.map(([keys, what]) => (
              <div key={keys} className="contents">
                <dt className="font-mono text-muted-foreground">{keys}</dt>
                <dd>{what}</dd>
              </div>
            ))}
          </dl>
        </DialogContent>
      </Dialog>
      <AddJob
        open={adding}
        onClose={() => {
          setAdding(false);
          // Drop the old link's flag so a reload does not reopen the drawer.
          if (/[?&]add=1(&|$)/.test(location.search)) history.replaceState(null, "", location.pathname);
        }}
      />
    </div>
  );
}
