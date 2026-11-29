-- ═══════════════════════════════════════════════════════════════════════════════
-- 0133 — Weekly seller EMAIL report (online + offline sales), the data half
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- A once-a-week email digest for each boutique: last Mon–Sun, both sales channels
-- (online prepaid + offline walk-in), top products, estimated earnings, payouts,
-- and anything still awaiting action. This file is the DATA half — one sweep RPC
-- that aggregates per shop and CLAIMS each one so a re-run can't double-send. The
-- SENDING half is the `seller-weekly-report` Edge Function (Resend), because SQL
-- cannot send email — the same split as order-acceptance-reminder (0129) and
-- daily-report.
--
-- RELATION TO 0132's seller_weekly_summary (WhatsApp)
--   Deliberately kept side by side. The WhatsApp summary is the one-line nudge;
--   this email is the full breakdown. BOTH read the SAME previous Mon–Sun window
--   (`date_trunc('week', now() - interval '7 days')`), so their headline numbers
--   always agree. If one is rescheduled, keep that window identical.
--
-- ONLINE vs OFFLINE
--   `orders.channel` is 'online' (app checkout, prepaid via Razorpay) or 'offline'
--   (a walk-in bill written by create_offline_sale). One table, one filter — that
--   is what makes "offline and online sales" a single query.
--
-- EARNINGS ARE AN ESTIMATE, AND SAID SO
--   Commission is platform-wide (`platform_settings.commission_pct`; there is no
--   per-boutique override — CLAUDE.md rule 3). Estimated earnings = gross ×
--   (1 − commission%). It does not model delivery, markup or the payout hold, so
--   the email labels it an estimate and points at the console for the exact figure.
--
-- Requires: orders(channel, payment_method, total, status, payment_status),
-- order_items(order_id, title, qty, price), boutiques(email), payouts,
-- platform_settings(commission_pct). Idempotent and re-runnable.

-- ── 1) The claim ledger ──────────────────────────────────────────────────────
--
-- One row per (boutique, week) the moment we decide to email it. The unique PK is
-- the whole guarantee that a double cron run, a manual fire, or two callers racing
-- cannot send a shop two copies of the same week.
create table if not exists seller_weekly_report_log (
  boutique_id uuid not null references boutiques(id) on delete cascade,
  week_start  date not null,
  sent_at     timestamptz not null default now(),
  primary key (boutique_id, week_start)
);

alter table seller_weekly_report_log enable row level security;
-- No policies: reached only by the SECURITY DEFINER sweep and the service role.
-- RLS on with no policy denies the anon/authenticated keys outright.

comment on table seller_weekly_report_log is
  'One row per boutique per week once its weekly email is claimed. The PK makes the send exactly-once; report_seller_weekly() inserts here as it reads.';

-- ── 2) The sweep ─────────────────────────────────────────────────────────────
--
-- Returns one row per boutique that (a) had >=1 paid order last week and (b) has
-- an email on file — claiming each as it goes. The Edge Function renders `payload`
-- into the email. Everything the template needs is in that jsonb, so the function
-- carries no business logic.
--
-- CLAIM-ON-READ, like order-acceptance-reminder: the insert into the ledger is
-- what makes it once-only, and it happens here, not after the email lands. A
-- Resend failure therefore costs that shop ONE week's email, never a duplicate.
-- Acceptable for a digest; stated so nobody later "fixes" it into a re-send loop.
create or replace function report_seller_weekly()
returns table (
  boutique_id   uuid,
  boutique_name text,
  email         text,
  payload       jsonb
)
language plpgsql
security definer
set search_path = public
as $$
-- RETURNS TABLE names (boutique_id, …) are OUT variables that would otherwise
-- collide with the identically named table columns used throughout the body;
-- resolve every ambiguous reference to the COLUMN, which is always the intent.
#variable_conflict use_column
declare
  v_week_start date := (date_trunc('week', now() - interval '7 days'))::date;        -- Monday
  v_prev_start date := (date_trunc('week', now() - interval '7 days'))::date - 7;
  v_commission numeric := coalesce((select commission_pct from platform_settings where id = 1), 0);
