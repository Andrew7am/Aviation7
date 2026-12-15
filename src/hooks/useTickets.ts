import { useState, useEffect, useRef } from 'react';
import { Ticket } from '../types';
import { TicketService } from '../services/TicketService';
import { inDirhams } from '../core/helpers/toDirhams';
import { rateToDirhams } from '../services/fxRates';
import { applyTicketChanges, type TicketChange } from '../core/helpers/applyTicketChanges';
import { detectDuplicates, mergeImported } from '../core/ImportEngine';

export function useTickets(userId: string) {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const svc = new TicketService(userId);

  // Coalesce the postgres_changes bursts a bulk update kicks off — otherwise
  // updating 100 tickets fires 100 realtime events, each triggering a full
  // 4,937-row refetch. This debounce collapses them into one.
  const refetchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /* The changes the events carry, applied where they land. The Airtable sync
     fills a route or a request every two minutes, and each of those used to
     re-download all 6,000 tickets - the screen stalling while it did. A burst
     too big to be worth applying one by one (a large import), or an event
     that does not carry its row, still reads the table again. */
  const pending = useRef<{ changes: TicketChange[]; whole: boolean }>({ changes: [], whole: false });

  useEffect(() => {
    const unsub = svc.subscribe(data => {
      setTickets(detectDuplicates(data));
      setLoading(false);
    }, undefined, {
      onEvent: (fetchAll, change) => {
        const p = pending.current;
        if (change && p.changes.length < 300) p.changes.push(change); else p.whole = true;
        if (refetchTimer.current) clearTimeout(refetchTimer.current);
        refetchTimer.current = setTimeout(() => {
          const { changes, whole } = pending.current;
          pending.current = { changes: [], whole: false };
          if (whole) { fetchAll(); return; }
          setTickets(prev => detectDuplicates(applyTicketChanges(prev, changes)));
        }, 400);
      },
    });
    return () => {
      if (refetchTimer.current) clearTimeout(refetchTimer.current);
      unsub();
    };
  }, [userId]);

  /** Optimistic patch — mutate local state immediately so the UI reflects
   *  the change without waiting on Supabase realtime + full refetch. If the
   *  DB write fails, the eventual refetch (or next successful mutation)
   *  restores truth. */
  const patchLocal = (mutator: (t: Ticket) => Ticket | null, matchIds?: Set<string>) => {
    setTickets(prev => prev.map(t => (matchIds && !matchIds.has(t.id)) ? t : (mutator(t) ?? t)));
  };

  const deleteTicket = async (id: string) => {
    setTickets(prev => prev.filter(t => t.id !== id));
    await svc.delete(id);
  };

  /** Any foreign currency goes in as dirhams, its own figure kept (toDirhams.ts). */
  const addManualTicket = async (entered: Ticket) => {
    const ticket = await inDirhams(entered, rateToDirhams);
    setTickets(prev => detectDuplicates([...prev, ticket]));
    await svc.addManual(ticket);
    return ticket;
  };

  /**
   * Show an import the moment it is saved.
   *
   * Every other mutation here patches local state first; import was the one
   * that did not, so a finished upload sat invisible while realtime fired an
   * event per row, waited out the 400ms debounce, and then re-downloaded the
   * whole table just to surface rows the client already had in hand.
   *
   * Each group is applied EXACTLY as saveImport() writes it, so local state
   * says what the database says: fresh rows are added whole, `updates` touch
   * only the req number and serial, and settlements carry the invoice's money
   * onto the row already there. Anything wrong here is corrected by the
   * refetch that follows anyway — it just no longer has to be waited for.
   */
  const applyImport = (
    fresh:       Ticket[],
    updates:     Ticket[] = [],
    settlements: Ticket[] = [],
  ) => {
    setTickets(prev => detectDuplicates(mergeImported(prev, fresh, updates, settlements)));
  };

  const updateReqNum = async (id: string, req: string) => {
    patchLocal(t => ({ ...t, reqNum: req }), new Set([id]));
    await svc.updateReqNum(id, req);
  };

  const updateTicket = async (id: string, patch: Partial<Ticket>) => {
    patchLocal(t => ({ ...t, ...patch }), new Set([id]));
    await svc.updateFields(id, patch);
  };

  const bulkUpdateReqNum = async (ids: string[], req: string) => {
    const idSet = new Set(ids);
    patchLocal(t => ({ ...t, reqNum: req }), idSet);
    await svc.bulkUpdateReqNum(ids, req);
  };

  const updateClosed = async (id: string, closed: boolean) => {
    patchLocal(t => ({ ...t, closed }), new Set([id]));
    await svc.updateClosed(id, closed);
  };

  const bulkUpdateClosed = async (ids: string[], closed: boolean) => {
    const idSet = new Set(ids);
    patchLocal(t => ({ ...t, closed }), idSet);
    await svc.bulkUpdateClosed(ids, closed);
  };

  /** Close or reopen for an account allowed to for its own offices only. If
   *  the database refuses, the screen is put back the way it was. */
  const setClosedByOffice = async (ids: string[], closed: boolean) => {
    const idSet = new Set(ids);
    const was = new Map(tickets.filter(t => idSet.has(t.id)).map(t => [t.id, t.closed]));
    patchLocal(t => ({ ...t, closed }), idSet);
    try {
      return await svc.setClosedByOffice(ids, closed);
    } catch (e) {
      patchLocal(t => ({ ...t, closed: was.get(t.id) ?? t.closed }), idSet);
      throw e;
    }
  };

  /** Take a close (or reopen) back off the tickets it actually moved.
   *  Local state is patched under the same guard the server applies, so the
   *  screen never briefly shows a ticket the undo deliberately left alone. */
  const revertClosed = async (ids: string[], from: boolean, to: boolean) => {
    const idSet = new Set(ids);
    patchLocal(t => (t.closed === from ? { ...t, closed: to } : t), idSet);
    return svc.revertClosed(ids, from, to);
  };

  const missingReq = tickets.filter(t => !t.reqNum && t.status !== 'FUND');
  const topUps     = tickets.filter(t => t.status === 'FUND');

  return { tickets, loading, missingReq, topUps, deleteTicket, updateReqNum, updateTicket, bulkUpdateReqNum, updateClosed, bulkUpdateClosed, setClosedByOffice, revertClosed, addManualTicket, applyImport };
}
