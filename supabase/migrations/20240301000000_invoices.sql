create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null,
  total integer not null
);
