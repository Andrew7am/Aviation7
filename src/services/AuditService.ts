import { supabase, fetchAllRows } from '../utils/supabase';

export interface AuditRecord {
  id:          string;
  actorEmail:  string;
  actorId:     string | null;
  action:      string;
  entityType:  string;
  entity:      string;
  detail:      string;
  beforeData:  Record<string, unknown> | null;
  afterData:   Record<string, unknown> | null;
  performedAt: string;
}

export interface AppUser {
  id:        string;
  email:     string;
  role:      Role;
  createdAt: string;
  /** Offices whose tickets it may close or reopen without being an admin. */
  closeOffices?: string[];
}

type AuditRow = {
  id: string; actor_id: string | null; actor_email: string | null;
  action: string; entity_type: string | null; entity: string | null;
  detail: string | null; before_data: Record<string, unknown> | null;
  after_data: Record<string, unknown> | null; performed_at: string;
};

const rowToAudit = (r: AuditRow): AuditRecord => ({
  id: r.id,
  actorId: r.actor_id,
  actorEmail: r.actor_email || 'system',
  action: r.action,
  entityType: r.entity_type || '',
  entity: r.entity || '',
  detail: r.detail || '',
  beforeData: r.before_data,
  afterData: r.after_data,
  performedAt: r.performed_at,
});

/**
 * Who may do what (0049, 9 Nov 2026). Accountants and the aviation team read;
 * the admin also writes. A new account is 'pending' and reads nothing until
 * an admin gives it a role - operations are not to see real costs at all:
 * their role opens one page, which the server answers (0055, 23 Dec 2026).
 */
export type Role = 'admin' | 'accountant' | 'aviation' | 'operations' | 'pending';
export const ROLES: Role[] = ['admin', 'accountant', 'aviation', 'operations', 'pending'];
export const ROLE_LABEL: Record<Role, string> = { admin: 'Admin', accountant: 'Accountant', aviation: 'Aviation team', operations: 'Operations (sheet total only)', pending: 'No access' };
/* 'member' is the role before 0049 split it; until that migration is applied
   a member still reads, as it always has. */
export const canRead = (r: Role | 'member' | null | undefined) => r === 'admin' || r === 'accountant' || r === 'aviation' || r === 'member';

export class AuditService {
  /** Current user's role. 'pending' when the registry row is missing or
   *  unreadable, so a new account is never treated as having access. */
  static async myRole(): Promise<Role> {
    const { data: auth } = await supabase.auth.getUser();
    if (!auth.user) return 'pending';
    const { data, error } = await supabase
      .from('app_users').select('role').eq('id', auth.user.id).maybeSingle();
    if (error || !data) return 'pending';
    return (ROLES as string[]).includes(data.role) || data.role === 'member' ? data.role as Role : 'pending';
  }

  /** The offices whose tickets this account may close or reopen without
   *  being an admin (migration 0051): ['DUBAI'] for accounting6. */
  static async myCloseOffices(): Promise<string[]> {
    const { data: auth } = await supabase.auth.getUser();
    if (!auth.user) return [];
    const { data, error } = await supabase
      .from('app_users').select('close_offices').eq('id', auth.user.id).maybeSingle();
    if (error || !data) return [];
    return Array.isArray(data.close_offices) ? data.close_offices.map(String) : [];
  }

  static async listUsers(): Promise<AppUser[]> {
    const { data, error } = await supabase
      .from('app_users').select('*').order('created_at', { ascending: true });
    if (error) throw new Error(error.message);
    return (data ?? []).map((r: any) => ({
      id: r.id, email: r.email, role: r.role, createdAt: r.created_at,
      closeOffices: Array.isArray(r.close_offices) ? r.close_offices.map(String) : [],
    }));
  }

