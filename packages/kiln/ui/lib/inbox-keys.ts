/** What the open Inbox item offers. `primary` is Approve for a decision, Retry for a failed job. */
export type Offers = { primary?: "approve" | "retry"; revise: boolean; reject: boolean };
export type Armed = "approve" | "retry" | "reject" | undefined;
export type KeyResult = { armed: Armed; run?: "approve" | "retry" | "reject"; focusNote?: true; open?: true };

/**
 * The Inbox keys for the open item. `a` and `r` arm their button, the same key or Enter confirms, Esc cancels,
 * `v` goes to the note box, `o` opens the job. Returns undefined when the key means nothing here, so the page
 * leaves it alone.
 */
export function inboxKey(key: string, offers: Offers, armed: Armed): KeyResult | undefined {
  const arm = (target: NonNullable<Armed>): KeyResult => (armed === target ? { armed: undefined, run: target } : { armed: target });
  switch (key) {
    case "a":
      return offers.primary ? arm(offers.primary) : undefined;
    case "r":
      return offers.reject ? arm("reject") : undefined;
    case "Enter":
      return armed ? { armed: undefined, run: armed } : undefined;
    case "Escape":
      return armed ? { armed: undefined } : undefined;
    case "v":
      return offers.revise ? { armed: undefined, focusNote: true } : undefined;
    case "o":
      return { armed: undefined, open: true };
    default:
      return undefined;
  }
}
