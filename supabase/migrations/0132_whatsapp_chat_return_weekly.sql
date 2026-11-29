-- ═══════════════════════════════════════════════════════════════════════════════
-- 0132 — Three more WhatsApp families: chat, return stages, seller weekly digest
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Extends the automation of 0090/0092. Same spine throughout: queue a row with
-- `wa_enqueue` (0090), which normalises the number, honours the opt-out list and
-- the kill switch, and dedupes on a unique key; the `wa-drain` Edge Function is
-- the only thing that actually talks to Meta. Nothing here sends inline.
--
-- WHAT THIS ADDS
--   · chat_new_message_seller   seller, a buyer messaged and it is still unread   (SWEEP)
--   · chat_new_message_buyer    buyer,  the boutique replied and it is unread     (SWEEP)
--   · return_approved           buyer,  return approved, pickup being arranged    (trigger)
--   · return_picked_up          buyer,  the reverse parcel has been collected     (trigger)
--   · seller_weekly_summary     seller, last week's orders + value, Monday 10:00  (SWEEP)
--
-- NOT ADDED, ON PURPOSE
--   · A refund already messages the buyer — `order_refunded` (0090) fires on the
--     orders.refunded flip. Adding a second "refund" message off the return row
--     would double-send one piece of news, so the return family stops at collection
--     and hands the buyer over to the existing refund message.
--
-- WHY TWO OF THESE ARE SWEEPS AND NOT TRIGGERS
--   Chat: a per-message trigger would fire a WhatsApp on every line of a live
--   back-and-forth — spam, cost, and it burns Meta's 24h window. Worse, "is the
--   recipient looking at the app right now?" is unanswerable in SQL: presence
--   lives only in a Realtime channel (src/lib/presence.ts), never in a table. A
--   grace-windowed sweep solves both at once — it only fires for a message still
--   UNREAD after `p_grace_minutes`, so a burst collapses to one alert and anyone
--   who read it in-app (their `*_last_read_at` advanced past the message) is
--   skipped automatically. The grace window is the presence check we cannot do
--   directly.
--   Weekly: a digest of a week that has already happened — there is no row
--   changing to hang a trigger on.
--
-- Requires 0090 (wa_enqueue, wa_param, whatsapp_outbox + its unique dedupe_key),
-- 0074/0123 (return_requests + its picked_up status), 0043 (conversations
-- read-receipt columns). Idempotent and re-runnable in the Supabase SQL editor.
--
-- TEMPLATES YOU MUST CREATE AND GET APPROVED IN META FIRST
--   Nothing sends until these five templates exist and are approved. The
--   variables each one receives, in order, are listed at its call site below.
--   Until then the rows queue and wa-drain fails them with a 132001 (no such
--   template) — harmless, but nothing arrives.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) CHAT — throttle marks on the conversation
-- ─────────────────────────────────────────────────────────────────────────────
--
-- One mark per side. A side is pinged only when a message sits unread past the
-- grace window AND is newer than both that side's last read and its last ping —
-- so a quiet streak produces exactly one alert, not one per sweep tick.
alter table conversations add column if not exists buyer_wa_notified_at    timestamptz;
alter table conversations add column if not exists boutique_wa_notified_at timestamptz;

comment on column conversations.buyer_wa_notified_at is
  'Last time a chat_new_message_buyer WhatsApp was queued for this thread. Throttle mark for wa_sweep_chat_unread — not a read receipt.';
comment on column conversations.boutique_wa_notified_at is
  'Last time a chat_new_message_seller WhatsApp was queued for this thread. Throttle mark for wa_sweep_chat_unread.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) CHAT — the sweep
-- ─────────────────────────────────────────────────────────────────────────────
--
-- Walks conversations whose newest visible message is unread by its recipient,
-- is older than the grace window, and is newer than the last ping to that side.
-- The DIRECTION is decided by who sent the newest message: if the buyer spoke
-- last, the seller is behind and gets the nudge; if the boutique spoke last, the
-- buyer does. The side that spoke last is waiting for a reply and is never
-- nudged about their own message.
--
-- Lower-bounded at 24h: a message nobody read in a day is a cold thread, not a
-- live one, and resurrecting it a day later helps no one.
create or replace function wa_sweep_chat_unread(p_grace_minutes int default 5)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  r      record;
  n      int := 0;
  v_from_buyer boolean;
  v_id   uuid;
  v_grace interval := make_interval(mins => greatest(coalesce(p_grace_minutes, 5), 1));
