-- 0054 website_riyals_to_dirhams: a riyal purchase on an airline's site goes in as dirhams.
--
-- The user (20 Dec 2026) keeps Airline Website in dirhams, riyal purchases
-- included, at the 1.02 riyals to the dirham the app adds them up at (a riyal
-- = 0.980392 dirhams). 0053 left riyals alone as a home currency; a riyal
-- vendor's ticket (NSA, Ibtekar...) still does - only Airline Website moves.

create or replace function public.tickets_to_dirhams() returns trigger
language plpgsql as $$
declare
  cur  text := upper(btrim(coalesce(new.currency, '')));
  rate numeric;
begin
  if cur = 'SAR' and lower(btrim(coalesce(new.source, ''))) = 'airline website' then
    rate := round(1 / 1.02, 6);
  elsif cur in ('', 'SAR', 'AED') or public.vendor_currency(new.source) is not null then
    return new;
  elsif cur = 'USD' then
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
