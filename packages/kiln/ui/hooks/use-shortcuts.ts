import { useEffect } from "react";

const GO: Record<string, string> = { p: "/", i: "/inbox", r: "/repos", h: "/history", t: "/triggers", s: "/settings" };

function typing(el: EventTarget | null): boolean {
  const node = el as HTMLElement | null;
  if (!node?.tagName) return false;
  return ["input", "textarea", "select"].includes(node.tagName.toLowerCase()) || node.isContentEditable;
}

/** The keys the Shortcuts panel lists: `g` then p/i/r/h/t/s to go somewhere, `[` for the sidebar, `?` for the panel. */
export function useShortcuts(toggleNav: () => void, toggleHelp: () => void): void {
  useEffect(() => {
    let chordUntil = 0;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return;
      if (event.key === "?") {
        event.preventDefault();
        toggleHelp();
        return;
      }
      if (event.key === "[") {
        event.preventDefault();
        toggleNav();
        return;
      }
      const now = Date.now();
      if (chordUntil > now) {
        chordUntil = 0;
        const to = GO[event.key];
        if (to) {
          event.preventDefault();
          location.href = to;
        }
        return;
      }
      if (event.key === "g") chordUntil = now + 1200;
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [toggleNav, toggleHelp]);
}
