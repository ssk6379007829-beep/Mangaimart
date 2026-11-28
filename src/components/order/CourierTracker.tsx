import { css } from '@/lib/css';
import { formatOrderDateTime, deliveryEstimate } from '@/lib/orderHistory';
import type { Shipment, ShipmentEvent } from '@/data/shipments';

/**
 * The detailed courier tracker — the parcel's real progress at a glance, like the
 * courier's own tracking page: status line, a booked → picked up → in transit →
 * out for delivery → delivered stage stepper driven by the latest scan, the
 * booked/estimated dates, and the full scan history.
 *
 * Extracted from the seller order screen so the admin order page shows the
 * IDENTICAL tracker (that is what "keep the same tracker as the seller's detail
 * one" meant). Read-only — no actions, just the live state of the shipment.
 */

const TRACK_STEPS = [
  { key: 'pickup', label: 'Awaiting pickup', icon: 'inventory_2' },
  { key: 'picked_up', label: 'Picked up', icon: 'package_2' },
  { key: 'in_transit', label: 'In transit', icon: 'local_shipping' },
  { key: 'out_for_delivery', label: 'Out for delivery', icon: 'moped' },
  { key: 'delivered', label: 'Delivered', icon: 'check_circle' },
];
const STEP_INDEX: Record<string, number> = {
  pickup_pending: 0, picked_up: 1, in_transit: 2, out_for_delivery: 3, delivered: 4,
};
const SCAN_LABEL: Record<string, string> = {
  pickup_pending: 'Awaiting courier pickup',
  picked_up: 'Picked up',
  in_transit: 'In transit',
  out_for_delivery: 'Out for delivery',
  delivered: 'Delivered',
  rto: 'Returning to the shop',
  failed: 'Delivery attempt failed',
};

export function CourierTracker({ shipment, events }: { shipment: Shipment; events: ShipmentEvent[] }) {
  const lastStatus = shipment.last_status ?? null;
  const stepIdx = lastStatus ? (STEP_INDEX[lastStatus] ?? 0) : 0;
  const rto = lastStatus === 'rto' || lastStatus === 'failed';

  return (
    <div>
      <div style={css('display:flex;align-items:center;justify-content:space-between;gap:10px;')}>
        <span style={css('font-size:12px;font-weight:800;color:var(--ag-muted);letter-spacing:.05em;')}>STATUS</span>
        <span style={css('font-weight:800;font-size:13px;color:var(--ag-crimson);text-align:right;')}>
          {events?.[0]?.raw_status
            ?? (lastStatus ? (SCAN_LABEL[lastStatus] ?? lastStatus) : 'Awaiting courier pickup')}
        </span>
      </div>

      {/* Stage stepper */}
      <div style={css('display:flex;align-items:flex-start;margin-top:16px;')}>
        {TRACK_STEPS.map((step, i) => {
          const done = !rto && i <= stepIdx;
          const current = !rto && i === stepIdx;
          return (
            <div key={step.key} style={css('flex:1;display:flex;flex-direction:column;align-items:center;position:relative;min-width:0;')}>
              {i > 0 && (
                <span style={css(`position:absolute;top:13px;right:50%;width:100%;height:2px;background:${!rto && i <= stepIdx ? 'var(--ag-crimson)' : 'var(--ag-border)'};`)} />
              )}
              <span style={css(`position:relative;z-index:1;width:27px;height:27px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:${done ? 'var(--ag-crimson)' : 'var(--ag-surface-2)'};border:2px solid ${done || current ? 'var(--ag-crimson)' : 'var(--ag-border)'};`)}>
                <span aria-hidden="true" style={css(`font-family:'Material Symbols Outlined';font-size:15px;color:${done ? '#fff' : 'var(--ag-muted)'};`)}>{step.icon}</span>
              </span>
              <span style={css(`font-size:9px;font-weight:700;margin-top:5px;text-align:center;line-height:1.2;color:${done || current ? 'var(--ag-ink)' : 'var(--ag-muted)'};`)}>{step.label}</span>
            </div>
          );
        })}
      </div>

      {rto && (
        <div style={css('margin-top:12px;font-size:12.5px;font-weight:700;color:var(--ag-warn-text);line-height:1.5;')}>
          {lastStatus === 'rto'
            ? 'The parcel is being returned to the shop.'
            : 'The courier reported a problem delivering this parcel.'}
        </div>
      )}

      <div style={css('display:flex;gap:22px;margin-top:16px;')}>
        <div>
          <div style={css('font-size:10.5px;font-weight:800;color:var(--ag-muted);letter-spacing:.04em;')}>BOOKED ON</div>
          <div style={css('font-size:12.5px;font-weight:700;margin-top:2px;')}>{formatOrderDateTime(shipment.shipped_at) || '—'}</div>
        </div>
        <div>
          <div style={css('font-size:10.5px;font-weight:800;color:var(--ag-muted);letter-spacing:.04em;')}>EST. DELIVERY</div>
          <div style={css('font-size:12.5px;font-weight:700;margin-top:2px;')}>{deliveryEstimate(shipment.shipped_at) || '—'}</div>
        </div>
        {shipment.courier_name && (
          <div>
            <div style={css('font-size:10.5px;font-weight:800;color:var(--ag-muted);letter-spacing:.04em;')}>COURIER</div>
            <div style={css('font-size:12.5px;font-weight:700;margin-top:2px;')}>{shipment.courier_name}{shipment.awb ? ` · ${shipment.awb}` : ''}</div>
          </div>
        )}
      </div>

      <div style={css('font-size:11px;font-weight:800;color:var(--ag-muted);letter-spacing:.05em;margin-top:16px;margin-bottom:2px;')}>SCAN HISTORY</div>
      {events && events.length > 0 ? (
        <div style={css('margin-top:12px;')}>
          {events.map((ev, i) => (
            <div key={ev.id} style={css('display:flex;gap:11px;')}>
              <div style={css('display:flex;flex-direction:column;align-items:center;')}>
                <span style={css(`width:9px;height:9px;flex:none;border-radius:50%;margin-top:4px;background:${i === 0 ? 'var(--ag-crimson)' : 'var(--ag-border)'};`)} />
                {i < events.length - 1 && <span style={css('flex:1;width:2px;background:var(--ag-border);margin:2px 0;')} />}
              </div>
              <div style={css('padding-bottom:13px;min-width:0;')}>
                <div style={css('font-weight:700;font-size:13px;line-height:1.35;')}>{ev.raw_status}</div>
                <div style={css('font-size:11.5px;color:var(--ag-muted);margin-top:1px;')}>
                  {[ev.location, formatOrderDateTime(ev.occurred_at ?? ev.created_at)].filter(Boolean).join(' · ')}
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div style={css('margin-top:8px;font-size:12.5px;color:var(--ag-muted);line-height:1.5;')}>
          The courier has the booking. Each scan — picked up, in transit, out for delivery, delivered — will appear here as it happens.
        </div>
      )}
    </div>
  );
}
