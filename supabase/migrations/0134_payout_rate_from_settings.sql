-- 0134 — the payout settlement rate comes from the admin box, not a hardcoded 10%
--
-- WHAT WAS WRONG
-- The admin console's "Platform commission" (platform_settings.commission_pct,
-- currently 6%) drove every seller-facing page and the revenue line of the daily
-- report, but the money that actually left the bank was netted at a flat 10%,
-- hardcoded in two places: `v_rate` in settle_boutique_payout() and `v_payout_rate`
-- in daily_digest(). A seller was promised a 6% all-in fee on /sell and paid
-- goods − 10%. Editing the admin box changed the promise and the reports but never
-- the payout. See src/data/payouts.ts (PAYOUT_RATE, now removed).
--
-- WHAT THIS DOES
-- Makes platform_settings.commission_pct the single source of truth for the
-- settlement too. Both functions now read it instead of the 0.10 literal; the
-- client (src/data/payouts.ts, PayoutStatement, admin Payments, seller OrderDetail)
-- and the payout-advice edge function already read it as of this change. So the
-- admin box now moves the money: set it to 6 and sellers are netted at 6%.
--
-- This REVERSES the "WHY 10% AND NOT commission_pct" note in 0101 — on purpose.
-- That note kept the digest's payout line hardcoded so it would agree with the
-- hardcoded settlement; now the settlement itself follows the setting, so the
-- digest follows it too and they still agree. The digest's `money.commission`
-- (revenue) and its payout line now read the same rate — still separate lines,
-- same number.
--
-- FALLBACK
-- If platform_settings is unreadable (no row), both fall back to 10, never to 0 —
-- a 0 rate would pay a seller 100% of goods. Matches payoutRate() on the client.
--
-- SOURCE OF THE BODIES
-- settle_boutique_payout() is reproduced VERBATIM from the live definition
-- (pg_get_functiondef, 2026-12-02) — the 0123 version, carrying 0120's seller-funded
-- free-delivery netting and 0123's reverse-pickup freight. daily_digest() is the
-- live 0101 body (nothing superseded it). Only the rate line changed in each; every
-- other line is the live body untouched, so this reverts no later edit.
--
-- HISTORICAL PAYOUTS ARE UNTOUCHED
-- Only new settlements net at the new rate. Payout rows already written keep their
-- stored gross/commission/amount, and the statement screens derive each old
-- payout's rate from its own row — an existing 10% payout still reads 10% and still
-- reconciles. This migration changes no past data.
--
-- Idempotent: create or replace only.

-- ── settle_boutique_payout: the actual money ────────────────────────────────
create or replace function public.settle_boutique_payout(p_boutique_id uuid, p_note text default null::text)
returns payouts
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  -- 0134: the platform fee is the admin-editable commission_pct, no longer a
  -- hardcoded 0.10. A plain variable (not constant) so it can be loaded from the
  -- settings row below, the same way daily_digest() reads it.
  v_rate numeric;
  v_payout payouts;
  v_ids uuid[];
  v_count int := 0;
  v_prepaid_goods numeric := 0;
  v_prepaid_commission numeric := 0;
  v_prepaid_fees numeric := 0;
  v_cod_commission numeric := 0;
  v_cod_fees numeric := 0;
  v_cod_platform_discount numeric := 0;
  v_prepaid_delivery_funding numeric := 0;  -- 0120: seller-funded free delivery
  v_return_freight numeric := 0;            -- 0123: reverse-pickup cost to net out
  v_return_ids uuid[] := '{}';              -- 0123: the return parcels accounted
  v_amount numeric := 0;
  v_undelivered int := 0;
