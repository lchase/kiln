import { useEffect, useState } from "react";
import { clearNote, readNote, writeNote } from "@/lib/note-draft";

const CHANGED = "kiln-note-changed";

/**
 * The note you are keeping for the next round, saved in this browser per job. The rail card and the Revise box share it:
 * both read the same draft and an edit in one shows in the other.
 */
export function useNoteDraft(jobId: string) {
  const [note, setNote] = useState(() => readNote(localStorage, jobId));
  useEffect(() => {
    setNote(readNote(localStorage, jobId));
    const sync = (event: Event) => {
      if ((event as CustomEvent<string>).detail === jobId) setNote(readNote(localStorage, jobId));
    };
    window.addEventListener(CHANGED, sync);
    return () => window.removeEventListener(CHANGED, sync);
  }, [jobId]);
  const announce = () => window.dispatchEvent(new CustomEvent(CHANGED, { detail: jobId }));
  return {
    note,
    setNote: (text: string) => {
      setNote(text);
      writeNote(localStorage, jobId, text);
      announce();
    },
    clear: () => {
      setNote("");
      clearNote(localStorage, jobId);
      announce();
    },
  };
}

/** Rail card: write down what the next round should do while the job runs. */
export function NoteCard({ jobId }: { jobId: string }) {
  const { note, setNote } = useNoteDraft(jobId);
  return (
    <section aria-label="Note" className="flex flex-col gap-2 rounded-lg border bg-card p-4">
      <h2 className="text-sm font-semibold">Note for the next round</h2>
      <textarea
        value={note}
        onChange={(event) => setNote(event.target.value)}
        maxLength={8000}
        rows={4}
        aria-label="Note for the next round, saved in this browser"
        placeholder="What should the next round do differently?"
        className="min-h-20 w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <p className="text-xs text-muted-foreground">Goes to Build if you Revise. The running step is not interrupted.</p>
    </section>
  );
}
