-- Multiple occasions per product.
--
-- `products.occasion` has always been a single text column, so a saree that is
-- really "Wedding AND Reception AND Festive" could only be filed under one label
-- and was invisible under the others. This adds `occasions text[]` as the source
-- of truth and keeps the old single column as a trigger-maintained PRIMARY, so:
--
--   • buyer discovery (filters, occasion landing pages, tile counts) matches the
--     ARRAY — a piece shows up under every occasion it carries;
--   • anything still reading the single `occasion` column (the SEO canonical,
--     older queries) keeps working, seeing occasions[1].
--
-- The trigger syncs both directions, so a writer that sets EITHER side ends up
-- consistent: set `occasions` and `occasion` becomes its first element; set only
-- `occasion` (a legacy insert) and `occasions` becomes the one-element array.
--
-- ⚠ Ships WITH its code, not inert-until-applied: the buyer browse query
-- (src/data/products.ts, src/data/feed.ts) reads `occasions` via `.overlaps`, so
-- apply this when that code deploys. Idempotent — safe to re-run in the SQL editor.

alter table products add column if not exists occasions text[] not null default '{}';

-- Backfill existing single-occasion rows into the array (only where the array is
-- still empty, so a re-run never clobbers edited data).
update products
   set occasions = array[occasion]
 where coalesce(occasion, '') <> ''
   and occasions = '{}';

-- GIN index backs the `.overlaps('occasions', …)` buyer filter.
create index if not exists idx_products_occasions on products using gin (occasions);

-- Keep the array and the single primary column consistent on every write.
create or replace function products_sync_occasions()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.occasions is null then
    new.occasions := '{}';
  end if;

  if array_length(new.occasions, 1) >= 1 then
    -- The array is authoritative: the primary is simply its first element.
    new.occasion := new.occasions[1];
  elsif coalesce(new.occasion, '') <> '' then
    -- A legacy write that only set the single column: mirror it into the array
    -- so array-based discovery still finds the piece.
    new.occasions := array[new.occasion];
  end if;

  return new;
end $$;

drop trigger if exists products_sync_occasions on products;
create trigger products_sync_occasions
  before insert or update on products
  for each row execute function products_sync_occasions();

-- `products` is granted SELECT to anon/authenticated at the TABLE level, so the
-- new column is already readable — no column grant needed (unlike `boutiques`,
-- which has column-level grants).
