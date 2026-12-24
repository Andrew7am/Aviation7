import { HOME_CURRENCIES } from '../core/helpers/toDirhams';
import { rateToDirhams } from './fxRates';
import { supabase, fetchAllRows } from '../utils/supabase';
import { cacheGet, cachePut } from '../utils/ledgerCache';
import { vendorCurrency } from '../core/helpers/sourceCurrency';
import { applyDelta, changedSince, cursorOf, type HeldLedger } from '../core/helpers/ledgerDelta';
import type { TicketChange } from '../core/helpers/applyTicketChanges';
import type { InvoiceConfirmed } from '../core/ImportEngine';
import { walletOf } from '../core/helpers/topUpsHeld';
import { localToday } from '../core/helpers/walletOrder';
import { Ticket } from '../types';

type TicketRow = {
  id: string;
  user_id: string;
  ticket_no: string;
  source: string;
  date: string;
  amount: number;
  commission: number;
  total_doc: number;
  req_num: string;
  pnr: string | null;
  passenger_name: string | null;
  airline_code: string | null;
  route: string | null;
  status: string | null;
  is_duplicate: boolean;
  import_batch_id: string | null;
  currency: string | null;
  transaction_type: string | null;
  report_name: string | null;
  vendor_reference: string | null;
  balance_after: number | null;
  import_time: string | null;
  updated_at?: string | null;
  created_at: string;
  serial: number | null;
  closed: boolean | null;
  channel: string | null;
  cabin_class: string | null;
  cabin_raw: string | null;
  adjustment: number | string | null;
  adjustment_note: string | null;
  original_currency?: string | null;
  confirmed_by?: string | null;
  confirmed_at?: string | null;
  original_amount?: number | string | null;
  fx_rate?: number | string | null;
  related_ticket: string | null;
  fop?: string | null;
};

/**
 * One realtime event as a change to the list: a row in whole, or the id of
 * one that went. Null when the event does not carry what is needed - the
 * caller then reads the table again, as it always used to.
 */
function toChange(payload: any): TicketChange {
  const type = payload?.eventType;
  if ((type === 'INSERT' || type === 'UPDATE') && payload.new?.id && payload.new?.ticket_no !== undefined)
    return { kind: 'UPSERT', ticket: rowToTicket(payload.new as TicketRow) };
  if (type === 'DELETE' && payload.old?.id) return { kind: 'DELETE', id: payload.old.id };
  return null;
}

function rowToTicket(r: TicketRow): Ticket {
  return {
    id: r.id,
    ticketNo: r.ticket_no,
    source: r.source,
    date: r.date,
    // Numbers whichever way the row came: a full read returns numeric
    // columns as numbers, and a realtime event must not slip one in as text,
    // where adding it to a total would join the digits instead.
    amount: Number(r.amount ?? 0),
    commission: Number(r.commission ?? 0),
    totalDoc: Number(r.total_doc ?? 0),
    reqNum: r.req_num,
    pnr: r.pnr ?? undefined,
    passengerName: r.passenger_name ?? undefined,
    airlineCode: r.airline_code ?? undefined,
    route: r.route ?? undefined,
    status: r.status ?? undefined,
    isDuplicate: r.is_duplicate,
    userId: r.user_id,
    importBatchId: r.import_batch_id ?? undefined,
    currency: (r.currency as Ticket['currency']) ?? undefined,
    transactionType: r.transaction_type ?? undefined,
    reportName: r.report_name ?? undefined,
    vendorReference: r.vendor_reference ?? undefined,
    balanceAfter: r.balance_after == null ? undefined : Number(r.balance_after),
    importTime: r.import_time ?? undefined,
    createdAt: r.created_at,
    serial: r.serial == null ? undefined : Number(r.serial),
    closed: r.closed ?? false,
    channel: r.channel ?? undefined,
    cabinClass: r.cabin_class ?? undefined,
    cabinRaw: r.cabin_raw ?? undefined,
    adjustment: r.adjustment == null ? undefined : Number(r.adjustment),
    adjustmentNote: r.adjustment_note ?? undefined,
    relatedTicket: r.related_ticket ?? undefined,
    originalCurrency: r.original_currency ?? undefined,
    confirmedBy: r.confirmed_by ?? undefined,
    confirmedAt: r.confirmed_at ?? undefined,
    originalAmount: r.original_amount == null ? undefined : Number(r.original_amount),
    fxRate: r.fx_rate == null ? undefined : Number(r.fx_rate),
    fop: r.fop ?? undefined,
  };
}

