/**
 * Weekly seller sales email — the sending half of migration 0133.
 *
 * WHAT IT IS
 * The SQL sweep `report_seller_weekly()` (0133) aggregates last Mon–Sun per shop
 * — online + offline sales, top products, estimated earnings, payouts, open
 * orders — and CLAIMS each one so it can never send twice. It returns the rows
 * that still need an email; this function renders each `payload` into HTML and
 * mails it through Resend. Email is the one channel SQL can't send, which is the
 * whole reason an Edge Function exists here (same split as order-acceptance-
 * reminder and daily-report).
 *
 * WHY AN EDGE FUNCTION AND NOT api/
 * api/ is at the 12-route Vercel Hobby ceiling and the one cron slot is taken.
 * New scheduled senders go here, invoked by pg_cron.
 *
 * WHO MAY CALL IT
 * pg_cron with a bearer token (SELLER_WEEKLY_TOKEN), or the service-role key so
 * the owner can fire it by hand. Anything else is 401. Deploys --no-verify-jwt:
 * the caller is a database job, not a signed-in user.
 *
 * ONCE-ONLY is guaranteed in SQL (the ledger PK), not here — this function can be
 * called as often as you like; already-claimed weeks simply return no rows.
 *
 * DEPLOY
 *   supabase functions deploy seller-weekly-report --no-verify-jwt
 *   supabase secrets set SELLER_WEEKLY_TOKEN=<...> RESEND_API_KEY=<...> \
 *     EMAIL_FROM="MangaiMart <sellers@mangaimart.com>" APP_URL=https://mangaimart.com
 * Then schedule it — see migration 0133's foot.
 */

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const CRON_TOKEN = Deno.env.get('SELLER_WEEKLY_TOKEN') ?? '';
const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY') ?? '';

const senderFrom = (raw: string | undefined, brand = 'MangaiMart') => {
  const value = (raw ?? '').trim() || 'sellers@mangaimart.com';
  return value.includes('<') ? value : `${brand} <${value}>`;
};
const EMAIL_FROM = senderFrom(Deno.env.get('EMAIL_FROM') ?? Deno.env.get('REPORT_FROM'));

const rawAppUrl = (Deno.env.get('APP_URL') ?? '').trim().replace(/\/$/, '');
const APP_URL = (!rawAppUrl || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(rawAppUrl))
  ? 'https://mangaimart.com'
  : rawAppUrl;

const LOGO_URL = Deno.env.get('EMAIL_LOGO_URL') ?? 'https://mangaimart.com/mangaimart-wordmark.png';

type TopProduct = { title: string; units: number; value: number };
type Payload = {
  week_start: string;
  week_end: string;
  commission_pct: number;
  orders_total: number;
  gross_total: number;
  prev_gross: number;
  online_orders: number;
  online_gross: number;
  offline_orders: number;
  offline_gross: number;
  offline_methods: Record<string, number>;
  top_products: TopProduct[];
  est_earnings: number;
  paid_this_week: number;
  awaiting_accept: number;
  awaiting_dispatch: number;
};
type Row = { boutique_id: string; boutique_name: string; email: string; payload: Payload };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Escape for HTML — all of this is seller/product data. Mirrors esc() in api/_email.js. */
function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** ₹ with Indian digit grouping (1,00,000), no decimals. */
function rupees(n: number): string {
  return '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');
}

/** "17 Nov – 23 Nov" from two ISO dates. */
function weekLabel(startISO: string, endISO: string): string {
  const fmt = (iso: string) =>
    new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' });
  return `${fmt(startISO)} – ${fmt(endISO)}`;
}

/** The week-on-week line, or '' when there's no prior week to compare. */
function trendLine(gross: number, prev: number): string {
  if (!prev || prev <= 0) return '';
  const pct = Math.round(((gross - prev) / prev) * 100);
  if (pct === 0) return 'Level with the week before.';
  const up = pct > 0;
  return `${up ? '▲' : '▼'} ${Math.abs(pct)}% ${up ? 'up on' : 'down on'} the week before (${rupees(prev)}).`;
}