begin
  if not is_admin() then
    raise exception 'payouts: admin only';
  end if;

  -- 0134: fee rate from the admin setting. Fall back to 10% only if the row is
  -- unreadable — never 0, which would pay the seller 100% of goods. Mirrors
  -- payoutRate() in src/data/payouts.ts.
  select coalesce(commission_pct, 10) / 100.0 into v_rate from platform_settings limit 1;
  v_rate := coalesce(v_rate, 0.10);

  select
    coalesce(array_agg(o.id), '{}'::uuid[]),
    count(*)::int,
    coalesce(sum(o.total) filter (where o.payment_method is distinct from 'COD'), 0),
    coalesce(sum(round(o.total * v_rate, 2)) filter (where o.payment_method is distinct from 'COD'), 0),
    coalesce(sum(o.cod_fee + o.shipping_fee) filter (where o.payment_method is distinct from 'COD'), 0),
    coalesce(sum(round(o.total * v_rate, 2)) filter (where o.payment_method = 'COD'), 0),
    coalesce(sum(o.cod_fee + o.shipping_fee) filter (where o.payment_method = 'COD'), 0),
    coalesce(sum(o.platform_discount) filter (where o.payment_method = 'COD'), 0),
    -- 0120: for prepaid orders, the courier cost the seller has to fund because
    -- they gave the buyer free (or below-cost) delivery. greatest(...,0) keeps a
    -- normal order (buyer paid rate + buffer ≥ cost) from ever crediting the seller.
    coalesce(sum(greatest(coalesce(o.quoted_ship_cost, 0) - o.shipping_fee, 0))
             filter (where o.payment_method is distinct from 'COD'), 0)
  into v_ids, v_count, v_prepaid_goods, v_prepaid_commission, v_prepaid_fees,
       v_cod_commission, v_cod_fees, v_cod_platform_discount, v_prepaid_delivery_funding
  from orders o
  where o.boutique_id = p_boutique_id
    and is_settleable(o);

  if v_count = 0 then
    -- Distinguish "nothing owed" from "owed but not delivered yet". Before this,
    -- an admin who could see money on the dashboard got a flat "nothing to
    -- settle" and no way to tell whether the balance was gone or merely held.
    select count(*)::int into v_undelivered
    from orders o
    where o.boutique_id = p_boutique_id
      and o.payout_id is null
      and o.payment_status = 'paid'
      and o.refunded = false
      and o.status not in ('rejected', 'cancelled')
      and coalesce(o.channel, 'online') <> 'offline'
      and (o.status <> 'delivered' or o.delivered_at is null);

    if v_undelivered > 0 then
      raise exception 'payouts: % paid order(s) are not delivered yet — payouts are released only after delivery', v_undelivered;
    end if;
    raise exception 'payouts: nothing to settle for this boutique';
  end if;

  -- 0123: reverse-pickup freight on returns that are back with the shop and not
  -- yet charged to a payout. A fault return is the shop's cost to carry.
  select
    coalesce(sum(rs.freight_charge), 0),
    coalesce(array_agg(rs.id), '{}'::uuid[])
  into v_return_freight, v_return_ids
  from return_shipments rs
  where rs.boutique_id = p_boutique_id
    and rs.status = 'received'
    and rs.payout_id is null
    and rs.freight_charge is not null;

  -- Net payable = prepaid(goods − commission) − cod(commission + fees) + the
  -- platform-funded discount the seller never collected in cash (0053) − the
  -- courier cost on any free-delivery order the seller chose to give (0120) −
  -- the reverse-pickup freight on any return that came back (0123).
  v_amount := (v_prepaid_goods - v_prepaid_commission)
            - (v_cod_commission + v_cod_fees)
            + v_cod_platform_discount
            - v_prepaid_delivery_funding
            - v_return_freight;

  insert into payouts (
    boutique_id, amount, orders_count, gross, commission, fees, cod_adjustment,
    note, created_by, created_by_name
  ) values (
    p_boutique_id,
    round(v_amount, 2),
    v_count,
    round(v_prepaid_goods, 2),
    round(v_prepaid_commission + v_cod_commission, 2),
    -- `fees` reports delivery the platform collected; the seller-funded free-delivery
    -- cost and the return freight are deductions from the seller, so they are added
    -- into the fees line too so the statement reconciles against `amount`.
    round(v_prepaid_fees + v_cod_fees + v_prepaid_delivery_funding + v_return_freight, 2),
    round(v_cod_commission + v_cod_fees - v_cod_platform_discount, 2),
    nullif(btrim(coalesce(p_note, '')), ''),
    auth.uid(),
    coalesce((select full_name from profiles where id = auth.uid()), 'Admin')
  )
  returning * into v_payout;

  update orders set payout_id = v_payout.id where id = any(v_ids);
  -- Stamp the return parcels so their freight is never deducted a second time.
  if array_length(v_return_ids, 1) is not null then
    update return_shipments set payout_id = v_payout.id where id = any(v_return_ids);
  end if;

  return v_payout;
