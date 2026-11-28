import type { DonutSegment } from '@/components/charts/DonutChart';

/**
 * The composition breakdowns behind the donut charts, computed from a list of
 * orders. Shared by the seller Analytics page and the admin boutique analytics
 * so the two always agree.
 *
 * Categorical colours are assigned in a FIXED order (never cycled past the end —
 * the 7th category folds into "Other"), per the dataviz rules. Order status uses
 * the reserved status palette, not the categorical hues.
 */

/** Fixed categorical order — the one place colours are named directly. */
const CHART_COLORS = [
  'var(--ag-crimson)', 'var(--ag-gold-text)', 'var(--ag-purple-text)',
  'var(--ag-good)', 'var(--ag-info-text)', 'var(--ag-star)',
];

type OrderLike = {
  total: number;
  channel?: 'online' | 'offline' | null;
  payment_method?: string | null;
  status: string;
  refunded?: boolean;
  payment_id?: string | null;
  items?: { title: string; price: number; qty: number }[];
};

const isOffline = (o: OrderLike) => o.channel === 'offline';

/** Online (app) vs offline (walk-in) revenue. */
export function channelSplit(orders: OrderLike[]): DonutSegment[] {
  let online = 0, offline = 0;
  for (const o of orders) (isOffline(o) ? (offline += Number(o.total)) : (online += Number(o.total)));
  return [
    { label: 'Online', value: Math.round(online), color: 'var(--ag-crimson)' },
    { label: 'Offline', value: Math.round(offline), color: 'var(--ag-gold-text)' },
  ];
}

/** Order count by status (reserved status palette, not categorical). */
export function statusSplit(orders: OrderLike[]): DonutSegment[] {
  const COLORS: Record<string, { label: string; color: string }> = {
    delivered: { label: 'Delivered', color: 'var(--ag-good-text)' },
    shipped: { label: 'Shipped', color: 'var(--ag-info-text)' },
    accepted: { label: 'Accepted', color: 'var(--ag-info-text)' },
    pending: { label: 'Pending', color: 'var(--ag-warn-text)' },
    rejected: { label: 'Cancelled', color: 'var(--ag-muted)' },
    cancelled: { label: 'Cancelled', color: 'var(--ag-muted)' },
    refunded: { label: 'Refunded', color: 'var(--ag-bad-text)' },
  };
  const counts = new Map<string, number>();
  for (const o of orders) {
    const key = o.refunded ? 'refunded' : o.status;
    const meta = COLORS[key] ?? { label: key, color: 'var(--ag-muted)' };
    counts.set(meta.label, (counts.get(meta.label) ?? 0) + 1);
  }
  // Stable, meaningful order.
  const ORDER = ['Delivered', 'Shipped', 'Accepted', 'Pending', 'Cancelled', 'Refunded'];
  const colorFor = (label: string) =>
    Object.values(COLORS).find((m) => m.label === label)?.color ?? 'var(--ag-muted)';
  return [...counts.entries()]
    .sort((a, b) => (ORDER.indexOf(a[0]) - ORDER.indexOf(b[0])) || b[1] - a[1])
    .map(([label, value]) => ({ label, value, color: colorFor(label) }));
}

/** Revenue by payment method (cash / UPI / card / online). */
export function paymentSplit(orders: OrderLike[]): DonutSegment[] {
  const sums = new Map<string, number>();
  for (const o of orders) {
    const raw = (o.payment_method || '').toLowerCase();
    const label =
      raw === 'cash' ? 'Cash'
        : raw === 'upi' ? 'UPI'
          : raw === 'card' ? 'Card'
            : isOffline(o) ? 'Other (offline)'
              : 'Online';
    sums.set(label, (sums.get(label) ?? 0) + Number(o.total));
  }
  const ORDER = ['Online', 'Cash', 'UPI', 'Card', 'Other (offline)'];
  return [...sums.entries()]
    .sort((a, b) => (ORDER.indexOf(a[0]) - ORDER.indexOf(b[0])))
    .map(([label, value], i) => ({ label, value: Math.round(value), color: CHART_COLORS[i % CHART_COLORS.length] }));
}

/** Revenue by product category — top 6, the rest folded into "Other". `titleToCat`
 *  maps an order line's snapshot title back to its product's category. */
export function categorySplit(orders: OrderLike[], titleToCat: Map<string, string>): DonutSegment[] {
  const sums = new Map<string, number>();
  for (const o of orders) {
    for (const it of o.items ?? []) {
      const cat = titleToCat.get(it.title) || 'Other';
      sums.set(cat, (sums.get(cat) ?? 0) + Number(it.price) * it.qty);
    }
  }
  const sorted = [...sums.entries()].sort((a, b) => b[1] - a[1]);
  const top = sorted.slice(0, 6);
  const rest = sorted.slice(6).reduce((s, [, v]) => s + v, 0);
  const out: DonutSegment[] = top.map(([label, value], i) => ({ label, value: Math.round(value), color: CHART_COLORS[i % CHART_COLORS.length] }));
  if (rest > 0) out.push({ label: 'Other', value: Math.round(rest), color: 'var(--ag-muted)' });
  return out;
}