begin
  for r in
    select c.id            as conversation_id,
           c.buyer_id,
           c.boutique_id,
           c.buyer_last_read_at,
           c.boutique_last_read_at,
           c.buyer_wa_notified_at,
           c.boutique_wa_notified_at,
           m.id            as message_id,
           m.sender_id     as message_sender,
           m.created_at    as message_at,
           bp.full_name    as buyer_name,
           bp.phone        as buyer_phone,
           b.name          as boutique_name,
           b.whatsapp      as boutique_whatsapp,
           b.phone         as boutique_phone,
           b.owner_id      as boutique_owner
      from conversations c
      -- Newest NON-hidden message in the thread.
      cross join lateral (
        select mm.id, mm.sender_id, mm.created_at
          from messages mm
         where mm.conversation_id = c.id
           and mm.hidden_at is null
         order by mm.created_at desc
         limit 1
      ) m
      left join profiles  bp on bp.id = c.buyer_id
      left join boutiques b  on b.id  = c.boutique_id
     where m.created_at <  now() - v_grace          -- past the grace window
       and m.created_at >  now() - interval '24 hours'  -- still a live thread
  loop
    v_from_buyer := (r.message_sender = r.buyer_id);

    if v_from_buyer then
      -- Buyer spoke last → nudge the SELLER, unless they have already read it or
      -- been pinged for this same streak.
      if (r.boutique_last_read_at is null or r.boutique_last_read_at < r.message_at)
         and (r.boutique_wa_notified_at is null or r.boutique_wa_notified_at < r.message_at)
      then
        -- Vars: 1) boutique name  2) buyer's name
        v_id := wa_enqueue(
          coalesce(r.boutique_whatsapp, r.boutique_phone), 'chat_new_message_seller',
          array[wa_param(r.boutique_name, 'Seller'), wa_param(r.buyer_name, 'A customer')],
          'chat:' || r.conversation_id || ':seller:' || r.message_id,
          'seller', null, r.boutique_id, r.boutique_owner);
        update conversations set boutique_wa_notified_at = now() where id = r.conversation_id;
        if v_id is not null then n := n + 1; end if;
      end if;
    else
      -- Boutique spoke last → nudge the BUYER.
      if (r.buyer_last_read_at is null or r.buyer_last_read_at < r.message_at)
         and (r.buyer_wa_notified_at is null or r.buyer_wa_notified_at < r.message_at)
      then
        -- Vars: 1) buyer's first name  2) boutique name
        v_id := wa_enqueue(
          r.buyer_phone, 'chat_new_message_buyer',
          array[wa_param(split_part(coalesce(r.buyer_name, ''), ' ', 1), 'there'),
                wa_param(r.boutique_name, 'a boutique')],
          'chat:' || r.conversation_id || ':buyer:' || r.message_id,
          'buyer', null, r.boutique_id, r.buyer_id);
        update conversations set buyer_wa_notified_at = now() where id = r.conversation_id;
        if v_id is not null then n := n + 1; end if;
      end if;
    end if;
  end loop;

  return n;
end;
$$;

revoke all on function wa_sweep_chat_unread(int) from public;
grant execute on function wa_sweep_chat_unread(int) to service_role;

comment on function wa_sweep_chat_unread(int) is
  'Queues chat_new_message_* for threads with a message unread past the grace window. One ping per unread streak per side. Schedule every ~3 min via pg_cron.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) RETURNS — approved and collected
-- ─────────────────────────────────────────────────────────────────────────────
--
-- Fires off return_requests.status. `approved` is the seller's yes (0123 books
-- the reverse pickup automatically on that same transition); `picked_up` is the
-- courier scan that the parcel is in hand. Recipient is the order's own
-- guest_phone — the number captured at checkout, exactly as every other
-- order-related buyer message uses (0090 §6).
create or replace function wa_on_return_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  o record;
  v_name text;
begin
  begin
    if new.status not in ('approved', 'picked_up') then
      return new;
    end if;

    select guest_phone, guest_name, order_number
      into o
      from orders where id = new.order_id;
    if not found then return new; end if;

    v_name := wa_param(split_part(coalesce(o.guest_name, ''), ' ', 1), 'there');

    if new.status = 'approved' then
      -- Vars: 1) buyer first name  2) order number
      perform wa_enqueue(
        o.guest_phone, 'return_approved',
        array[v_name, wa_param(o.order_number)],
        'return:' || new.id || ':approved', 'buyer', new.order_id, new.boutique_id, new.buyer_id);
    else
      -- Vars: 1) buyer first name  2) order number
      perform wa_enqueue(
        o.guest_phone, 'return_picked_up',
        array[v_name, wa_param(o.order_number)],
        'return:' || new.id || ':picked_up', 'buyer', new.order_id, new.boutique_id, new.buyer_id);
    end if;
  exception when others then
    raise warning 'wa_on_return_status: % (return % kept its new status)', sqlerrm, new.id;
  end;
  return new;
