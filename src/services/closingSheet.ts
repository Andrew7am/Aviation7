/**
 * Their side of the requests about to be closed.
 *
 * The Team Sheet Check reads their whole sheet; a close asks about one file,
 * so only that file's rows are read: the ones naming it, and the ones carrying
 * its tickets under any other request.
 */
import Papa from 'papaparse';
import type { Ticket } from '../types';
import { rowsToCsv } from '../core/integrations/airtable';
import { parseTeamSheet, type TeamSheetRow } from '../core/parsers/teamSheet';
import { reqParts, ticketsBehind } from '../core/helpers/teamSheetCompare';
import type { AirtableService, SheetRecord } from './AirtableService';

export function readSheet(records: SheetRecord[]): TeamSheetRow[] {
  const rows = [...new Map(records.map(r => [r.record_id, r])).values()]
    .sort((a, b) => (a.created_at || '').localeCompare(b.created_at || '') || a.record_id.localeCompare(b.record_id));
  if (!rows.length) return [];
  const parsed = parseTeamSheet(rowsToCsv(rows.map(r => r.sheet_row), d => Papa.unparse(d as Papa.UnparseObject<string[]>)));
  if (parsed.problem) throw new Error(parsed.problem);
  return parsed.rows;
}

export async function sheetForClosing(
  airtable: Pick<AirtableService, 'sheetRowsNaming' | 'sheetRowsCarrying' | 'firstSheetRow'>, requests: string[], tickets: Ticket[],
): Promise<{ rows: TeamSheetRow[]; sheetStart: string }> {
  const [naming, first] = await Promise.all([airtable.sheetRowsNaming(requests), airtable.firstSheetRow()]);
  const want = new Set(requests);
  const own = readSheet(naming).filter(r => reqParts(r.reqNum).some(p => want.has(p)));
  const carrying = await airtable.sheetRowsCarrying([...ticketsBehind(own, requests, tickets)]);
  return { rows: readSheet([...naming, ...carrying]), sheetStart: readSheet(first)[0]?.issued ?? '' };
}
