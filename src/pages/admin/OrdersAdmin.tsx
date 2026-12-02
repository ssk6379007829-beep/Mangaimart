import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { css } from '@/lib/css';
import { fmtInr } from '@/lib/tokens';
import { useAuth } from '@/auth/AuthContext';
import { useAsync } from '@/hooks/useAsync';
import { useDebounced } from '@/hooks/useDebounced';
import { fetchOrdersAdminPaged } from '@/data/orders';
import { fetchSettledRate } from '@/data/payouts';
import { fetchShipment, fetchShipmentEvents } from '@/data/shipments';
import { CourierTracker } from '@/components/order/CourierTracker';
import { canSeePlatformMoney } from '@/lib/staffAccess';
import type { OrderWithDetails } from '@/data/types';
import { useSettings } from '@/data/settings';
import { adminPath } from '@/lib/adminPath';
import {
  DataTable, SearchInput, Select, StatusPill, Avatar, Pagination,
  Field, EmptyState, Icon, T, type Column,
} from '@/components/admin/kit';
import { useSeededSearch } from '@/hooks/useSeededSearch';

const PAGE_SIZE = 12;
const FLOW: OrderWithDetails['status'][] = ['pending', 'shipped', 'delivered'];

export function OrdersAdmin() {
  const navigate = useNavigate();
  const [page, setPage] = useState(0);
  // Seeded from `?q=` so a hit picked in the global search lands here already
  // filtered to it.
  const [rawSearch, setRawSearch] = useSeededSearch();
  const search = useDebounced(rawSearch, 300);
  const [status, setStatus] = useState<'all' | 'pending' | 'shipped' | 'delivered' | 'rejected' | 'refunded'>('all');

  const q = useMemo(() => ({ page, pageSize: PAGE_SIZE, search, status }), [page, search, status]);
  const { data, loading } = useAsync(() => fetchOrdersAdminPaged(q), [q]);
  const rows = data?.rows ?? [];
  const total = data?.total ?? 0;

  const changeFilter = (fn: () => void) => { fn(); setPage(0); };

  const columns: Column<OrderWithDetails>[] = [
    {
      key: 'order', header: 'ORDER', width: '1.4fr',
      render: (o) => (
        <div style={css('min-width:0;')}>
          <div style={css('font-weight:800;font-size:13px;')}>{o.order_number}</div>
          <div style={css(`font-size:11px;color:${T.muted};`)}>{new Date(o.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} · {o.items?.length ?? 0} items</div>
        </div>
      ),
    },
    {
      key: 'customer', header: 'CUSTOMER', width: '1.8fr',
      render: (o) => {
        const name = o.buyer?.full_name ?? o.guest_name ?? 'Guest';
        return (
          <div style={css('display:flex;align-items:center;gap:10px;min-width:0;')}>
            <Avatar name={name} tone={name.charCodeAt(0) % 8} />
            <div style={css('min-width:0;')}>
              <div style={css('font-weight:700;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;')}>{name}</div>
              <div style={css(`font-size:11px;color:${T.muted};`)}>{o.boutique?.name ?? '—'}</div>
            </div>
          </div>
        );
      },
    },
    { key: 'total', header: 'TOTAL', width: '1fr', render: (o) => <span style={css('font-size:13px;font-weight:800;')}>{fmtInr(o.total)}</span> },
    { key: 'pay', header: 'PAYMENT', width: '1fr', render: (o) => <StatusPill status={o.payment_id ? 'paid' : 'cod'} label={o.payment_id ? 'Online' : 'COD'} /> },
    {
      key: 'status', header: 'STATUS', width: '1.1fr',
      render: (o) => (
        <div style={css('display:flex;gap:6px;align-items:center;')}>
          <StatusPill status={o.status} />
          {o.refunded && <StatusPill status="refunded" label="Refunded" />}
        </div>
      ),
    },
    { key: 'go', header: '', width: '44px', align: 'right', render: () => <Icon name="chevron_right" size={20} color="#C9AEBA" /> },
  ];

  return (
    <div>
      <div className="agx-adm-toolbar" style={css('display:flex;gap:10px;margin-bottom:16px;flex-wrap:wrap;')}>
        <SearchInput value={rawSearch} onChange={(v) => changeFilter(() => setRawSearch(v))} placeholder="Search order #, guest name or phone…" />
        <Select value={status} onChange={(v) => changeFilter(() => setStatus(v as typeof status))} options={[
          { value: 'all', label: 'All orders' }, { value: 'pending', label: 'Pending' }, { value: 'shipped', label: 'Shipped' },
          { value: 'delivered', label: 'Delivered' }, { value: 'rejected', label: 'Cancelled' }, { value: 'refunded', label: 'Refunded' },
        ]} />
      </div>

      <DataTable
        columns={columns}
        rows={rows}
        loading={loading}
        getId={(o) => o.id}
        onRowClick={(o) => navigate(adminPath(`orders/${o.id}`), { state: { order: o } })}
        empty={<EmptyState icon="receipt_long" title="No orders found" sub="Try a different search or filter." />}
      />
      {total > 0 && <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPage={setPage} />}
    </div>
  );
}

export function OrderDetail({ o, onSetStatus }: { o: OrderWithDetails; onSetStatus: (s: OrderWithDetails['status']) => void }) {
  const navigate = useNavigate();
  const { commission_pct: pct } = useSettings();
  const { profile } = useAuth();
  const showMoney = canSeePlatformMoney(profile?.role);
  const name = o.buyer?.full_name ?? o.guest_name ?? 'Guest';
  const phone = o.buyer?.phone ?? o.guest_phone ?? '—';
  const city = o.buyer?.city ?? o.guest_city ?? '—';
  const currentIdx = FLOW.indexOf(o.status);
  const rejected = o.status === 'rejected';

  // The live courier shipment + its scans, so the admin sees the SAME detailed
  // tracker the seller does (booked → … → delivered). Both degrade to null/[] on
  // an un-migrated deploy or a manually-shipped parcel, which just falls back to
  // the simple stage stepper below.
  const { data: shipment } = useAsync(() => fetchShipment(o.id).catch(() => null), [o.id]);
  const { data: events } = useAsync(() => fetchShipmentEvents(o.id).catch(() => []), [o.id, shipment?.last_status]);

  // A settled order's fee is shown at the rate it was actually paid out at, not
  // today's — changing the admin commission must not restate a past order (see
  // fetchSettledRate). An unsettled order has no payout yet, so it projects at the
  // live rate. Only fetched when there's a payout to look up.
  const { data: settledRate } = useAsync(
    () => (o.payout_id ? fetchSettledRate(o.payout_id) : Promise.resolve(null)),
    [o.payout_id],
  );
  const feeRate = settledRate ?? pct / 100;
  const feePct = Math.round(feeRate * 100);

  return (
    <div style={css('display:flex;flex-direction:column;gap:16px;')}>
      {/* Status timeline */}
      <div style={css('background:var(--ag-surface);border-radius:14px;padding:16px;')}>
        <div style={css('font-weight:800;font-size:13px;margin-bottom:14px;')}>Fulfilment</div>
        {rejected ? (
          <StatusPill status="rejected" label="Cancelled" />
        ) : shipment ? (
          <CourierTracker shipment={shipment} events={events ?? []} />
        ) : (
          <div style={css('display:flex;align-items:center;')}>
            {FLOW.map((step, i) => {
              const done = i <= currentIdx;
              return (
                <div key={step} style={css('display:flex;align-items:center;flex:1;')}>
                  <div style={css('display:flex;flex-direction:column;align-items:center;gap:5px;')}>
                    <div style={css(`width:30px;height:30px;border-radius:50%;display:flex;align-items:center;justify-content:center;${done ? 'background:#D6336C;color:#fff;' : 'background:var(--ag-surface-2);color:var(--ag-muted-soft);'}`)}>
                      <Icon name={i === 0 ? 'receipt' : i === 1 ? 'local_shipping' : 'check'} size={16} />
                    </div>
                    <span style={css(`font-size:10.5px;font-weight:700;color:${done ? 'var(--ag-crimson)' : 'var(--ag-muted-soft)'};`)}>{step}</span>
                  </div>
                  {i < FLOW.length - 1 && <div style={css(`flex:1;height:2px;margin:0 4px 16px;background:${i < currentIdx ? '#D6336C' : '#F3DFE8'};`)} />}
                </div>
              );
            })}
          </div>
        )}
        <div style={css('display:flex;gap:8px;margin-top:14px;')}>
          <select value={o.status} onChange={(e) => onSetStatus(e.target.value as OrderWithDetails['status'])} style={css(`flex:1;height:38px;border:1.5px solid ${T.field};border-radius:10px;background:var(--ag-bg);font-size:13px;font-weight:700;color:var(--ag-label);padding:0 10px;cursor:pointer;font-family:inherit;`)}>
            <option value="pending">Pending</option>
            <option value="shipped">Shipped</option>
            <option value="delivered">Delivered</option>
            <option value="rejected">Cancelled</option>
          </select>
        </div>
      </div>

      {/* Customer */}
      <div style={css('background:var(--ag-surface);border-radius:14px;padding:4px 16px;')}>
        <Field label="Customer" value={name} />
        <Field label="Phone" value={phone} />
        <Field label="City" value={city} />
        <Field label="Address" value={o.guest_address || '—'} />
      </div>

      {/* Items */}
      <div>
        <div style={css('font-weight:800;font-size:13px;margin-bottom:8px;')}>Items</div>
        <div style={css('display:flex;flex-direction:column;gap:8px;')}>
          {o.items.map((it) => (
            <div
              key={it.id}
              className={it.product_id ? 'agx-adm-row' : undefined}
              data-clickable={it.product_id ? 'true' : undefined}
              onClick={it.product_id ? () => navigate(adminPath(`products/${it.product_id}`)) : undefined}
              style={css(`background:var(--ag-surface);border-radius:12px;padding:12px 14px;display:flex;align-items:center;gap:10px;${it.product_id ? 'cursor:pointer;' : ''}`)}
            >
              <div style={css('flex:1;min-width:0;')}>
                <div style={css('font-weight:700;font-size:12.5px;')}>{it.title}</div>
                <div style={css(`font-size:11px;color:${T.muted};`)}>Qty {it.qty}{it.size ? ` · ${it.size}` : ''}{it.color ? ` · ${it.color}` : ''}</div>
              </div>
              <div style={css('font-weight:800;font-size:12.5px;')}>{fmtInr(it.price * it.qty)}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Payment summary */}
      <div style={css('background:var(--ag-surface);border-radius:14px;padding:4px 16px;')}>
        {/* No payment id means a cash order placed before cash on delivery was
            withdrawn (migration 0085) — every order since carries one. */}
        <Field label="Payment" value={o.payment_id ? 'Online (Razorpay)' : 'Cash on delivery (legacy)'} />
        {o.payment_id && <Field label="Payment ID" value={<span style={css('font-size:11.5px;')}>{o.payment_id}</span>} />}
        {/* Order total stays visible for everyone — support cannot handle an
            order without knowing what the buyer paid. The commission line is
            what the PLATFORM earns, which is revenue, so it is admin-only. */}
        <Field label="Order total" value={fmtInr(o.total)} />
        {showMoney && (
          <Field label={`Platform fee (${feePct}%)`} value={<span style={css('color:var(--ag-gold-text);')}>{fmtInr(o.total * feeRate)}</span>} />
        )}
        <Field label="Refund" value={o.refunded ? <StatusPill status="refunded" label="Refunded" /> : 'None'} />
      </div>
    </div>
  );
}