end;
$$;

drop trigger if exists trg_wa_return_status on return_requests;
create trigger trg_wa_return_status
  after update of status on return_requests
  for each row
  when (old.status is distinct from new.status)
  execute function wa_on_return_status();

-- ─────────────────────────────────────────────────────────────────────────────
-- 4) SELLER — weekly sales summary
-- ─────────────────────────────────────────────────────────────────────────────
--
-- The previous Mon–Sun week, paid orders only, and ONLY for shops that actually
-- sold something — a "you sold nothing last week" message is a mute magnet, and
-- a muted seller also stops seeing the new-order alert, which costs far more than
-- the digest was worth. Dedupe key carries the week start, so the weekly cron is
-- safe to run more than once.
create or replace function wa_sweep_seller_weekly()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  r           record;
  n           int := 0;
  v_id        uuid;
  v_week_start date := (date_trunc('week', now() - interval '7 days'))::date;  -- Monday
  v_week_end   date := (date_trunc('week', now() - interval '7 days'))::date + 6;
  v_label      text;
begin
  v_label := to_char(v_week_start, 'DD Mon') || '-' || to_char(v_week_end, 'DD Mon');

  for r in
    select b.id, b.name, b.whatsapp, b.phone, b.owner_id,
           count(*)                       as order_count,
           coalesce(sum(o.total), 0)      as gross
      from orders o
      join boutiques b on b.id = o.boutique_id
     where o.created_at >= v_week_start
       and o.created_at <  v_week_start + 7
       and o.payment_status = 'paid'
       and o.status not in ('cancelled', 'rejected')
     group by b.id, b.name, b.whatsapp, b.phone, b.owner_id
    having count(*) > 0
  loop
    -- Vars: 1) boutique name  2) order count  3) gross value  4) week label
    v_id := wa_enqueue(
      coalesce(r.whatsapp, r.phone), 'seller_weekly_summary',
      array[wa_param(r.name, 'Seller'),
            r.order_count::text,
            '₹' || to_char(round(r.gross), 'FM999G999G999'),
            v_label],
      'weekly:' || r.id || ':' || v_week_start, 'seller', null, r.id, r.owner_id);
    if v_id is not null then n := n + 1; end if;
  end loop;

  return n;
end;
$$;

revoke all on function wa_sweep_seller_weekly() from public;
grant execute on function wa_sweep_seller_weekly() to service_role;

comment on function wa_sweep_seller_weekly() is
  'Queues seller_weekly_summary for shops with >=1 paid order last Mon-Sun. Once per shop per week. Schedule Monday morning via pg_cron.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 5) SCHEDULE — run these by hand, ONCE, after applying the file
-- ─────────────────────────────────────────────────────────────────────────────
--
-- Kept out of the migration body: cron.schedule is not usefully idempotent, and
-- a migration that silently rewrites a job is one nobody can re-run safely (same
-- reasoning as 0092 §7). Re-running one of these errors on the duplicate job
-- name, which is the safe outcome — unschedule first if you mean to change it.
--
--   -- Chat: every 3 minutes. The grace window inside the sweep (default 5 min)
--   -- is what actually decides whether a message is "unread enough" to send, so
--   -- the tick only needs to be finer than that.
--   select cron.schedule('wa-chat-unread', '*/3 * * * *', $cron$
--     select wa_sweep_chat_unread(5);
--   $cron$);
--
--   -- Weekly digest: Monday 04:30 UTC = 10:00 IST, the start of the work week.
--   select cron.schedule('wa-seller-weekly', '30 4 * * 1', $cron$
--     select wa_sweep_seller_weekly();
--   $cron$);
--
-- The two return messages need no schedule — they are trigger-driven.
--
-- ── Verify ───────────────────────────────────────────────────────────────────
--   -- Dry-run each sweep (returns a count; rows land in whatsapp_outbox):
--   select wa_sweep_chat_unread(5);
--   select wa_sweep_seller_weekly();
--   -- Inspect what queued:
--   select template, audience, status, created_at from whatsapp_outbox
--     order by created_at desc limit 20;
