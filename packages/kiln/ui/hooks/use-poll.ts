import { useEffect, useState } from "react";

const POLL_MS = 3000; // same cadence as assets/serve.js

/** GET a JSON url on a timer. Keeps the last good value while a poll fails; `refresh` pulls now. */
export function usePoll<T>(url: string): { data: T | undefined; failed: boolean; refresh: () => void } {
  const [data, setData] = useState<T>();
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    const pull = async () => {
      try {
        const res = await fetch(url, { cache: "no-store", headers: { Accept: "application/json" } });
        if (!res.ok) throw new Error(String(res.status));
        const next = (await res.json()) as T;
        if (live) {
          setData(next);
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
  }, [url, tick]);
  return { data, failed, refresh: () => setTick((n) => n + 1) };
}
