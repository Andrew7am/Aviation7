/**
 * Is this file the request it says it is?
 *
 * Operations upload one request's export and work from its total. The total
 * is only right if the file is: a ticket in it that belongs to another request
 * is charged to the wrong client, and one left out of it is never charged at
 * all. When our books say either, operations are told that the file has a
 * problem and to go back to Andrew (the user, 24 Dec 2026).
 *
 * The rules are the Team Sheet Check's own, run on each request in the file,
 * so what sends operations back is what Andrew finds there - and a difference
 * he has ignored there says nothing here.
 *
 * Operations are given the counts. The list names our requests, and is for the
 * accounts that read the books.
 */
import type { Ticket } from '../../types';
import type { TeamSheetRow } from '../parsers/teamSheet';
import { compareTeamSheet, reqParts, type Finding, type Verdict } from './teamSheetCompare';
import { explanationKey, fingerprint } from './sheetMemory';

export type FileProblemKind = 'OTHER_REQUEST' | 'NOT_ON_SHEET' | 'NOT_IN_BOOKS';
export interface FileProblem { kind: FileProblemKind; ticket: string; passenger: string; /** The request it is under in our books. */ ourReq: string; sheetReq: string; refund: boolean }
/** How many tickets, and nothing else: what operations are sent. */
export type FileProblemCount = Record<FileProblemKind, number>;

const KIND: Partial<Record<Verdict, FileProblemKind>> = {
  REQ_DIFFERS: 'OTHER_REQUEST',
  NOT_ON_SHEET: 'NOT_ON_SHEET', REFUND_NOT_ON_SHEET: 'NOT_ON_SHEET',
  NOT_IN_LEDGER: 'NOT_IN_BOOKS', REFUND_NOT_IN_LEDGER: 'NOT_IN_BOOKS',
};

/** The requests a file is for. */
export const requestsOn = (rows: TeamSheetRow[]) => [...new Set(rows.flatMap(r => reqParts(r.reqNum)))].sort();

export function fileProblems(rows: TeamSheetRow[], ledger: Ticket[], opts: Parameters<typeof compareTeamSheet>[4] = {}): FileProblem[] {
  const out = new Map<string, FileProblem>(), reqs = requestsOn(rows);
  /* One ticket, two files: filed under UAEVP771 on their sheet and UAEVP858 in
     our books, it is a stray on the first file and missing from the second.
     Andrew sees it once, on the whole sheet, and ignores it once: that is
     carried to the second file, for as long as our side of it is the same. */
  const said = new Map((opts.explanations ?? []).map(e => [e.findingKey, e.fingerprint]));
  const ignoredAsFiling = (f: Finding) => {
    if (f.verdict !== 'NOT_ON_SHEET') return false;
    const was = said.get(explanationKey({ ...f, verdict: 'REQ_DIFFERS' }))?.split('|'), now = fingerprint(f).split('|');
    return !!was && was[4] === now[4] && was[6] === now[6];
  };
  for (const req of reqs) {
    // An export of one request is that request, the rows that do not say so included.
    const mine = reqs.length === 1 ? rows : rows.filter(r => reqParts(r.reqNum).includes(req));
    const report = compareTeamSheet(mine, ledger, [req], {}, opts);
    for (const f of report.findings) {
      const kind = KIND[f.verdict];
      if (!kind || f.explained || ignoredAsFiling(f)) continue;
      const ticket = f.serial || f.pnr, refund = f.verdict.startsWith('REFUND_');
      const was = out.get(ticket);
      /* A ticket on the file under another of its requests is not missing from it. */
      if (was && (was.kind === 'OTHER_REQUEST' || kind !== 'OTHER_REQUEST')) continue;
      out.set(ticket, { kind, ticket, passenger: f.ours[0]?.passengerName || '', ourReq: [...new Set(f.ours.map(t => t.reqNum).filter(Boolean))].join(', '), sheetReq: kind === 'NOT_ON_SHEET' && !refund ? '' : req, refund });
    }
  }
  const order: FileProblemKind[] = ['OTHER_REQUEST', 'NOT_ON_SHEET', 'NOT_IN_BOOKS'];
  return [...out.values()].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.ticket.localeCompare(b.ticket));
}

export function countProblems(list: FileProblem[]): FileProblemCount | undefined {
  if (!list.length) return undefined;
  const n: FileProblemCount = { OTHER_REQUEST: 0, NOT_ON_SHEET: 0, NOT_IN_BOOKS: 0 };
  for (const p of list) n[p.kind]++;
  return n;
}