function renderEmail(row: Row): { html: string; text: string } {
  const p = row.payload;
  const label = weekLabel(p.week_start, p.week_end);
  const heading = 'Your week on MangaiMart';
  const dashUrl = `${APP_URL}/seller/dashboard`;
  const trend = trendLine(p.gross_total, p.prev_gross);

  // ── Channel split (two cells) ──
  const channelCell = (title: string, orders: number, gross: number, accent: string) => `
    <td width="50%" style="padding:6px;" valign="top">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FBF6F2;border-radius:12px;">
        <tr><td style="padding:14px 16px;">
          <p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:12px;font-weight:700;color:${accent};letter-spacing:.4px;text-transform:uppercase;">${esc(title)}</p>
          <p style="margin:6px 0 0;font-family:Georgia,'Times New Roman',serif;font-size:20px;font-weight:700;color:#241019;">${rupees(gross)}</p>
          <p style="margin:2px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:12.5px;color:#836B74;">${orders} order${orders === 1 ? '' : 's'}</p>
        </td></tr>
      </table>
    </td>`;

  // ── Offline payment methods (a small line under the split) ──
  const methodEntries = Object.entries(p.offline_methods || {}).filter(([, n]) => Number(n) > 0);
  const methodsLine = p.offline_orders > 0 && methodEntries.length
    ? `<tr><td class="ag-pad" style="padding:2px 24px 0;">
         <p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#836B74;">
           Walk-in payments: ${methodEntries.map(([m, n]) => `${esc(m)} ${n}`).join(' · ')}</p></td></tr>`
    : '';

  // ── Top products ──
  const tops = Array.isArray(p.top_products) ? p.top_products : [];
  const topRows = tops.map((t, i) => `
    <tr>
      <td style="padding:8px 0;border-bottom:${i === tops.length - 1 ? 'none' : '1px solid #F1E6EB'};font-family:Arial,Helvetica,sans-serif;font-size:13.5px;color:#4B3840;">${esc(t.title)}</td>
      <td align="right" style="padding:8px 0;border-bottom:${i === tops.length - 1 ? 'none' : '1px solid #F1E6EB'};font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#836B74;white-space:nowrap;">${t.units} sold · ${rupees(t.value)}</td>
    </tr>`).join('');
  const topBlock = tops.length ? `
    <tr><td class="ag-pad" style="padding:22px 24px 0;">
      <p style="margin:0 0 6px;font-family:Arial,Helvetica,sans-serif;font-size:12px;font-weight:700;color:#B02454;letter-spacing:.4px;text-transform:uppercase;">Top sellers</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${topRows}</table>
    </td></tr>` : '';

  // ── Earnings + payouts ──
  const earnBlock = `
    <tr><td class="ag-pad" style="padding:22px 24px 0;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FFF8F4;border:1px solid #F4E7ED;border-radius:12px;">
        <tr><td style="padding:14px 16px;">
          <p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:13.5px;color:#4B3840;">
            Estimated earnings <span style="color:#836B74;">(after ${esc(p.commission_pct)}% commission)</span>:
            <strong style="font-family:Georgia,'Times New Roman',serif;">${rupees(p.est_earnings)}</strong></p>
          ${p.paid_this_week > 0 ? `<p style="margin:6px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#4B3840;">Paid out to you this week: <strong>${rupees(p.paid_this_week)}</strong></p>` : ''}
          <p style="margin:8px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:11.5px;color:#A08A92;">An estimate — your console shows the exact settled figure after the payout hold.</p>
        </td></tr>
      </table>
    </td></tr>`;

  // ── Fulfilment nudge ──
  const nudges: string[] = [];
  if (p.awaiting_accept > 0) nudges.push(`${p.awaiting_accept} order${p.awaiting_accept === 1 ? '' : 's'} waiting to be accepted`);
  if (p.awaiting_dispatch > 0) nudges.push(`${p.awaiting_dispatch} accepted order${p.awaiting_dispatch === 1 ? '' : 's'} still to dispatch`);
  const nudgeBlock = nudges.length ? `
    <tr><td class="ag-pad" style="padding:18px 24px 0;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FEF4E7;border:1px solid #F6E2C4;border-radius:12px;">
        <tr><td style="padding:12px 16px;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#8A5A17;">
          Needs your attention: ${nudges.map((n) => esc(n)).join(', ')}.</td></tr>
      </table>
    </td></tr>` : '';

  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${esc(heading)}</title>
<style>
  body, table, td, p, h1, a { -webkit-text-size-adjust:100%; -ms-text-size-adjust:100%; text-size-adjust:100%; }
  @media only screen and (max-width:600px) {
    .ag-pad { padding-left:18px !important; padding-right:18px !important; }
    .ag-h1 { font-size:20px !important; }
    .ag-logo { width:168px !important; }
  }
</style></head>
<body style="margin:0;padding:0;background:#FBF6F2;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FBF6F2;padding:24px 12px;">
<tr><td align="center">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#FFFFFF;border-radius:16px;overflow:hidden;border:1px solid #EFDCE4;">
    <tr><td align="center" style="background:#FFF8F4;padding:22px 24px 20px;border-bottom:1px solid #F4E7ED;">
      <a href="https://mangaimart.com" style="text-decoration:none;">
        <img src="${LOGO_URL}" width="210" alt="MangaiMart" class="ag-logo" style="display:block;margin:0 auto;width:210px;max-width:72%;height:auto;border:0;" />
      </a>
    </td></tr>

    <tr><td align="center" class="ag-pad" style="padding:26px 24px 2px;text-align:center;">
      <p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:12.5px;color:#836B74;letter-spacing:.4px;">${esc(label)}</p>
      <h1 class="ag-h1" style="margin:6px 0 0;font-family:Georgia,'Times New Roman',serif;font-size:22px;line-height:1.3;color:#241019;font-weight:700;">${esc(heading)}</h1>
    </td></tr>

    <tr><td align="center" class="ag-pad" style="padding:14px 24px 0;text-align:center;">
      <p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:13.5px;color:#4B3840;">Hi ${esc(row.boutique_name)}, last week you made</p>
      <p style="margin:4px 0 0;font-family:Georgia,'Times New Roman',serif;font-size:32px;font-weight:700;color:#B02454;">${rupees(p.gross_total)}</p>
      <p style="margin:2px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#836B74;">across ${p.orders_total} order${p.orders_total === 1 ? '' : 's'}${trend ? ` — ${esc(trend)}` : ''}</p>
    </td></tr>

    <tr><td class="ag-pad" style="padding:16px 18px 0;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        ${channelCell('Online', p.online_orders, p.online_gross, '#B02454')}
        ${channelCell('Offline / walk-in', p.offline_orders, p.offline_gross, '#7A6CC4')}
      </tr></table>
    </td></tr>
    ${methodsLine}

    ${topBlock}
    ${earnBlock}
    ${nudgeBlock}

    <tr><td align="center" class="ag-pad" style="padding:24px 24px 4px;text-align:center;">
      <a href="${esc(dashUrl)}" style="display:inline-block;background:#B02454;color:#FFFFFF;text-decoration:none;font-family:Arial,Helvetica,sans-serif;font-size:14px;font-weight:700;padding:13px 26px;border-radius:10px;">Open your seller console</a>
    </td></tr>

    <tr><td align="center" class="ag-pad" style="padding:22px 24px 26px;text-align:center;">
      <p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:11.5px;line-height:1.6;color:#836B74;">
        MangaiMart — your weekly sales summary.<br />
        Figures cover paid orders from ${esc(label)}. The console is always the source of truth.
      </p>
    </td></tr>
  </table>
</td></tr>
</table>
</body></html>`;

  const lines = [
    `${heading} — ${label}`,
    ``,
    `Hi ${row.boutique_name}, last week you made ${rupees(p.gross_total)} across ${p.orders_total} orders.`,
    trend ? trend : ``,
    ``,
    `Online: ${rupees(p.online_gross)} (${p.online_orders} orders)`,
    `Offline / walk-in: ${rupees(p.offline_gross)} (${p.offline_orders} orders)`,
    ``,
    tops.length ? `Top sellers:` : ``,
    ...tops.map((t) => `  - ${t.title}: ${t.units} sold, ${rupees(t.value)}`),
    ``,
    `Estimated earnings (after ${p.commission_pct}% commission): ${rupees(p.est_earnings)}`,
    p.paid_this_week > 0 ? `Paid out this week: ${rupees(p.paid_this_week)}` : ``,
    nudges.length ? `Needs attention: ${nudges.join(', ')}.` : ``,
    ``,
    `Open your console: ${dashUrl}`,
  ].filter((l) => l !== null);

  return { html, text: lines.join('\n') };
}

/** Call the service-role sweep RPC and get back (and claim) the digests. */
async function runSweep(): Promise<Row[]> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/report_seller_weekly`, {
    method: 'POST',
    signal: AbortSignal.timeout(25_000),
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({}),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(`sweep failed (${res.status}): ${(body as { message?: string })?.message ?? 'no detail'}`);
  }
  return (body as Row[]) ?? [];
}