  /**
   * Just what "money changed after closing" needs: every close and reopen,
   * and every edit that touched a money field.
   *
   * Not the whole log — that is tens of thousands of rows, most of them a
   * route or a passenger name filled in, and the ledger screen would be
   * waiting on all of them to draw one badge. Admin-only like the rest of
   * the log: RLS returns nothing to anyone else, and the badge simply never
   * appears for them.
   */
  /** `since`: only what was logged after it - the screen reads the whole
   *  history once, then each time the ledger moves only what is new. */
  static async closeAndMoneyEvents(since?: string): Promise<
    { action: string; entity: string; detail: string; performedAt: string; actorEmail?: string }[]
  > {
    const pick = 'action, entity, detail, performed_at, actor_email';
    const after = <Q extends { gt: (c: string, v: string) => Q }>(q: Q) => (since ? q.gt('performed_at', since) : q);
    const [closes, money] = await Promise.all([
      fetchAllRows<any>((from, to) => after(supabase.from('audit_log').select(pick)
        .in('action', ['UPDATE_CLOSED', 'BULK_UPDATE_CLOSED']))
        .order('performed_at', { ascending: true }).order('id').range(from, to)),
      fetchAllRows<any>((from, to) => after(supabase.from('audit_log').select(pick)
        .eq('action', 'EDIT_TICKET')
        .or('detail.ilike.%amount%,detail.ilike.%commission%,detail.ilike.%total_doc%'))
        .order('performed_at', { ascending: true }).order('id').range(from, to)),
    ]);
    return [...closes, ...money].map(r => ({
      action: r.action, entity: r.entity ?? '', detail: r.detail ?? '',
      performedAt: r.performed_at, actorEmail: r.actor_email ?? undefined,
    }));
  }

  /** Admin-only in practice — RLS returns nothing for non-admins rather than
   *  erroring, so the caller just sees an empty log. */
  static async listAudit(limit = 500): Promise<AuditRecord[]> {
    const { data, error } = await supabase
      .from('audit_log').select('*')
      .order('performed_at', { ascending: false })
      .limit(limit);
    if (error) throw new Error(error.message);
    return (data as AuditRow[] ?? []).map(rowToAudit);
  }

  /** How many entries are older than `days`, so the screen can say what a
   *  prune would remove before it removes it. */
  static async countOlderThan(days: number): Promise<number> {
    const cutoff = new Date(Date.now() - days * 86400_000).toISOString();
    const { count, error } = await supabase
      .from('audit_log')
      .select('*', { count: 'exact', head: true })
      .lt('performed_at', cutoff);
    if (error) throw new Error(error.message);
    return count ?? 0;
  }

  /** Every entry older than `days`, for the copy taken before a prune. */
  static async listOlderThan(days: number): Promise<AuditRecord[]> {
    const cutoff = new Date(Date.now() - days * 86400_000).toISOString();
    const rows = await fetchAllRows<AuditRow>((from, to) =>
      supabase.from('audit_log').select('*', { count: 'exact' })
        .lt('performed_at', cutoff)
        .order('performed_at', { ascending: false }).order('id')
        .range(from, to));
    return rows.map(rowToAudit);
  }

  /**
   * Delete the entries older than `days`.
   *
   * The database refuses anything inside the last seven days whatever is
   * asked for here (migration 0024), so a change made this week cannot be
   * erased in the same week. The guard below is only so the screen fails
   * with a sentence rather than a silent no-op.
   *
   * Returns how many rows went, which is the count the server actually
   * deleted rather than the estimate shown beforehand.
   */
  static async pruneOlderThan(days: number): Promise<number> {
    if (days < 7) throw new Error('The last seven days cannot be cleared.');
    const cutoff = new Date(Date.now() - days * 86400_000).toISOString();
    const { data, error } = await supabase
      .from('audit_log').delete().lt('performed_at', cutoff).select('id');
    if (error) throw new Error(error.message);
    return (data ?? []).length;
  }

  static async setRole(userId: string, role: Role): Promise<void> {
    const { error } = await supabase.from('app_users').update({ role }).eq('id', userId);
    if (error) throw new Error(error.message);
  }

  static subscribeAudit(onData: (rows: AuditRecord[]) => void, limit = 500) {
    let cancelled = false;
    const fetchAll = async () => {
      try {
        const rows = await AuditService.listAudit(limit);
        if (!cancelled) onData(rows);
      } catch (e) { console.error('audit_log error', e); }
    };
    fetchAll();
    const channel = supabase
      .channel('audit-log')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'audit_log' }, fetchAll)
      .subscribe();
    return () => { cancelled = true; supabase.removeChannel(channel); };
  }
}
