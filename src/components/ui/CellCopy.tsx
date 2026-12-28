import React, { useEffect, useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { cellText, writeClipboard } from '../../utils/clipboard';

/** On a table (or anything around one): its cells say they copy. */
export const COPY_CELLS = '[&_td:not([data-nocopy])]:cursor-copy [&_td:not([data-nocopy]):hover]:bg-slate-100';
/** On a figure or a name outside a table, beside its `data-copy`. */
export const COPY_ITEM = 'cursor-copy rounded hover:bg-slate-200';

/**
 * Press a figure or a name and it is on the clipboard, as in the ticket table.
 *
 * One handler on the outside, not one per cell. What is copied is the nearest
 * `data-copy`, else the cell's own first line; a cell marked `data-nocopy`, a
 * button and a field keep the click for themselves.
 */
export function useCellCopy() {
  const [copied, setCopied] = useState('');
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(''), 1400);
    return () => clearTimeout(t);
  }, [copied]);

  const onClick = async (e: React.MouseEvent) => {
    const el = e.target as HTMLElement;
    if (el.closest('button, input, select, textarea, a, label')) return;
    // Text picked out by hand is being copied by hand.
    if (window.getSelection()?.toString()) return;
    const at = el.closest<HTMLElement>('[data-copy], [data-nocopy], td');
    if (!at || at.dataset.nocopy != null) return;
    const text = at.dataset.copy ?? cellText(at.innerText);
    if (text && await writeClipboard(text)) setCopied(text);
  };

  /* Says what landed on the clipboard, not just that something did. */
  const note = copied ? (
    <div role="status" className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[100] flex items-center gap-2 bg-slate-800 text-white px-4 py-2 rounded-lg shadow-lg text-xs font-mono max-w-md">
      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
      <span className="truncate">Copied <span className="font-bold">{copied}</span></span>
    </div>
  ) : null;
  return { onClick, note };
}