/**
 * Mail every returned row through Resend's batch endpoint — one message each. The
 * shops are already claimed in SQL, so a Resend failure here means those shops
 * miss THIS week's email; it must not un-claim them (no re-send loop).
 */
async function sendEmails(rows: Row[]): Promise<number> {
  if (rows.length === 0) return 0;
  if (!RESEND_API_KEY) throw new Error('RESEND_API_KEY is not set');

  const messages = rows
    .filter((r) => r.email && r.email.includes('@'))
    .map((row) => {
      const { html, text } = renderEmail(row);
      const p = row.payload;
      return {
        from: EMAIL_FROM,
        to: [row.email],
        subject: `Your MangaiMart week: ${rupees(p.gross_total)} from ${p.orders_total} order${p.orders_total === 1 ? '' : 's'}`,
        html,
        text,
      };
    });

  if (messages.length === 0) return 0;

  // Resend's batch endpoint caps at 100 per call; chunk to stay under it.
  let sent = 0;
  for (let i = 0; i < messages.length; i += 100) {
    const chunk = messages.slice(i, i + 100);
    const res = await fetch('https://api.resend.com/emails/batch', {
      method: 'POST',
      signal: AbortSignal.timeout(45_000),
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(chunk),
    });
    const body = await res.text();
    if (!res.ok) throw new Error(`Resend ${res.status}: ${body.slice(0, 300)}`);
    sent += chunk.length;
  }
  return sent;
}

