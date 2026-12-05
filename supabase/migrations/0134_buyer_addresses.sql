-- 0134 — Buyer address book (multiple saved delivery addresses)
--
-- WHAT THIS ADDS
-- Until now a buyer had exactly ONE delivery address: the single `profiles`
-- row (name, phone, city, address, pincode — migrations 0005/0039) mirrored into
-- the `agx:buyer-details` localStorage copy. A returning buyer could only ever
-- re-use that one line, and shipping to a second place (parents' house, office)
-- meant overwriting it.
--
-- This table gives a signed-in buyer a Flipkart-style address BOOK: as many saved
-- addresses as they like, each with its own recipient name + phone, a Home/Work/
-- Other label, and one marked as the default. The buyer app keeps a localStorage
-- mirror (`agx:buyer-addresses`, src/lib/addressBook.ts) so a GUEST gets the same
-- book on their device, and syncs it up here on sign-in (src/data/buyerAddresses.ts)
-- so it survives a new device or a cleared browser — exactly the pattern the
-- single address already follows.
--
-- The single `profiles.address`/`city`/`pincode` columns are KEPT and still carry
-- the last-used address: checkout writes the chosen address through to them as
-- before (see ShopContext settleOrder), so order placement, the server pricing in
-- api/place-order.js and the cross-device sync in src/lib/accountSync.ts are all
-- untouched. This table is additive — nothing reads it on the order path.
--
-- Idempotent: safe to re-run in the Supabase SQL editor. No dependency beyond a
-- standard `is_admin()` (never revoked from anon — CLAUDE.md rule 7) and the
-- `handle_updated_at`-style touch trigger defined locally below.

-- ── 1) The table ────────────────────────────────────────────────────────────
create table if not exists buyer_addresses (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references auth.users(id) on delete cascade,
  -- 'Home' | 'Work' | 'Other'. Free text (the app caps the choices) so a future
  -- label needs no migration; never null — the app always sends one.
  label          text not null default 'Home',
  recipient_name text not null,
  phone          text not null,
  -- The one joined address line (door, street, landmark), the same shape
  -- `profiles.address` and the courier payload use. The door/street split in the
  -- form is for GUIDED ENTRY only and is not stored apart (shiprocketAddress.ts).
  address        text not null,
  city           text not null,
  pincode        text not null,
  is_default     boolean not null default false,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

comment on table buyer_addresses is
  'A signed-in buyer''s saved delivery addresses (migration 0134). Mirrored to '
  'localStorage for guests and synced up on sign-in. Additive: the order path '
  'still reads the single profiles.address, written through at checkout.';

create index if not exists buyer_addresses_user_idx on buyer_addresses (user_id);

-- At most one default per buyer, enforced in the DB as well as the app. Partial
-- unique index: only the `true` rows are constrained, so any number of non-default
-- rows coexist. The trigger below clears the previous default before this bites.
create unique index if not exists buyer_addresses_one_default_idx
  on buyer_addresses (user_id) where is_default;

-- ── 2) Keep a single default per buyer ──────────────────────────────────────
-- When a row is written as the default, demote every other row for that buyer in
-- the same statement, so the partial unique index above never collides and the
-- app can "set default" without first clearing the old one. A brand-new table and
-- function, so there is no earlier definition to preserve (CLAUDE.md rule 1).
create or replace function buyer_addresses_single_default()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.is_default then
    update buyer_addresses
       set is_default = false
     where user_id = new.user_id
       and id <> new.id
       and is_default;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_buyer_addresses_single_default on buyer_addresses;
create trigger trg_buyer_addresses_single_default
  before insert or update on buyer_addresses
  for each row execute function buyer_addresses_single_default();

-- ── 3) RLS — the owner, and only the owner (plus admin read) ────────────────
alter table buyer_addresses enable row level security;

-- Owner CRUD. TO AUTHENTICATED, never anon: a guest's book lives only in their
-- browser, so anon has no business reading or writing this table at all.
drop policy if exists "buyer_addresses: owner all" on buyer_addresses;
create policy "buyer_addresses: owner all" on buyer_addresses
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- Admin read, for the customer-detail drawer. is_admin() is the helper that is
-- never revoked from anon (CLAUDE.md rule 7), so this is safe; scoped to
-- authenticated regardless since no anonymous caller is ever an admin.
drop policy if exists "buyer_addresses: admin read" on buyer_addresses;
create policy "buyer_addresses: admin read" on buyer_addresses
  for select to authenticated
  using (is_admin());
