-- 0130 — Secret (shareable) coupons
--
-- THE GAP THIS CLOSES
-- Every active, unexpired coupon is public: `coupons: public read active` (0036)
-- returns the whole live set to `anon`, the buyer app loads it with
-- `fetchActiveCoupons`, and /coupons lists every one of them. There is no way to
-- make a code that a seller (or admin) can hand to specific people — a friends-&-
-- family code, an influencer code, a quiet apology discount — without it showing
-- up in that public offers list for everyone.
--
-- WHAT THIS ADDS
-- A `hidden` flag on a coupon. A hidden coupon is NOT browsable: it is removed
-- from the public read, so it never reaches the buyer's device in bulk and cannot
-- be found by inspecting the page. It still works the moment someone types the
-- exact code — the buyer app resolves a typed code the public list didn't contain
-- through `resolve_coupon_code()` below, and checkout prices it exactly as any
-- other code (api/place-order.js reads the row with the service role, which
-- bypasses RLS, so the server path needs no change at all).
--
-- So "hidden" here means genuinely secret, not merely hidden in the UI: the only
-- way to obtain a hidden code is to be given it. Admin platform coupons and
-- seller boutique coupons can both be hidden — the flag lives on the row and the
-- existing create/manage RLS (0036) already decides who may set it.
--
-- NOT a referral program: sharing earns the sharer nothing. It is one code that
-- works for whoever holds it, bounded by the same expiry and redemption cap
-- (0049) as any coupon.
--
-- Idempotent: re-runnable in the Supabase SQL editor. Requires 0036 (coupons),
-- 0058 (the column-level grants this extends).

-- ── 1) The flag ─────────────────────────────────────────────────────────────
alter table coupons add column if not exists hidden boolean not null default false;

comment on column coupons.hidden is
  'When true, the coupon is SECRET (migration 0130): excluded from the public '
  'read, so it never appears in the buyer offers list and must be shared by code. '
  'It still redeems normally when the exact code is entered. NULL-free, defaults '
  'false so every existing coupon stays public.';

-- The buyer app selects `hidden` as part of its buyer-safe column set (so the
-- console can show a "Secret" badge), so the 0058-style column grant must include
-- it. Hidden rows are still filtered out for anon by the RLS policy below — the
-- grant only lets the column be named; the policy decides which rows come back.
grant select (hidden) on coupons to anon, authenticated;

-- ── 2) Keep hidden coupons out of the public browse read ────────────────────
-- Replaces 0036's "coupons: public read active". Same intent — anyone may read a
-- live offer to list it — with one added clause: a hidden row is not an offer to
-- browse, so it is excluded here. The admin ("coupons: admin all") and seller
-- ("coupons: seller manage own") policies from 0036 are FOR ALL and untouched, so
-- an admin still sees every coupon and a seller still sees their own, hidden or
-- not, in their consoles. No TO clause (so TO PUBLIC, matching 0036); the policy
-- calls no helper function, so it is safe for anon (CLAUDE.md rule 7).
drop policy if exists "coupons: public read active" on coupons;
do $$ begin
  create policy "coupons: public read active" on coupons for select using (
    active and expires_at >= current_date and not hidden
  );
exception when duplicate_object then null; end $$;

-- ── 3) Resolve ONE code, hidden or not, by exact match ──────────────────────
-- This is what makes a hidden code usable without ever publishing it. The buyer
-- app calls it only when a typed code is not in the public list it already
-- loaded; it returns at most one row (code is unique on upper(code)), and only an
-- active, unexpired one — an expired or deactivated secret code resolves to
-- nothing, exactly like a public one.
--
-- SECURITY DEFINER so it can see hidden rows the caller's RLS hides, but it hands
-- back only the SAME buyer-safe columns 0058 settled on — never created_by,
-- usage_limit or used_count (so a secret code cannot be used to read how close a
-- rationed offer is to its cap). The redemption cap is still enforced at
-- checkout by redeem_coupon (0049); this is only a pricing lookup.
--
-- It reveals a coupon only to someone who already knows its exact code, which is
-- the same bar as typing it at checkout — it enables no enumeration a determined
-- guesser did not already have against place-order.
create or replace function resolve_coupon_code(p_code text)
returns table (
  id           uuid,
  code         text,
  boutique_id  uuid,
  type         text,
  off          numeric,
  min_subtotal numeric,
  max_discount numeric,
  description  text,
  expires_at   date,
  active       boolean,
  hidden       boolean,
  created_at   timestamptz,
  updated_at   timestamptz
)
language sql
security definer
stable
set search_path = public
as $$
  select c.id, c.code, c.boutique_id, c.type, c.off, c.min_subtotal, c.max_discount,
         c.description, c.expires_at, c.active, c.hidden, c.created_at, c.updated_at
    from coupons c
   where upper(c.code) = upper(btrim(p_code))
     and c.active
     and c.expires_at >= current_date
   limit 1;
$$;

revoke all on function resolve_coupon_code(text) from public;
grant execute on function resolve_coupon_code(text) to anon, authenticated;

comment on function resolve_coupon_code(text) is
  'Resolves one coupon by exact (case-insensitive) code, active and unexpired, '
  'hidden or not — the lookup the buyer app uses to apply a shared SECRET code '
  'that the public offers read (migration 0130) deliberately withholds. Returns '
  'only buyer-safe columns; never the operator columns from 0058. anon + '
  'authenticated.';
