-- 0055 operations_role: operations may open one page, and read no table.
--
-- The user (23 Dec 2026): operations upload the aviation team's sheet and get
-- the total that is on the sheet. Tickets the team priced below what they
-- cost us are left out, and operations are told only how many to take back to
-- Andrew - never our cost.
--
-- So 'operations' is a role has_access() does not name: every table stays
-- shut to it (0049), and the page asks /api/operations/check, which compares
-- on the server and answers with the sheet's own figures and a count.

alter table public.app_users drop constraint if exists app_users_role_check;
alter table public.app_users add constraint app_users_role_check
  check (role in ('admin', 'accountant', 'aviation', 'operations', 'pending'));

/* The prices operations have sent for a ticket we hold, when they are not the
   prices on the sheet we hold. "Withheld or not" answers "is this below your
   cost?", so sending one ticket again and again at different prices would
   find the cost. After a few prices the ticket simply goes to Andrew. Written
   and read by the server only; an admin may look. */
create table if not exists public.ops_sheet_figures (
  doc      text not null,
  figure   text not null,
  sent_by  uuid,
  sent_at  timestamptz not null default now(),
  primary key (doc, figure)
);
alter table public.ops_sheet_figures enable row level security;
drop policy if exists ops_sheet_figures_admin_read on public.ops_sheet_figures;
create policy ops_sheet_figures_admin_read on public.ops_sheet_figures for select to authenticated using (public.is_admin());
