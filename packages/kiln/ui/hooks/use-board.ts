import { useEffect, useState } from "react";
import type { BoardPayload } from "@/lib/types";

const POLL_MS = 3000; // same cadence as assets/serve.js

/** GET /api/board on a timer. Keeps the last good payload while a poll fails. */
export function useBoard(): { board: BoardPayload | undefined; failed: boolean; refresh: () => void } {
  const [board, setBoard] = useState<BoardPayload>();
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    const pull = async () => {
      try {
        const res = await fetch("/api/board", { cache: "no-store", headers: { Accept: "application/json" } });
        if (!res.ok) throw new Error(String(res.status));
        const next = (await res.json()) as BoardPayload;
        if (live) {
          setBoard(next);
          setFailed(false);
        }
      } catch {
        if (live) setFailed(true);
      }
    };
    void pull();
    const timer = setInterval(() => void pull(), POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [tick]);
  return { board, failed, refresh: () => setTick((n) => n + 1) };
}