begin
  return query
  with wk as (
    -- Last week's sellable orders.
    select o.id, o.boutique_id, o.channel, o.payment_method, coalesce(o.total, 0) as total
      from orders o
     where o.created_at >= v_week_start
       and o.created_at <  v_week_start + 7
       and o.payment_status = 'paid'
       and o.status not in ('cancelled', 'rejected')
  ),
  prevwk as (
    -- The week before, for the week-on-week arrow.
    select o.boutique_id, coalesce(sum(o.total), 0) as gross
      from orders o
     where o.created_at >= v_prev_start
       and o.created_at <  v_prev_start + 7
       and o.payment_status = 'paid'
       and o.status not in ('cancelled', 'rejected')
     group by o.boutique_id
  ),
  agg as (
    select boutique_id,
           count(*)                                                    as orders_total,
           sum(total)                                                  as gross_total,
           count(*) filter (where channel = 'online')                  as online_orders,
           coalesce(sum(total) filter (where channel = 'online'), 0)   as online_gross,
           count(*) filter (where channel = 'offline')                 as offline_orders,
           coalesce(sum(total) filter (where channel = 'offline'), 0)  as offline_gross
      from wk
     group by boutique_id
  ),
  methods as (
    -- Offline payment-method split, as { "Cash": 3, "UPI": 1 }.
    select boutique_id, jsonb_object_agg(pm, cnt) as methods
      from (
        select boutique_id, coalesce(nullif(btrim(payment_method), ''), 'Other') as pm, count(*) as cnt
          from wk
         where channel = 'offline'
         group by boutique_id, coalesce(nullif(btrim(payment_method), ''), 'Other')
      ) s
     group by boutique_id
  ),
  tops as (
    -- Top 5 products by units sold last week.
    select boutique_id, jsonb_agg(item order by units desc) as top_products
      from (
        select w.boutique_id,
               oi.title,
               sum(oi.qty)                     as units,
               round(sum(oi.qty * oi.price))   as value,
               jsonb_build_object('title', oi.title,
                                  'units', sum(oi.qty),
                                  'value', round(sum(oi.qty * oi.price))) as item,
               row_number() over (partition by w.boutique_id order by sum(oi.qty) desc) as rn
          from wk w
          join order_items oi on oi.order_id = w.id
         group by w.boutique_id, oi.title
      ) t
     where rn <= 5
     group by boutique_id
  ),
  fulfil as (
    -- CURRENT open orders needing action (not week-bound) — a gentle nudge.
    select o.boutique_id,
           count(*) filter (where o.status = 'pending')  as awaiting_accept,
           count(*) filter (where o.status = 'accepted') as awaiting_dispatch
      from orders o
     where o.payment_status = 'paid'
       and o.status in ('pending', 'accepted')
     group by o.boutique_id
  ),
  paidwk as (
    -- Payouts settled to the shop during last week.
    select p.boutique_id, coalesce(sum(p.amount), 0) as paid_amount
      from payouts p
     where p.created_at >= v_week_start
       and p.created_at <  v_week_start + 7
     group by p.boutique_id
  ),
  claim as (
    -- Claim every emailable shop (>=1 order AND an address). The filter lives here
    -- so we never mark a shop "sent" that we had no way to email.
    insert into seller_weekly_report_log (boutique_id, week_start)
    select a.boutique_id, v_week_start
      from agg a
      join boutiques b on b.id = a.boutique_id
     where nullif(btrim(b.email), '') is not null
    on conflict (boutique_id, week_start) do nothing
    returning seller_weekly_report_log.boutique_id
  )
  select b.id, b.name, b.email,
    jsonb_build_object(
      'week_start',        v_week_start,
      'week_end',          v_week_start + 6,
      'commission_pct',    v_commission,
      'orders_total',      a.orders_total,
      'gross_total',       round(a.gross_total),
      'prev_gross',        round(coalesce(pw.gross, 0)),
      'online_orders',     a.online_orders,
      'online_gross',      round(a.online_gross),
      'offline_orders',    a.offline_orders,
      'offline_gross',     round(a.offline_gross),
      'offline_methods',   coalesce(mt.methods, '{}'::jsonb),
      'top_products',      coalesce(tp.top_products, '[]'::jsonb),
      'est_earnings',      round(a.gross_total * (1 - v_commission / 100.0)),
      'paid_this_week',    round(coalesce(pd.paid_amount, 0)),
      'awaiting_accept',   coalesce(f.awaiting_accept, 0),
      'awaiting_dispatch', coalesce(f.awaiting_dispatch, 0)
    )
  from claim c
  join agg a         on a.boutique_id = c.boutique_id
  join boutiques b   on b.id          = c.boutique_id
  left join prevwk pw on pw.boutique_id = c.boutique_id
  left join methods mt on mt.boutique_id = c.boutique_id
  left join tops tp    on tp.boutique_id = c.boutique_id
  left join fulfil f   on f.boutique_id  = c.boutique_id
  left join paidwk pd  on pd.boutique_id = c.boutique_id;
end;
$$;

revoke all on function report_seller_weekly() from public, anon, authenticated;
grant execute on function report_seller_weekly() to service_role;

comment on function report_seller_weekly() is
  'Claims and returns last week''s seller digests, one row per boutique with >=1 paid order and an email. Drained by the seller-weekly-report Edge Function. Once per shop per week.';

-- ── 3) Deploy & schedule — by hand, after applying this file ──────────────────
--
--   supabase functions deploy seller-weekly-report --no-verify-jwt
--   supabase secrets set \
--     SELLER_WEEKLY_TOKEN=<a secret of your own> \
--     RESEND_API_KEY=<...> EMAIL_FROM="MangaiMart <sellers@mangaimart.com>" \
--     APP_URL=https://mangaimart.com
--   (SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected by the platform.)
--
--   -- Fire it by hand first to check one real email, then schedule:
--   -- Monday 05:00 UTC = 10:30 IST, just after the WhatsApp weekly (0132, 04:30).
--   select cron.schedule('seller-weekly-report', '0 5 * * 1', $cron$
--     select net.http_post(
--       url     := '<PROJECT_URL>/functions/v1/seller-weekly-report',
--       headers := jsonb_build_object('Authorization', 'Bearer <SELLER_WEEKLY_TOKEN>',
--                                     'Content-Type', 'application/json'),
--       body    := '{}'::jsonb
--     );
--   $cron$);
--
-- ── Verify ───────────────────────────────────────────────────────────────────
--   -- CAUTION: calling this CLAIMS last week for every emailable shop. To inspect
--   -- without claiming, read the ledger afterwards or test on a staging copy.
--   select boutique_name, payload->>'orders_total', payload->>'gross_total'
--     from report_seller_weekly();
--   select * from seller_weekly_report_log order by sent_at desc limit 20;
