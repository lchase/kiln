import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

interface Listing {
  path: string;
  parent?: string;
  kind?: "file";
  entries: { kind: "dir" | "file"; name: string; path: string }[];
}

/**
 * Lists folders under the home directory (GET /api/fs). With `onUse`, "Use this folder" hands the path back. With
 * `onFile`, markdown files are listed too and picking one hands back its path and a preview.
 */
export function FolderBrowser({
  start,
  onUse,
  onFile,
  picked,
}: {
  start: string;
  onUse?: (path: string) => void;
  onFile?: (path: string, preview: string) => void;
  picked?: string;
}) {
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
  const pickFile = async (path: string) => {
    const res = await fetch(`/api/fs?path=${encodeURIComponent(path)}`, { cache: "no-store", headers: { Accept: "application/json" } });
    const data = (await res.json().catch(() => ({}))) as { path?: string; preview?: string; error?: string };
    if (!res.ok) setError(data.error ?? "Could not read that file.");
    else {
      setError("");
      onFile?.(data.path ?? path, data.preview ?? "");
    }
  };
  const shown = listing?.entries.filter((entry) => entry.kind === "dir" || onFile) ?? [];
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
            {shown.map((entry) => (
              <button
                key={entry.path}
                type="button"
                aria-pressed={entry.kind === "file" ? entry.path === picked : undefined}
                className={`rounded px-2 py-1 text-left text-sm hover:bg-accent ${entry.path === picked ? "bg-accent font-medium" : ""}`}
                onClick={() => (entry.kind === "dir" ? setAt(entry.path) : void pickFile(entry.path))}
              >
                {entry.name}
                {entry.kind === "dir" ? "/" : ""}
              </button>
            ))}
            {shown.length === 0 && <p className="px-2 py-1 text-sm text-muted-foreground">{onFile ? "Nothing here." : "No folders here."}</p>}
          </div>
          {onUse && (
            <Button type="button" size="sm" className="self-start" onClick={() => onUse(listing.path)}>
              Use this folder
            </Button>
          )}
        </>
      )}
    </div>
  );
}