end $function$;

revoke all on function public.settle_boutique_payout(uuid, text) from public, anon;
grant execute on function public.settle_boutique_payout(uuid, text) to authenticated;

-- ── daily_digest: the 07:00 report's payout line, same rate as the settlement ─
-- Live 0101 body, reproduced verbatim except v_payout_rate, which now follows
-- commission_pct instead of the 0.10 literal (see header).
create or replace function public.daily_digest(p_token text)
returns jsonb
language plpgsql
security definer
stable
set search_path = public, extensions
as $fn$
declare
  v_day_start  timestamptz;
  v_day_end    timestamptz;
  v_prev_start timestamptz;
  v_week_start timestamptz;
  v_today      timestamptz;
  v_pct        numeric;
  v_result     jsonb;

  -- Optional tables, probed below. NULL means "this migration is not applied
  -- here", which the template renders as "—" rather than as a zero.
  v_wa_queued   int := null;
  v_wa_failed   int := null;
  v_returns     int := null;
  v_refunds_due int := null;
  v_ads_live    int := null;
  v_ads_pending int := null;

  -- 0134: the settlement rate, now following settle_boutique_payout() which follows
  -- platform_settings.commission_pct. Set from v_pct in the body (reverses 0101's
  -- deliberate hardcode — the payout is no longer hardcoded either).
  v_payout_rate numeric := 0.10;
  -- The published payout promise. Falls back to 8 exactly as the console does
  -- when settings are unreadable, so an outage cannot mark every seller late.
  v_sla_hours   int := 8;
