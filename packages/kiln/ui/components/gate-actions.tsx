import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { useNoteDraft } from "@/components/note-card";
import { post } from "@/lib/api";

/** Which actions the server says apply to a job. Absent means not offered. */
export interface ActionFlags {
  approve?: boolean;
  reject?: boolean;
  revise?: boolean;
  retry?: boolean;
  release?: boolean;
  next?: boolean;
  hold?: boolean;
  stop?: boolean;
  remove?: boolean;
}

/** Posts one action for a job (`approve`, `revise`, ...) with the CSRF header, tracking busy and the server's refusal. */
export function useJobAction(jobId: string, done: (removed: boolean) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (action: string, body?: unknown): Promise<boolean> => {
    setBusy(true);
    setError("");
    try {
      await post(`/api/jobs/${encodeURIComponent(jobId)}/${action}`, body);
      done(action === "remove");
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

/**
 * The buttons that act on one job: Approve, Reject, Revise (with a required note), Retry, queue controls, and Stop and
 * Remove, which ask for a second click. Each is a JSON POST with the CSRF header; the server's refusal shows inline.
 */
export function GateActions({ jobId, flags, done }: { jobId: string; flags: ActionFlags; done: (removed: boolean) => void }) {
  const { note, setNote, clear } = useNoteDraft(jobId);
  const [armed, setArmed] = useState<"stop" | "remove" | "">("");
  const { busy, error, run: send } = useJobAction(jobId, done);
  const run = async (action: string, body?: unknown) => {
    if (await send(action, body)) {
      if (action === "revise" || action === "remove") clear();
      setArmed("");
    }
  };
  const revise = (event: FormEvent) => {
    event.preventDefault();
    if (note.trim()) void run("revise", { note: note.trim() });
  };
  const confirm = (kind: "stop" | "remove", label: string, sure: string, action: string) => (
    <Button
      variant={armed === kind ? "destructive" : "outline"}
      disabled={busy}
      aria-pressed={armed === kind}
      onClick={() => (armed === kind ? void run(action) : setArmed(kind))}
    >
      {armed === kind ? sure : label}
    </Button>
  );
  const buttons =
    flags.approve || flags.reject || flags.retry || flags.release || flags.next || flags.hold || flags.stop || flags.remove;
  if (!buttons && !flags.revise) return null;
  return (
    <div className="flex flex-col gap-2" data-testid="job-actions">
      {buttons && (
        <div className="flex flex-wrap items-center gap-2">
          {flags.approve && <Button disabled={busy} onClick={() => void run("approve")}>Approve</Button>}
          {flags.reject && <Button variant="outline" disabled={busy} onClick={() => void run("reject")}>Reject</Button>}
          {flags.retry && <Button disabled={busy} onClick={() => void run("retry")}>Retry</Button>}
          {flags.next && <Button variant="outline" disabled={busy} onClick={() => void run("next")}>Run next</Button>}
          {flags.hold && <Button variant="outline" disabled={busy} onClick={() => void run("hold")}>Hold</Button>}
          {flags.release && <Button variant="outline" disabled={busy} onClick={() => void run("release")}>Release</Button>}
          {flags.stop && confirm("stop", "Stop job", "Confirm stop", "cancel")}
          {flags.remove && confirm("remove", "Remove job", "Confirm remove", "remove")}
        </div>
      )}
      {flags.revise && (
        <form onSubmit={revise} className="flex gap-2">
          <textarea
            rows={2}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            maxLength={8000}
            required
            aria-label="Note for the next round"
            placeholder="Note for the next round"
            className="min-h-9 min-w-0 flex-1 resize-y rounded-md border border-input bg-transparent px-3 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <Button type="submit" variant="outline" disabled={busy}>Revise</Button>
        </form>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
