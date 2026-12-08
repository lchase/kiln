import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

interface Listing {
  path: string;
  parent?: string;
  kind?: "file";
  entries: { kind: "dir" | "file"; name: string; path: string }[];
}

/** Lists folders under the home directory (GET /api/fs). "Use this folder" hands the path back. */
export function FolderBrowser({ start, onUse }: { start: string; onUse: (path: string) => void }) {
  const [at, setAt] = useState(start);
  const [listing, setListing] = useState<Listing>();
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    const load = async (path: string, fallback: boolean): Promise<void> => {
      const res = await fetch(`/api/fs${path ? `?path=${encodeURIComponent(path)}` : ""}`, { cache: "no-store", headers: { Accept: "application/json" } });
      const data = (await res.json().catch(() => ({}))) as Partial<Listing> & { error?: string };
      if (!live) return;
      if (!res.ok) {
        if (fallback && path) return load("", false);
        setError(data.error ?? "Could not list that directory.");
        return;
      }
      if (data.kind === "file") return load((data.path ?? "").replace(/\/[^/]+$/, ""), false);
      setError("");
      setListing(data as Listing);
    };
    void load(at, true).catch(() => live && setError("Could not list that directory."));
    return () => {
      live = false;
    };
  }, [at]);
  const dirs = listing?.entries.filter((entry) => entry.kind === "dir") ?? [];
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3">
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {listing && (
        <>
          <p className="break-all font-mono text-xs text-muted-foreground">{listing.path}</p>
          <div className="flex max-h-48 flex-col overflow-y-auto">
            {listing.parent && (
              <button type="button" className="rounded px-2 py-1 text-left text-sm hover:bg-accent" onClick={() => setAt(listing.parent as string)}>
                Up
              </button>
            )}
            {dirs.map((entry) => (
              <button key={entry.path} type="button" className="rounded px-2 py-1 text-left text-sm hover:bg-accent" onClick={() => setAt(entry.path)}>
                {entry.name}
              </button>
            ))}
            {dirs.length === 0 && <p className="px-2 py-1 text-sm text-muted-foreground">No folders here.</p>}
          </div>
          <Button type="button" size="sm" className="self-start" onClick={() => onUse(listing.path)}>
            Use this folder
          </Button>
        </>
      )}
    </div>
  );
}