function ticketToRow(t: Ticket, userId: string) {
  return {
    id: t.id,
    user_id: userId,
    ticket_no: t.ticketNo,
    source: t.source || '',
    date: t.date || '',
    amount: t.amount ?? 0,
    commission: t.commission ?? 0,
    total_doc: t.totalDoc ?? 0,
    req_num: t.reqNum || '',
    pnr: t.pnr || '',
    passenger_name: t.passengerName || '',
    airline_code: t.airlineCode || '',
    route: t.route || '',
    status: t.status || '',
    currency: vendorCurrency(t.source) ?? (t.currency || 'SAR'),
    transaction_type: t.transactionType || t.status || '',
    vendor_reference: t.vendorReference || '',
    report_name: t.reportName || '',
    import_time: t.importTime || new Date().toISOString(),
    is_duplicate: false,
    balance_after: t.balanceAfter ?? null,
    serial: t.serial ?? null,
    closed: t.closed ?? false,
    channel: t.channel ?? null,
    cabin_class: t.cabinClass ?? null,
    cabin_raw: t.cabinRaw ?? null,
    adjustment: t.adjustment ?? null,
    adjustment_note: t.adjustmentNote ?? null,
    related_ticket: t.relatedTicket ?? null,
    original_currency: t.originalCurrency ?? null,
    confirmed_by: t.confirmedBy ?? null,
    confirmed_at: t.confirmedAt ?? null,
    original_amount: t.originalAmount ?? null,
    fx_rate: t.fxRate ?? null,
    fop: t.fop ?? null,
  };
}

export class TicketService {
  private userId: string;

  constructor(userId: string) {
    this.userId = userId;
  }

