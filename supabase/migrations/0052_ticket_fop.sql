-- 0052 how a ticket was paid: BSP's form of payment.
--
-- The user, 30 Nov 2026: IATA's balance must read as BSP's own "Cash
-- transactions" screen - the Remittance Holding Capacity (AED 740,000) less
-- what is sold and not yet remitted. Only CASH sales are remitted to IATA; a
-- sale on the company's card (FP CC) is collected by the card and never uses
-- the capacity, though it still costs its fare on its request.
--
-- The sales report (TJQ) states it in its FP column and the BSP invoice in its
-- FOP column. Null: no report has said yet - counted as cash, as before.

alter table public.tickets add column if not exists fop text;

comment on column public.tickets.fop is
  'Form of payment from BSP: CA cash (remitted to IATA), CC the company card (never collected by IATA). Null: not stated.';