begin
  if not public.report_token_ok(p_token) then
    raise exception 'invalid report token';
  end if;

  v_day_start  := date_trunc('day', (now() at time zone 'Asia/Kolkata') - interval '1 day')
                  at time zone 'Asia/Kolkata';
  v_day_end    := v_day_start + interval '1 day';
  v_prev_start := v_day_start - interval '1 day';
  v_week_start := v_day_start - interval '6 days';   -- 7 days inclusive of yesterday
  v_today      := v_day_end;                          -- IST midnight that just passed

  select coalesce(commission_pct, 10) into v_pct from public.platform_settings limit 1;
  v_pct := coalesce(v_pct, 10);

  select coalesce(payout_sla_hours, 8) into v_sla_hours from public.platform_settings limit 1;
  v_sla_hours := coalesce(v_sla_hours, 8);

  -- 0134: payout line nets at the same rate the settlement does.
  v_payout_rate := v_pct / 100.0;

  -- WhatsApp outbox (0090). A backlog here means buyers stopped getting order
  -- updates — invisible everywhere else in the platform.
  if to_regclass('public.whatsapp_outbox') is not null then
    execute $q$select count(*) filter (where status = 'queued'),
                    count(*) filter (where status = 'failed' and created_at >= now() - interval '48 hours')
             from public.whatsapp_outbox$q$
      into v_wa_queued, v_wa_failed;
  end if;

  -- Returns (0074).
  if to_regclass('public.return_requests') is not null then
    execute $q$select count(*) filter (where status = 'requested'),
                    count(*) filter (where status = 'approved')
             from public.return_requests$q$
      into v_returns, v_refunds_due;
  end if;

  -- Ads (0032).
  if to_regclass('public.ad_campaigns') is not null then
    execute $q$select count(*) filter (where status = 'live'),
                    count(*) filter (where status = 'pending_review')
             from public.ad_campaigns$q$
      into v_ads_live, v_ads_pending;
  end if;

  with live as (
    select o.* from public.orders o
    where o.created_at >= v_day_start and o.created_at < v_day_end
      and o.status <> 'rejected'
  ),
  prev as (
    select o.* from public.orders o
    where o.created_at >= v_prev_start and o.created_at < v_day_start
      and o.status <> 'rejected'
  ),
  items as (
    select oi.* from public.order_items oi
    where oi.order_id in (select id from live)
  ),
  goods as (select coalesce(sum(price * qty), 0) as value from items),

  -- Seven consecutive IST days ending yesterday. Days with no trading still
  -- appear, as a zero — a gap in the series would misread as missing data.
  span as (
    select generate_series(v_week_start, v_day_start, interval '1 day') as d
  ),
  trend as (
    select jsonb_agg(jsonb_build_object(
             'date',   to_char(s.d at time zone 'Asia/Kolkata', 'DD Mon'),
             'orders', coalesce(t.n, 0),
             'gmv',    coalesce(t.gmv, 0)
           ) order by s.d) as rows
    from span s
    left join lateral (
      select count(*) as n, coalesce(sum(o.total), 0) as gmv
      from public.orders o
      where o.status <> 'rejected'
        and o.created_at >= s.d and o.created_at < s.d + interval '1 day'
    ) t on true
  ),

  by_boutique as (
    select jsonb_agg(x order by x_gmv desc) as rows
    from (
      select jsonb_build_object('name', b.name, 'orders', count(*), 'gmv', sum(l.total)) as x,
             sum(l.total) as x_gmv
      from live l join public.boutiques b on b.id = l.boutique_id
      group by b.name
      order by sum(l.total) desc
      limit 5
    ) q
  ),
  by_product as (
    select jsonb_agg(x order by x_qty desc) as rows
    from (
      select jsonb_build_object('title', i.title, 'qty', sum(i.qty),
                                'revenue', sum(i.price * i.qty)) as x,
             sum(i.qty) as x_qty
      from items i
      group by i.title
      order by sum(i.qty) desc
      limit 5
    ) q
  ),

  -- ── What is actually owed to sellers, right now ─────────────────────────
  -- One definition of payable for the console, the settlement and this email:
  -- is_settleable() (0078a). Anything else here would be a fourth opinion.
  settleable as (
    select o.boutique_id, o.total, o.delivered_at
    from public.orders o
    where is_settleable(o)
  ),
  -- Per boutique, because that is the unit an admin settles in: the clock runs
  -- from a boutique's OLDEST delivered order, and a boutique either has a bank
  -- account or it does not.
  payout_sellers as (
    select s.boutique_id,
           count(*)                                          as order_count,
           round(sum(s.total) - sum(round(s.total * v_payout_rate, 2)), 2) as net,
           min(s.delivered_at)                               as oldest_delivered_at,
           -- Both halves or neither: MangaiMart settles by bank transfer, so an
           -- account number without an IFSC cannot be paid. Same test as
           -- `hasBank` in src/data/payouts.ts.
           nullif(btrim(coalesce(b.bank_account_number, '')), '') is not null
             and nullif(btrim(coalesce(b.bank_ifsc, '')), '') is not null as has_bank,
           coalesce(b.name, 'Unknown boutique')              as name
    from settleable s
    -- Left join: a settleable order whose boutique row has gone missing is
    -- still money owed, and must not silently vanish from the total.
    left join public.boutiques b on b.id = s.boutique_id
    group by s.boutique_id, b.bank_account_number, b.bank_ifsc, b.name
  ),
  payout_overdue as (
    select * from payout_sellers
    where net > 0
      and oldest_delivered_at + make_interval(hours => v_sla_hours) < now()
  ),
  payout_blocked as (
    select * from payout_sellers where net > 0 and not has_bank
  )

  select jsonb_build_object(
    'day', to_char(v_day_start at time zone 'Asia/Kolkata', 'Dy DD Mon YYYY'),
    'generatedAt', to_char(now() at time zone 'Asia/Kolkata', 'DD Mon YYYY HH24:MI') || ' IST',

    'orders', jsonb_build_object(
      'count',     (select count(*) from live),
      'prevCount', (select count(*) from prev),
      'cancelled', (select count(*) from public.orders
                    where created_at >= v_day_start and created_at < v_day_end
                      and status = 'rejected'),
      'offline',   (select count(*) from live where channel = 'offline'),
      'units',     (select coalesce(sum(qty), 0) from items)
    ),

    'money', jsonb_build_object(
      'gmv',              (select coalesce(sum(total), 0) from live),
      'prevGmv',          (select coalesce(sum(total), 0) from prev),
      'goods',            (select value from goods),
      'commissionPct',    v_pct,
      'commission',       round((select value from goods) * v_pct / 100, 2),
      'platformDiscount', (select coalesce(sum(platform_discount), 0) from live),
      'aov',              (select case when count(*) = 0 then 0
                                  else round(sum(total) / count(*), 2) end from live),
      'codCount',         (select count(*) from live where payment_status <> 'paid'),
      'codValue',         (select coalesce(sum(total), 0) from live where payment_status <> 'paid'),
      'prepaidCount',     (select count(*) from live where payment_status = 'paid'),
      'prepaidValue',     (select coalesce(sum(total), 0) from live where payment_status = 'paid')
    ),

    -- Yesterday's orders by where they have reached, not lifetime totals.
    'pipeline', jsonb_build_object(
      'pending',   (select count(*) from live where status = 'pending'),
      'shipped',   (select count(*) from live where status = 'shipped'),
      'delivered', (select count(*) from live where status = 'delivered')
    ),

    'trend',     coalesce((select rows from trend), '[]'::jsonb),
    'boutiques', coalesce((select rows from by_boutique), '[]'::jsonb),
    'products',  coalesce((select rows from by_product), '[]'::jsonb),

    'growth', jsonb_build_object(
      'newBuyers',   (select count(*) from public.profiles
                      where created_at >= v_day_start and created_at < v_day_end
                        and role = 'buyer'),
      'newSellers',  (select count(*) from public.boutiques
                      where created_at >= v_day_start and created_at < v_day_end),
      'newProducts', (select count(*) from public.products
                      where created_at >= v_day_start and created_at < v_day_end),
      'newReviews',  (select count(*) from public.reviews
                      where created_at >= v_day_start and created_at < v_day_end)
    ),

    -- ── NEW: is the platform working right now ──────────────────────────────
    -- Everything here is "as of this moment", not "yesterday". The report is
    -- read first thing in the morning and the first question it has to answer
    -- is whether anything is broken, not what happened while everyone slept.
    'status', jsonb_build_object(
      'maintenanceMode',  (select coalesce(maintenance_mode, false)
                           from public.platform_settings limit 1),
      'ordersToday',      (select count(*) from public.orders
                           where created_at >= v_today and status <> 'rejected'),
      'lastOrderAt',      (select to_char(max(created_at) at time zone 'Asia/Kolkata',
                                          'DD Mon HH24:MI') from public.orders),
      'hoursSinceOrder',  (select case when max(created_at) is null then null
                             else round(extract(epoch from (now() - max(created_at))) / 3600)
                           end from public.orders),
      -- A paid order nobody has moved in three days. The buyer has been charged
      -- and is waiting; this is the most expensive thing on the page.
      'stuckOrders',      (select count(*) from public.orders
                           where status = 'pending'
                             and payment_status = 'paid'
                             and created_at < now() - interval '3 days'),
      -- Should be zero since 0085 withdrew cash on delivery. A non-zero number
      -- means an order was written without payment, which is a defect, not a sale.
      'unpaidOrders',     (select count(*) from public.orders
                           where payment_status <> 'paid'
                             and status <> 'rejected'
                             and created_at >= now() - interval '7 days'),
      'waQueued',         v_wa_queued,
      'waFailed',         v_wa_failed
    ),

    -- ── NEW: the size and shape of the marketplace ─────────────────────────
    'catalogue', jsonb_build_object(
      'liveProducts',    (select count(*) from public.products p
                          where coalesce(p.status, 'active') = 'active'
                            and p.deleted_at is null
                            and exists (select 1 from public.boutiques b
                                        where b.id = p.boutique_id and b.status = 'approved')),
      'outOfStock',      (select count(*) from public.products
                          where stock = 0 and deleted_at is null
                            and coalesce(status, 'active') = 'active'),
      'lowStock',        (select count(*) from public.products
                          where stock > 0 and stock <= 3 and deleted_at is null
                            and coalesce(status, 'active') = 'active'),
      'hiddenProducts',  (select count(*) from public.products
                          where coalesce(status, 'active') in ('hidden', 'rejected')
                            and deleted_at is null),
      'boutiquesLive',   (select count(*) from public.boutiques where status = 'approved'),
      'boutiquesPending',(select count(*) from public.boutiques where status = 'pending'),
      'buyers',          (select count(*) from public.profiles
                          where role = 'buyer' and deleted_at is null),
      'adsLive',         v_ads_live
    ),

    'actions', jsonb_build_object(
      'boutiquesPending', (select count(*) from public.boutiques where status = 'pending'),
      'boutiqueNames',    (select coalesce(jsonb_agg(name), '[]'::jsonb)
                           from (select name from public.boutiques
                                 where status = 'pending' order by created_at limit 5) b),
      'adsPending',       coalesce(v_ads_pending, 0),
      'productsPending',  (select count(*) from public.products
                           where coalesce(status, 'active') = 'pending' and deleted_at is null),
      'returnsPending',   coalesce(v_returns, 0),
      'refundsDue',       coalesce(v_refunds_due, 0),
      -- Settleable orders only, netted at the payout rate: the same ₹ the
      -- Payouts console offers to transfer. See the header.
      'payoutsDueCount',      (select coalesce(sum(order_count), 0) from payout_sellers where net > 0),
      'payoutsDueValue',      (select coalesce(sum(net), 0) from payout_sellers where net > 0),
      -- Past the published 8-hour promise.
      'payoutsOverdueSellers',(select count(*) from payout_overdue),
      'payoutsOverdueValue',  (select coalesce(sum(net), 0) from payout_overdue),
      'payoutsOverdueNames',  (select coalesce(jsonb_agg(name order by oldest_delivered_at), '[]'::jsonb)
                               from (select name, oldest_delivered_at from payout_overdue
                                     order by oldest_delivered_at limit 5) o),
      -- Owed, but there is nowhere to send it.
      'payoutsBlockedSellers',(select count(*) from payout_blocked),
      'payoutsBlockedValue',  (select coalesce(sum(net), 0) from payout_blocked),
      'payoutsBlockedNames',  (select coalesce(jsonb_agg(name order by net desc), '[]'::jsonb)
                               from (select name, net from payout_blocked
                                     order by net desc limit 5) o),
      -- Stock that is costing sales right now: a live listing nobody can buy.
      'outOfStock',       (select count(*) from public.products where stock = 0),
      'lowStock',         (select count(*) from public.products where stock > 0 and stock <= 3)
    )
  ) into v_result;

  return v_result;
end;
$fn$;

grant execute on function public.daily_digest(text) to anon, authenticated;

comment on function public.daily_digest(text) is
  'Everything the 07:00 admin report renders, as one jsonb. Payout figures mirror the admin Payouts console exactly: is_settleable() (0078a) decides which orders count, and the value is net of the settlement rate (platform_settings.commission_pct, migration 0134) — never gross.';
