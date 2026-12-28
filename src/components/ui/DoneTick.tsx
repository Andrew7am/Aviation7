import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { supabase } from '../../utils/supabase';
import { readMarks, withMark, type DoneMarks, type DoneTotal } from '../../core/helpers/doneNames';

const load = (key: string) => { try { return readMarks(localStorage.getItem(key), new Date()); } catch { return {}; } };

/**
 * The names this account ticked as done on one list (`kind`), kept in this
 * browser only. `reload` before showing a new file: a second tab may have
 * ticked since.
 */
export function useDoneMarks(kind: string) {
  const [marks, setMarks] = useState<DoneMarks>({});
  const keptAt = useRef('');
  const reload = useCallback(async () => {
    const { data } = await supabase.auth.getSession();
    keptAt.current = `${kind}|${data.session?.user?.id ?? ''}`;
    setMarks(load(keptAt.current));
  }, [kind]);
  useEffect(() => { void reload(); }, [reload]);

  const mark = async (keys: string[], totals: DoneTotal[], done: boolean) => {
    if (!keptAt.current) await reload();
    /* From what is kept, not from the screen: a second tab may have ticked since. */
    const next = withMark({ ...marks, ...load(keptAt.current) }, keys, totals, done, new Date());
    setMarks(next);
    try { localStorage.setItem(keptAt.current, JSON.stringify(next)); } catch { /* private window: this session only */ }
  };
  return { marks, reload, mark };
}

/** The tick itself, filling its cell so it is easy to hit. */
export const DoneTick: React.FC<{ done: boolean; name: string; onTick: () => void; className?: string }> = ({ done, name, onTick, className = 'px-3 py-2' }) => (
  <button type="button" role="checkbox" aria-checked={done} aria-label={`Done with ${name}`} title={done ? 'Done. Click to undo' : 'Mark as done'}
    onClick={onTick} className={`group flex w-full justify-center ${className}`}>
    <span className={`flex h-5 w-5 items-center justify-center rounded border ${done ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-slate-300 bg-white group-hover:border-emerald-600'}`}>
      {done && <Check className="h-3.5 w-3.5" strokeWidth={3} aria-hidden="true" />}</span>
  </button>
);