  /**
   * Supabase realtime gives per-row change events, not a full snapshot like
   * Firestore's onSnapshot. To keep the exact same "always hand back the full
   * current list" contract the hooks rely on, refetch the whole table on any
   * change instead of trying to patch the local array incrementally.
   */
  subscribe(
    onData: (tickets: Ticket[]) => void,
    onError?: (e: Error) => void,
    opts?: { onEvent?: (fetchAll: () => void, change: TicketChange) => void },
  ) {
    let cancelled = false;

    /* The ledger is kept on the device and read as what changed since.
       Read whole, it was 1.8 MB on every open and every return to the tab -
       with the Airtable sync, enough to put the project over Supabase's 5 GB
       egress quota on 21 Oct 2026. Now: the device's copy, then the rows
       whose updated_at is past the last one seen (a minute's overlap, for a
       write that committed late), then the ids deleted since. A whole read
       still happens on a device's first open, once a day, and whenever the
       count on the server and the count held disagree. */
    const KEY = `tickets:v1:${this.userId}`;
    const OVERLAP_MS = 60_000;
    const FULL_EVERY_MS = 24 * 60 * 60_000;
    type Held = HeldLedger<TicketRow>;
    let held: Held | null = null;

    const readWhole = async (): Promise<Held> => {
      // `count: 'exact'` costs one cheap COUNT on the server and tells
      // fetchAllRows how many pages there are, so it can ask for all of
      // them at once instead of discovering the end a page at a time.
      const rows = await fetchAllRows<TicketRow>((from, to) =>
        supabase.from('tickets').select('*', { count: 'exact' }).order('id').range(from, to)
      );
      return { byId: new Map(rows.map(r => [r.id, r])), cursor: cursorOf(rows), fullAt: Date.now() };
    };
    const readChanged = async (h: Held): Promise<Held> => {
      const since = changedSince(h.cursor, OVERLAP_MS);
      const rows = await fetchAllRows<TicketRow>((from, to) =>
        supabase.from('tickets').select('*', { count: 'exact' }).gt('updated_at', since).order('id').range(from, to)
      );
      const gone = await fetchAllRows<{ id: string; deleted_at: string }>((from, to) =>
        supabase.from('ticket_deletions').select('id, deleted_at', { count: 'exact' }).gt('deleted_at', since).order('id').range(from, to)
      );
      const next = applyDelta(h, rows, gone);
      // Held and server disagreeing on how many there are is a read gone
      // wrong somewhere: start again from the whole ledger.
      const { count, error } = await supabase.from('tickets').select('id', { count: 'exact', head: true });
      if (error) throw new Error(error.message);
      return count != null && count !== next.byId.size ? readWhole() : next;
    };

    const fetchAll = async () => {
      try {
        if (!held) {
          const c = await cacheGet<{ cursor: string; fullAt: number; rows: TicketRow[] }>(KEY);
          if (c?.cursor && Array.isArray(c.rows)) held = { byId: new Map(c.rows.map(r => [r.id, r])), cursor: c.cursor, fullAt: c.fullAt || 0 };
        }
        held = !held || !held.cursor || Date.now() - held.fullAt > FULL_EVERY_MS ? await readWhole() : await readChanged(held);
        if (!cancelled) onData([...held.byId.values()].map(rowToTicket));
        void cachePut(KEY, { cursor: held.cursor, fullAt: held.fullAt, rows: [...held.byId.values()] });
      } catch (e) {
        onError?.(e instanceof Error ? e : new Error(String(e)));
      }
    };

    fetchAll();

    // Realtime handler — by default refetch on every event, but let the
    // caller intercept (e.g. to debounce bursts from a bulk update) via
    // opts.onEvent. Passing `fetchAll` gives the caller control over when
    // to actually run the full refetch.
    const handler = (payload: any) => (opts?.onEvent ? opts.onEvent(fetchAll, toChange(payload)) : fetchAll());
    /* After a dropped connection the events missed in between are gone;
       one full read puts the list right. The first subscribe follows the
       read above, so it needs none. */
    let joined = false;
    /* Back on the page after a while away - another tab, a laptop asleep -
       the list is read once in full. Events the connection never delivered
       would otherwise wait for a reload nobody knows to do. */
    let lastFull = Date.now();
    const readAll = () => { lastFull = Date.now(); return fetchAll(); };
    const onVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && Date.now() - lastFull > 5 * 60_000) readAll();
    };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
    const channel = supabase
      .channel(`tickets-${this.userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tickets' }, handler)
      .subscribe(status => {
        if (status !== 'SUBSCRIBED') return;
        if (joined) readAll();
        joined = true;
      });

    return () => {
      cancelled = true;
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
      supabase.removeChannel(channel);
    };
  }

  async saveImport(
    newTickets: Ticket[],
    updateTickets: Ticket[],
    topUpTickets: Ticket[],
    vendorBalancesLive: { id: string; vendorName: string }[],
    settlementTickets: Ticket[] = []
  ): Promise<{ saved: number; updated: number; topups: number; settled: number }> {
    if (newTickets.length > 0) {
      const rows = newTickets.map(t => ticketToRow(t, this.userId));
      const { error } = await supabase.from('tickets').upsert(rows, { onConflict: 'id' });
      if (error) throw new Error(error.message);
    }

    // Req num updates — targeted column update, not a full row overwrite
    // (matches the old Firestore `merge: true` patch semantics). Also
    // opportunistically backfills serial when the re-imported row carries
    // one and the existing ticket is already being touched anyway — this is
    // the only save path that runs against tickets that already exist, so
    // it's the one chance to fill in serial for pre-existing tickets short
    // of a one-off backfill script.
    for (const ticket of updateTickets) {
      // Every field here is written ONLY when the incoming row actually has
      // one. An import fills gaps in the ledger; it must never empty a field
      // the ledger already holds because this particular report had no column
      // for it. Turkish's agency sales export carries the route and passenger
      // name but leaves req num blank, so writing req num unconditionally
      // erased fifteen req numbers the agency had typed in by hand.
      const patch: Record<string, unknown> = {};
      if (ticket.reqNum?.trim())        patch.req_num        = ticket.reqNum;
      if (ticket.serial != null)        patch.serial         = ticket.serial;
      if (ticket.route?.trim())         patch.route          = ticket.route;
      if (ticket.passengerName?.trim()) patch.passenger_name = ticket.passengerName;
      if (ticket.pnr?.trim())           patch.pnr            = ticket.pnr;
      // How it was paid, when this report says: a sales report re-uploaded
      // for it is how the tickets already held learn it.
      if (ticket.fop?.trim())           patch.fop            = ticket.fop;
      // Cabin travels as a pair, and only when the incoming row actually
      // carries one — a report with no cabin column must not blank a cabin
      // the ledger already holds.
      if (ticket.cabinRaw?.trim()) {
        patch.cabin_raw = ticket.cabinRaw;
        if (ticket.cabinClass) patch.cabin_class = ticket.cabinClass;
      }
      if (Object.keys(patch).length === 0) continue;
      const { error } = await supabase
        .from('tickets')
        .update(patch)
        .eq('id', ticket.id);
      if (error) throw new Error(error.message);
    }

    // Settlement rows — the weekly BSP invoice landing on a document the
    // portal already recorded. This patches the MONEY, which the req-num path
    // above deliberately never touches: the invoice is the only source for the
    // commission and the balance actually payable, and writing it here is what
    // keeps the document to a single row instead of counting the sale twice.
    for (const ticket of settlementTickets) {
      const patch: Record<string, unknown> = {
        amount:     ticket.amount,
        commission: ticket.commission,
        total_doc:  ticket.totalDoc,
        date:       ticket.date,
        status:     ticket.status,
        channel:    ticket.channel ?? 'BSP',
        req_num:    ticket.reqNum,
      };
      // Descriptive fields the newer export can supply where the ledger has
      // none. Only written when non-empty, so a settlement never blanks them.
      if (ticket.route?.trim())         patch.route          = ticket.route;
      if (ticket.passengerName?.trim()) patch.passenger_name = ticket.passengerName;
      if (ticket.serial != null) patch.serial = ticket.serial;
      if (ticket.fop?.trim()) patch.fop = ticket.fop;
      const { error } = await supabase
        .from('tickets')
        .update(patch)
        .eq('id', ticket.id);
      if (error) throw new Error(error.message);
    }

    // TopUp rows → save as balance_topups, matched to vendor by source name.
    const topUpRows = topUpTickets
      .map(t => {
        const vendor = walletOf(t.source, vendorBalancesLive);
        if (!vendor) return null;
        return {
          // The row's own id, the same on every press of Confirm: a save whose
          // answer was lost on the way back is saved over, not saved twice.
          id: `topup_${t.id}`,
          user_id: this.userId,
          vendor_id: vendor.id,
          vendor_name: vendor.vendorName,
          amount: t.amount,
          // The receipt's own number, where the report prints one.
          note: `Auto top-up from ${t.reportName || t.source}${/^RV/i.test(t.vendorReference || '') ? ` ${t.vendorReference}` : ''}`,
          date: t.date || localToday(),
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);

    if (topUpRows.length > 0) {
      const { error } = await supabase.from('balance_topups').upsert(topUpRows, { onConflict: 'id' });
      if (error) throw new Error(error.message);
    }

    return {
      saved:   newTickets.length,
      updated: updateTickets.length,
      topups:  topUpRows.length,
      settled: settlementTickets.length,
    };
  }

  /** Fetch only the tickets whose ticket_no appears in the given list.
   *  Chunked into batches of 100 to avoid PostgREST URL length limits
   *  when the report contains many tickets. */
  async fetchByTicketNos(ticketNos: string[]): Promise<Ticket[]> {
    if (ticketNos.length === 0) return [];
    const CHUNK = 100;
    const rows: TicketRow[] = [];
    for (let i = 0; i < ticketNos.length; i += CHUNK) {
      const chunk = ticketNos.slice(i, i + CHUNK);
      const { data, error } = await supabase
        .from('tickets')
        .select('*')
        .in('ticket_no', chunk);
      if (error) throw new Error(error.message);
      rows.push(...(data ?? []));
    }
    return rows.map(rowToTicket);
  }

  /** Put rows from their sheet or by hand right to a supplier report's figure. */
  async correctFromSupplier(list: { id: string; by: string; amount: number; totalDoc: number; commission: number }[]): Promise<void> {
    const at = new Date().toISOString();
    for (const c of list) {
      const patch: Record<string, unknown> = {
        amount: c.amount, total_doc: c.totalDoc, commission: c.commission, confirmed_by: c.by, confirmed_at: at,
      };
      // A "reissue at no charge" the supplier charges for is a sale.
      if (c.amount !== 0) patch.transaction_type = c.amount < 0 ? 'REFUND' : 'ISSUE';
      const { error } = await supabase.from('tickets').update(patch).eq('id', c.id);
      if (error) throw new Error(error.message);
    }
  }

  /** Rows the invoice repeats to the fils: stamped as settled by it, and
   *  nothing else touched. Never over a stamp already there. */
  async confirmByInvoice(list: InvoiceConfirmed[]): Promise<void> {
    for (const channel of new Set(list.map(c => c.channel))) {
      const ids = list.filter(c => c.channel === channel).map(c => c.id);
      for (let i = 0; i < ids.length; i += 200) {
        const { error } = await supabase.from('tickets').update({ channel }).in('id', ids.slice(i, i + 200)).is('channel', null);
        if (error) throw new Error(error.message);
      }
    }
  }

  /** Mark rows a supplier's report has now carried at the same amount. */
  async confirm(list: { id: string; by: string }[]): Promise<void> {
    const at = new Date().toISOString();
    for (const c of list) {
      const { error } = await supabase.from('tickets').update({ confirmed_by: c.by, confirmed_at: at }).eq('id', c.id);
      if (error) throw new Error(error.message);
    }
  }

  /** Every row on these PNRs - for filing a reissue at no charge whose report
   *  names no ticket it replaces under the booking it belongs to. */
  async fetchByPnrs(pnrs: string[]): Promise<Ticket[]> {
    if (pnrs.length === 0) return [];
    const rows: TicketRow[] = [];
    for (let i = 0; i < pnrs.length; i += 100) {
      const { data, error } = await supabase.from('tickets').select('*').in('pnr', pnrs.slice(i, i + 100));
      if (error) throw new Error(error.message);
      rows.push(...(data ?? []));
    }
    return rows.map(rowToTicket);
  }

  /**
   * Insert a single hand-entered transaction (issue / refund / reissue / void).
   * Goes through the same tickets table as an import, so it flows into the
   * vendor's credit automatically — calcBalance derives the balance from the
   * ticket ledger rather than from a stored figure, so nothing else has to be
   * told about it.
   */
  async addManual(ticket: Ticket): Promise<void> {
    const { error } = await supabase.from('tickets').insert(ticketToRow(ticket, this.userId));
    if (error) throw new Error(error.message);
  }

  async delete(ticketId: string): Promise<void> {
    const { error } = await supabase.from('tickets').delete().eq('id', ticketId);
    if (error) throw new Error(error.message);
  }

  async updateReqNum(ticketId: string, reqNum: string): Promise<void> {
    const { error } = await supabase
      .from('tickets')
      .update({ req_num: reqNum })
      .eq('id', ticketId);
    if (error) throw new Error(error.message);
  }

  async bulkUpdateReqNum(ticketIds: string[], reqNum: string): Promise<void> {
    const CHUNK = 200;
    for (let i = 0; i < ticketIds.length; i += CHUNK) {
      const chunk = ticketIds.slice(i, i + CHUNK);
      const { error } = await supabase
        .from('tickets')
        .update({ req_num: reqNum })
        .in('id', chunk);
      if (error) throw new Error(error.message);
    }
  }

  async updateClosed(ticketId: string, closed: boolean): Promise<void> {
    const { error } = await supabase
      .from('tickets')
      .update({ closed })
      .eq('id', ticketId);
    if (error) throw new Error(error.message);
  }

  /** Close or reopen as an account allowed to for its own offices only
   *  (migration 0051). The database checks every ticket's office and
   *  refuses the whole call if one is outside them. Returns how many moved. */
  async setClosedByOffice(ticketIds: string[], closed: boolean): Promise<number> {
    let moved = 0;
    const CHUNK = 200;
    for (let i = 0; i < ticketIds.length; i += CHUNK) {
      const { data, error } = await supabase.rpc('set_tickets_closed', { ids: ticketIds.slice(i, i + CHUNK), to_closed: closed });
      if (error) throw new Error(error.message);
      moved += Number(data) || 0;
    }
    return moved;
  }

  async bulkUpdateClosed(ticketIds: string[], closed: boolean): Promise<void> {
    const CHUNK = 200;
    for (let i = 0; i < ticketIds.length; i += CHUNK) {
      const chunk = ticketIds.slice(i, i + CHUNK);
      const { error } = await supabase
        .from('tickets')
        .update({ closed })
        .in('id', chunk);
      if (error) throw new Error(error.message);
    }
  }

  /**
   * Put tickets back to `to`, but only the ones still sitting at `from`.
   *
   * Undoing a close is not the same as closing in reverse. A ticket someone
   * has deliberately re-closed since is no longer part of the mistake being
   * undone, and quietly reopening it would undo that person's work instead.
   * The `from` guard is what keeps an undo to the rows it actually owns.
   *
   * Returns how many rows it moved, which is what the log should record —
   * "60 tickets" when only 58 moved would be a number nobody could reconcile.
   */
  async revertClosed(ticketIds: string[], from: boolean, to: boolean): Promise<number> {
    const CHUNK = 200;
    let moved = 0;
    for (let i = 0; i < ticketIds.length; i += CHUNK) {
      const chunk = ticketIds.slice(i, i + CHUNK);
      const { data, error } = await supabase
        .from('tickets')
        .update({ closed: to })
        .in('id', chunk)
        .eq('closed', from)
        .select('id');
      if (error) throw new Error(error.message);
      moved += (data ?? []).length;
    }
    return moved;
  }

  /**
   * Edit arbitrary fields on an existing ticket (price, name, req num, pnr,
   * route, status, date, ...). Only whitelisted, user-editable columns are
   * accepted — id/user_id/created_at and audit-only fields can't be changed
   * here. Camel-cased Ticket keys are mapped to their snake_case columns.
   */
  async updateFields(ticketId: string, patch: Partial<Ticket>): Promise<void> {
    const MAP: Record<string, string> = {
      ticketNo:        'ticket_no',
      passengerName:   'passenger_name',
      amount:          'amount',
      reqNum:          'req_num',
      pnr:             'pnr',
      route:           'route',
      status:          'status',
      date:            'date',
      commission:      'commission',
      totalDoc:        'total_doc',
      currency:        'currency',
      airlineCode:     'airline_code',
      source:          'source',
      vendorReference: 'vendor_reference',
      serial:          'serial',
      closed:          'closed',
      channel:         'channel',
      cabinClass:      'cabin_class',
      cabinRaw:        'cabin_raw',
      adjustment:      'adjustment',
      adjustmentNote:  'adjustment_note',
      relatedTicket:   'related_ticket',
      originalCurrency: 'original_currency',
      confirmedBy:     'confirmed_by',
      confirmedAt:     'confirmed_at',
      originalAmount:  'original_amount',
      fxRate:          'fx_rate',
      fop:             'fop',
    };
    const row: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch)) {
      const col = MAP[key];
      if (col) row[col] = value;
    }
    if (Object.keys(row).length === 0) return;

    /* A currency changed to a foreign one is put into dirhams by the
       database (0053), at the rate of the ticket's day: have that rate there. */
    const cur = String(patch.currency || '').toUpperCase();
    if (cur && !HOME_CURRENCIES.has(cur) && cur !== 'USD') {
      const { data } = await supabase.from('tickets').select('date').eq('id', ticketId).maybeSingle();
      await rateToDirhams(cur, String(patch.date || data?.date || ''));
    }

    const { error } = await supabase
      .from('tickets')
      .update(row)
      .eq('id', ticketId);
    if (error) throw new Error(error.message);
  }
}
