import type { Ticket } from '../../types';

/** One realtime event as a change to the list: a row in whole, or the id of one that went. */
export type TicketChange = { kind: 'UPSERT'; ticket: Ticket } | { kind: 'DELETE'; id: string } | null;

/**
 * The list after a burst of realtime events, applied in the order they came.
 *
 * A row that changed is replaced where it stands, a new one is added at the
 * end, and a deleted one goes - the same list a full read would give, without
 * reading 6,000 rows to learn that one route was filled in.
 */
export function applyTicketChanges(prev: Ticket[], changes: TicketChange[]): Ticket[] {
  if (!changes.length) return prev;
  const byId = new Map(prev.map(t => [t.id, t]));
  for (const c of changes) {
    if (!c) continue;
    if (c.kind === 'DELETE') byId.delete(c.id);
    else byId.set(c.ticket.id, c.ticket);
  }
  return [...byId.values()];
}

/** `now` with one refused edit taken back: the fields it changed return to
 *  what they were, unless something has written them again since. */
export function undoEdit(now: Ticket, was: Ticket, edited: Ticket): Ticket {
  const out = { ...now } as Record<string, unknown>;
  const n = now as unknown as Record<string, unknown>, w = was as unknown as Record<string, unknown>, e = edited as unknown as Record<string, unknown>;
  for (const k of new Set([...Object.keys(w), ...Object.keys(e)]))
    if (!Object.is(w[k], e[k]) && Object.is(n[k], e[k])) out[k] = w[k];
  return out as unknown as Ticket;
}
