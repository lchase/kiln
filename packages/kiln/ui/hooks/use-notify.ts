import { useCallback, useEffect, useState } from "react";

const PREF_KEY = "kiln-notify";
const COUNT_KEY = "kiln-needs-you"; // shared with the old pages, so a count carries across a page change

export type NotifyMode = "unavailable" | "blocked" | "on" | "off" | "ask";

function readMode(): NotifyMode {
  if (typeof Notification === "undefined") return "unavailable";
  if (Notification.permission === "denied") return "blocked";
  if (Notification.permission === "granted") return localStorage.getItem(PREF_KEY) === "off" ? "off" : "on";
  return "ask";
}

/** The Notify me toggle, and a browser notification when the needs-you count goes up. */
export function useNotify(needsYou: number | undefined): { mode: NotifyMode; toggle: () => void } {
  const [mode, setMode] = useState<NotifyMode>(readMode);
  useEffect(() => {
    if (needsYou === undefined) return;
    const raw = localStorage.getItem(COUNT_KEY);
    localStorage.setItem(COUNT_KEY, String(needsYou));
    const added = raw === null ? 0 : needsYou - Number(raw);
    if (added > 0 && readMode() === "on") {
      try {
        new Notification("Kiln", { body: added === 1 ? "1 job needs you" : `${added} jobs need you` });
      } catch {
        // the browser refused the notification
      }
    }
  }, [needsYou]);
  const toggle = useCallback(() => {
    const now = readMode();
    if (now === "unavailable" || now === "blocked") return;
    if (now === "on" || now === "off") {
      localStorage.setItem(PREF_KEY, now === "on" ? "off" : "on");
      setMode(readMode());
      return;
    }
    void Notification.requestPermission().then(() => {
      if (Notification.permission === "granted") localStorage.setItem(PREF_KEY, "on");
      setMode(readMode());
    });
  }, []);
  return { mode, toggle };
}
