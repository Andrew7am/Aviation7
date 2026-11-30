import React from 'react';

/** How a ticket was paid, as BSP states it: cash (remitted to IATA) or the
 *  company's card (IATA collects none of it). Nothing when no report said. */
export const PaidBy: React.FC<{ fop?: string; className?: string }> = ({ fop, className = '' }) => {
  const f = (fop || '').toUpperCase();
  if (!f) return null;
  const card = f === 'CC';
  return (
    <span title={card ? "Paid on the company's card (BSP FP CC): IATA collects none of it" : f === 'CA' ? 'Paid in cash (BSP FP CA): remitted to IATA' : `Form of payment ${f}`}
      className={`inline-block px-1.5 py-0.5 rounded text-micro font-sans font-bold uppercase align-middle ${
        card ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-600'} ${className}`}>
      {card ? 'Card' : f === 'CA' ? 'Cash' : f}
    </span>
  );
};
