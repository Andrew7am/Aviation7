import { useCallback, useEffect, useState } from 'react';
import type { ViewState } from '../types';

/**
 * Which screen is open, kept in the address: /#/teamsheet.
 *
 * It lived in memory only, so a refresh always came back to the dashboard (the
 * user, 24 Dec 2026). In the address a refresh stays where it was, Back goes
 * to the screen before instead of out of the site, and two tabs keep a screen
 * each. After the #, so the server is never asked for it.
 */
const VIEWS: Record<ViewState, true> = {
  dashboard: true, tickets: true, companies: true, requests: true, missing: true, notclosed: true, import: true, teamsheet: true,
  airtable: true, review: true, vendors: true, statements: true, iatastatement: true, taxinvoices: true, voids: true, adms: true,
  reports: true, history: true, activity: true, settings: true, profit: true, opssheet: true,
};
/** Opened by an admin only; from anybody else's address they are the dashboard. */
const ADMIN_ONLY = new Set<ViewState>(['import', 'activity', 'settings']);

/** The screen an address names, or the dashboard when it names none this account has. */
export function viewFromHash(hash: string, isAdmin: boolean): ViewState {
  const id = hash.replace(/^#\/?/, '') as ViewState;
  return Object.hasOwn(VIEWS, id) && (isAdmin || !ADMIN_ONLY.has(id)) ? id : 'dashboard';
}
export const hashOf = (view: ViewState) => (view === 'dashboard' ? '' : `#/${view}`);

export function useView(isAdmin: boolean): [ViewState, (view: ViewState) => void] {
  const [view, setView] = useState<ViewState>(() => viewFromHash(window.location.hash, isAdmin));
  useEffect(() => {
    // Back, Forward, or an address typed over.
    const read = () => setView(viewFromHash(window.location.hash, isAdmin));
    window.addEventListener('popstate', read);
    return () => window.removeEventListener('popstate', read);
  }, [isAdmin]);
  const open = useCallback((next: ViewState) => {
    setView(next);
    const { hash, pathname, search } = window.location;
    if (hash !== hashOf(next)) window.history.pushState(null, '', `${pathname}${search}${hashOf(next)}`);
  }, []);
  return [view, open];
}
