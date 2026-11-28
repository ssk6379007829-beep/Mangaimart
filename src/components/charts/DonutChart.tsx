import { useState } from 'react';
import { css } from '@/lib/css';

/**
 * An interactive donut (composition) chart in inline SVG — no chart library, in
 * keeping with the rest of the app.
 *
 * Follows the dataviz rules: categorical colours assigned in fixed order by the
 * caller (never cycled), a 2px gap between segments, a legend always present, and
 * a hover layer by default — hovering a segment (or its legend row) highlights it
 * and shows its exact value and share in the centre. Labels/values wear the
 * app's text inks; only the ring carries colour. Works in light and dark via the
 * `--ag-*` tokens.
 */

export type DonutSegment = { label: string; value: number; color: string };

export function DonutChart({
  segments, centerLabel, formatValue = (n) => String(n), size = 168, thickness = 24, emptyLabel = 'No data',
}: {
  segments: DonutSegment[];
  centerLabel?: string;
  formatValue?: (n: number) => string;
  size?: number;
  thickness?: number;
  emptyLabel?: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const shown = segments.filter((s) => s.value > 0);
  const total = shown.reduce((s, x) => s + x.value, 0);

  const r = (size - thickness) / 2;
  const cx = size / 2;
  const C = 2 * Math.PI * r;
  const GAP = shown.length > 1 ? 2 : 0;

  let acc = 0;
  const arcs = shown.map((seg) => {
    const frac = total > 0 ? seg.value / total : 0;
    const dash = Math.max(0, frac * C - GAP);
    const offset = -acc * C;
    acc += frac;
    return { seg, dash, offset, frac };
  });

  const active = hover != null ? shown[hover] : null;
  const pct = (v: number) => (total > 0 ? Math.round((v / total) * 100) : 0);

  return (
    <div style={css('display:flex;align-items:center;gap:20px;flex-wrap:wrap;')}>
      <div style={css(`position:relative;flex:none;width:${size}px;height:${size}px;`)}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={centerLabel ?? 'Donut chart'}>
          {total === 0 ? (
            <circle cx={cx} cy={cx} r={r} fill="none" stroke="var(--ag-surface-2)" strokeWidth={thickness} />
          ) : (
            arcs.map((a, i) => (
              <circle
                key={i}
                cx={cx}
                cy={cx}
                r={r}
                fill="none"
                stroke={a.seg.color}
                strokeWidth={hover === i ? thickness + 5 : thickness}
                strokeDasharray={`${a.dash} ${C - a.dash}`}
                strokeDashoffset={a.offset}
                transform={`rotate(-90 ${cx} ${cx})`}
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
                style={css(`cursor:pointer;transition:stroke-width .12s ease,opacity .12s ease;opacity:${hover === null || hover === i ? 1 : 0.35};`)}
              />
            ))
          )}
        </svg>
        {/* Centre read-out */}
        <div style={css('position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;pointer-events:none;text-align:center;padding:0 10px;')}>
          {total === 0 ? (
            <div style={css('font-size:12.5px;color:var(--ag-muted);font-weight:700;')}>{emptyLabel}</div>
          ) : active ? (
            <>
              <div style={css('font-size:16px;font-weight:800;font-variant-numeric:tabular-nums;line-height:1.1;')}>{formatValue(active.value)}</div>
              <div style={css('font-size:11px;font-weight:700;color:var(--ag-muted);margin-top:2px;max-width:100%;overflow:hidden;text-overflow:ellipsis;')}>{active.label}</div>
              <div style={css('font-size:11px;font-weight:800;color:var(--ag-crimson);margin-top:1px;')}>{pct(active.value)}%</div>
            </>
          ) : (
            <>
              <div style={css('font-size:17px;font-weight:800;font-variant-numeric:tabular-nums;line-height:1.1;')}>{formatValue(total)}</div>
              {centerLabel && <div style={css('font-size:11px;font-weight:700;color:var(--ag-muted);margin-top:2px;')}>{centerLabel}</div>}
            </>
          )}
        </div>
      </div>

      {/* Legend — always present; doubles as the hover control. */}
      <div style={css('flex:1;min-width:150px;display:flex;flex-direction:column;gap:7px;')}>
        {shown.length === 0 && <div style={css('font-size:12.5px;color:var(--ag-muted);')}>{emptyLabel}</div>}
        {shown.map((seg, i) => (
          <div
            key={seg.label}
            onMouseEnter={() => setHover(i)}
            onMouseLeave={() => setHover(null)}
            style={css(`display:flex;align-items:center;gap:9px;cursor:pointer;border-radius:8px;padding:2px 4px;background:${hover === i ? 'var(--ag-surface-2)' : 'transparent'};`)}
          >
            <span style={css(`width:11px;height:11px;flex:none;border-radius:3px;background:${seg.color};`)} />
            <span style={css('flex:1;min-width:0;font-size:12.5px;font-weight:600;color:var(--ag-label);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;')}>{seg.label}</span>
            <span style={css('font-size:12.5px;font-weight:800;font-variant-numeric:tabular-nums;')}>{formatValue(seg.value)}</span>
            <span style={css('font-size:11px;font-weight:700;color:var(--ag-muted);width:34px;text-align:right;')}>{pct(seg.value)}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}
