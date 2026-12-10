/** The part of `localStorage` the note draft uses, so tests can pass a plain object. */
export interface DraftStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** The storage key for one job's note draft. */
export const noteKey = (jobId: string): string => `kiln-note:${jobId}`;

export function readNote(store: DraftStore, jobId: string): string {
  try {
    return store.getItem(noteKey(jobId)) ?? "";
  } catch {
    return ""; // private mode
  }
}

/** Saves the draft; an empty or blank draft removes the key instead of keeping an empty string. */
export function writeNote(store: DraftStore, jobId: string, text: string): void {
  try {
    if (text.trim()) store.setItem(noteKey(jobId), text);
    else store.removeItem(noteKey(jobId));
  } catch {
    /* private mode */
  }
}

export const clearNote = (store: DraftStore, jobId: string): void => writeNote(store, jobId, "");
