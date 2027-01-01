import type { EventStore } from "../events/store";

/**
 * True when a tab has seen an event that is not in the log. Nothing deletes events, so the database
 * went back to a copy (#5), and the tab shows what the copy doesn't have.
 */
export function isLostCursor(store: EventStore, seq: number): boolean {
  return seq > 0 && store.listAfter(seq - 1, 1)[0]?.seq !== seq;
}
