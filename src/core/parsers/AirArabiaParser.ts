import { VendorParser, ParserResult } from './types';
import { col, cell, numNoText, cleanPax, airlineCode, rowContentId } from './shared';
import { resolveReq, pickReqColumn } from '../helpers/resolveReq';
import { parseDate } from '../helpers/parseDate';
import { SupportedCurrency } from '../helpers/resolveCurrency';
import { normalizeStatus } from '../helpers/normalizeStatus';

/** "8.7063563E7" -> "87063563". '' for one Excel rounded: it names nothing. */
export const movementNo = (raw: string): string => {
  const s = (raw || '').trim();
  if (/^\d{6,}$/.test(s)) return s;
  const m = /^(\d)(?:\.(\d+))?E\+?(\d+)$/i.exec(s);
  return m && (m[2] ?? '').length >= 4 ? String(Math.round(Number(s))) : '';
};

export const AirArabiaParser: VendorParser = {
  id: 'AIRARABIA', name: 'AirArabia',
  detect: (headers) => {
    const hj = headers.map(c=>(c||'').toLowerCase().replace(/[^a-z0-9.]/g,'')).join('|');
    /* Two prints of the same Agent Transaction report. The fuller one has a
       Ticket Number column; the "Detail Report" (UC_REPM_025, Nov 2026) has
       only the booking in Remarks - 66SL3L, 2,460.28 - and was not
       recognised at all. The booking is the document either way. */
    return hj.includes('referencecode')&&hj.includes('debitamount')&&(hj.includes('ticketnumber')||hj.includes('remarks'));
  },
  parse: (rows, headers, defaultCurrency): ParserResult => {
    const errors: string[] = [], warnings: string[] = [], result = [];
    const iTicket = col(headers,'Ticket Number','ticket number');
    const iPNR = col(headers,'Remarks'); const iPax = col(headers,'Custmoner name','Customer name','customer name');
    const iDate = col(headers,'Transaction date','Transaction Date');
    const iDebit = col(headers,'Debit Amount','debit amount');
    const iCredit = col(headers,'Credit Amount','credit amount');
    const iReq = pickReqColumn(headers, col(headers,'Request Number'));
    const iRef = col(headers,'Reference Code');
    const lines = new Map<string, number>();
    rows.forEach((row,idx) => {
      /* Credits are printed NEGATIVE - "0,-2,882.30,6E3M6D" - and read as
         "not above nought" each one went in as a sale of 0.00: the refund
         was lost and nothing said so (their reports of 27 Jul and 9 Aug
         2026). The column says it is a credit; the sign adds nothing. */
      const debit = numNoText(cell(row,iDebit)); const credit = Math.abs(numNoText(cell(row,iCredit!==-1?iCredit:iDebit+1)));
      if (debit===0&&credit===0) return;
      if (credit>0&&debit===0&&!cell(row,iTicket)&&!cell(row,iPNR)) {
        warnings.push(`Row ${idx+2}: AirArabia - a credit of ${credit.toFixed(2)} with no ticket or booking was read as a top-up; check it is one`);
        result.push({ticketNo:`AIRARABIA_FUND_${rowContentId(row)}`,pnr:'',passengerName:'BALANCE TOP-UP',date:parseDate(cell(row,iDate)),amount:credit,totalDoc:credit,commission:0,reqNum:'',status:'FUND',currency:defaultCurrency,isTopUp:true});
        return;
      }
      const tkRaw = cell(row,iTicket).replace(/[^0-9]/g,'');
      const pnr = cell(row,iPNR).replace(/\s+/g,'').toUpperCase();
      // Real debit/credit already confirmed non-zero above — don't drop real
      // money just because the source row has no ticket/PNR (balance
      // adjustment lines); flag it with a placeholder reference instead.
      if (!tkRaw&&!pnr) warnings.push(`Row ${idx+2}: AirArabia - no ticket/PNR reference, using placeholder`);
      const ticketId = tkRaw||pnr||`AIRARABIA_NOREF_${rowContentId(row)}`;
      const normSt = normalizeStatus(cell(row,col(headers,'Status','status')));
      // A line with only a credit gives money back, whatever its status says.
      const status = normSt==='VOID' ? normSt : (credit>0&&debit===0) ? 'REFUND' : normSt !== 'UNKNOWN' ? normSt : 'ISSUE';
      const amt = status==='REFUND'?-Math.abs(credit||debit):debit;
      const req = resolveReq(cell(row,iReq));
      /* Their own number for the movement, which is what tells two seats at
         one fare from one line read twice. Excel cuts it to "8.63E+07". */
      const movement = movementNo(cell(row,iRef));
      const ref = movement || cell(row,iReq);
      if (!movement) {
        const same = `${ticketId}|${amt}|${cell(row,iDate)}`;
        lines.set(same, (lines.get(same) ?? 0) + 1);
        if (lines.get(same) === 2) warnings.push(`Row ${idx+2}: ${ticketId} is on this report more than once at ${amt.toFixed(2)} on one day, with no reference number to tell them apart (Excel cuts them short). Only one goes in - if they are two passengers, import the file as Air Arabia sent it, not opened and saved.`);
      }
      if (!req) warnings.push(`Ticket ${ticketId}: Missing Req Num`);
      result.push({ticketNo:ticketId,pnr,passengerName:cleanPax(cell(row,iPax)),airlineCode:airlineCode(tkRaw),date:parseDate(cell(row,iDate)),amount:amt,totalDoc:Math.abs(amt),commission:0,reqNum:req,vendorReference:ref,status,currency:defaultCurrency});
    });
    return {rows:result,errors,warnings};
  },
};
