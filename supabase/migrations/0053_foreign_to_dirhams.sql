-- 0053 foreign_to_dirhams: every foreign currency goes into the books as dirhams.
--
-- The user (15 Dec 2026): "اتفقنا هنحول كل العملات الاجنبيه لدرهم" — all
-- foreign currencies are converted to dirhams. Dollars already were (0032,
-- at 3.67, done by the app). Euros were not: a Ryanair booking on KSAML1690
-- (R2VBSZ, 84.11 EUR) and a Pegasus one on UAECO887 (403 EUR) sat in the
-- books in euros, a "Net EUR" line of their own.
--
-- The euro is not pegged — 4.27 dirhams in May 2026, 3.95 in December — so
-- a euro ticket is converted at the rate of its own date: the ECB reference
-- rate to the dollar that day, times the dollar's 3.67. The rate used is
-- kept on the ticket (fx_rate) with the euros (original_amount), as for
-- dollars, and the daily rates in fx_rates so the same day reads the same.
--
-- Only purchases that keep their own currency are converted: an airline's
-- website. A vendor's ticket is in the vendor's currency whatever the row
-- says (0043) — its figure was never in another currency, only its label.
--
-- The database does it, so no path can leave a ticket in euros: a row in a
-- foreign currency with no rate for its date is refused, not kept.

set search_path = public;

create table if not exists fx_rates (
  currency     text    not null,
  rate_date    date    not null,
  usd_per_unit numeric(14,6) not null check (usd_per_unit > 0),
  source       text    not null default 'ECB',
  created_at   timestamptz not null default now(),
  primary key (currency, rate_date)
);
comment on table fx_rates is
  'Daily rate of a foreign currency to the dollar (ECB reference rate), used to put a ticket bought in it into dirhams at 3.67 a dollar.';

alter table fx_rates enable row level security;
drop policy if exists fx_rates_read on fx_rates;
create policy fx_rates_read on fx_rates for select to authenticated using (public.has_access());
drop policy if exists fx_rates_write on fx_rates;
create policy fx_rates_write on fx_rates for insert to authenticated with check (public.has_access());

alter table tickets alter column fx_rate type numeric(12,6);

create or replace function public.tickets_to_dirhams() returns trigger
language plpgsql as $$
declare
  cur  text := upper(btrim(coalesce(new.currency, '')));
  rate numeric;
begin
  if cur in ('', 'SAR', 'AED') or public.vendor_currency(new.source) is not null then
    return new;
  end if;
  if cur = 'USD' then
    rate := 3.67;
  else
    select round(usd_per_unit * 3.67, 6) into rate from public.fx_rates
     where currency = cur and rate_date <= coalesce(nullif(left(new.date, 10), '')::date, current_date)
     order by rate_date desc limit 1;
    if rate is null then
      raise exception 'No % rate on or before % to put ticket % into dirhams', cur, new.date, new.ticket_no;
    end if;
  end if;
  new.original_currency := cur;
  new.original_amount   := new.amount;
  new.fx_rate           := rate;
  new.amount     := round(new.amount * rate, 2);
  new.total_doc  := round(new.total_doc * rate, 2);
  new.commission := round(new.commission * rate, 2);
  new.currency   := 'AED';
  return new;
end
$$;

drop trigger if exists tickets_to_dirhams on public.tickets;
create trigger tickets_to_dirhams before insert or update of currency on public.tickets
  for each row execute function public.tickets_to_dirhams();