async function runReport() {
  try {
    const rows = await runSweep();
    const emailed = await sendEmails(rows);
    return { ok: true, claimed: rows.length, emailed };
  } catch (err) {
    const message = (err as Error)?.message ?? String(err);
    console.error('[seller-weekly-report]', message);
    return { ok: false, error: message };
  }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST' && req.method !== 'GET') {
    return json({ error: 'Method not allowed' }, 405);
  }

  const bearer = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
  const authorised = bearer.length > 0 && (bearer === SERVICE_KEY || (CRON_TOKEN && bearer === CRON_TOKEN));
  if (!authorised) return json({ error: 'Unauthorized' }, 401);

  if (!SUPABASE_URL || !SERVICE_KEY) return json({ error: 'Supabase env missing' }, 500);

  const url = new URL(req.url);
  const body = req.method === 'POST'
    ? (await req.json().catch(() => ({}))) as Record<string, unknown>
    : {};
  const sync = url.searchParams.get('sync') === '1' || body.sync === true;

  const work = runReport();
  if (sync) return json(await work);

  // Answer first, work after — immune to pg_net's 5s timeout; the claim is already
  // durable in SQL whatever happens next (same pattern as order-acceptance-reminder).
  const rt = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
  if (rt && typeof rt.waitUntil === 'function') {
    rt.waitUntil(work.catch((err) => console.error('[seller-weekly-report background]', err)));
    return json({ ok: true, accepted: true, note: 'sending in background' }, 202);
  }

  return json(await work);
});
