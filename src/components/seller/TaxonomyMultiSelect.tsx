import { useMemo, useState } from 'react';
import { css } from '@/lib/css';
import { useDismissOnEscape } from '@/hooks/useDismissOnEscape';
import { useShop } from '@/state/ShopContext';
import { useTaxonomy } from '@/state/TaxonomyContext';
import { requestTaxonomy, KIND_LABEL, type TaxonomyKind } from '@/data/taxonomy';

/**
 * The multi-select sibling of {@link TaxonomySelect}, for a vocabulary where a
 * product can carry SEVERAL values — occasion (migration 0131). A saree is
 * realistically "Wedding AND Reception AND Festive", and a buyer finds it under
 * each one it holds.
 *
 * Same contract as its single-value twin: pick from the managed list, or request
 * a new term (which the product sells under immediately while the browse facet
 * waits for admin approval). Chosen values show as removable chips above the
 * dropdown; picking an already-chosen one toggles it off.
 */

const TRIGGER =
  'width:100%;margin-top:8px;border:1.5px solid var(--ag-border);background:var(--ag-surface);border-radius:13px;padding:0 14px;height:50px;font-size:14px;font-weight:600;color:var(--ag-ink);box-sizing:border-box;font-family:inherit;cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:10px;text-align:left;';
const SEARCH_INPUT =
  'width:100%;border:1.5px solid var(--ag-border);background:var(--ag-surface-2);border-radius:11px;padding:0 12px;height:42px;font-size:14px;font-weight:600;font-family:inherit;color:var(--ag-ink);box-sizing:border-box;';
const LABEL = 'display:block;font-size:13px;font-weight:700;color:var(--ag-label);';
const ERR = 'display:block;margin-top:4px;font-size:12px;font-weight:700;color:var(--ag-danger-text);';
const HINT = 'display:block;margin-top:5px;font-size:12px;font-weight:600;color:var(--ag-muted);line-height:1.5;';

export function TaxonomyMultiSelect({
  kind,
  label,
  values,
  onChange,
  error,
  hint,
  boutiqueId,
}: {
  kind: TaxonomyKind;
  label: string;
  /** The chosen terms. */
  values: string[];
  onChange: (next: string[]) => void;
  error?: string;
  hint?: string;
  boutiqueId?: string;
}) {
  const { showToast } = useShop();
  const { names, myRequests, reload } = useTaxonomy();
  const [open, setOpen] = useState(false);
  useDismissOnEscape(() => setOpen(false), open);
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);

  const approved = names(kind);
  const kindLabel = KIND_LABEL[kind].toLowerCase();

  const has = (name: string) => values.some((v) => v.toLowerCase() === name.toLowerCase());

  /** This seller's own pending requests for this vocabulary. */
  const pending = useMemo(
    () => myRequests.filter((r) => r.kind === kind && r.status === 'pending').map((r) => r.name),
    [myRequests, kind],
  );

  // Approved terms, this seller's pending ones, and any already-chosen value not
  // in either list (a product saved before the term existed) — so opening the
  // edit form never silently drops an occasion it can't find a row for.
  const options = useMemo(() => {
    const seen = new Set<string>();
    const out: { name: string; note?: string }[] = [];
    for (const n of approved) {
      if (seen.has(n.toLowerCase())) continue;
      seen.add(n.toLowerCase());
      out.push({ name: n });
    }
    for (const n of pending) {
      if (seen.has(n.toLowerCase())) continue;
      seen.add(n.toLowerCase());
      out.push({ name: n, note: 'awaiting approval' });
    }
    for (const n of values) {
      if (seen.has(n.toLowerCase())) continue;
      seen.add(n.toLowerCase());
      out.push({ name: n, note: 'not in the list yet' });
    }
    return out;
  }, [approved, pending, values]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? options.filter((o) => o.name.toLowerCase().includes(q)) : options;
  }, [options, query]);

  const toggle = (name: string) => {
    if (has(name)) onChange(values.filter((v) => v.toLowerCase() !== name.toLowerCase()));
    else onChange([...values, name]);
  };

  const remove = (name: string) => onChange(values.filter((v) => v.toLowerCase() !== name.toLowerCase()));

  const submitRequest = async () => {
    const name = draft.trim();
    if (name.length < 2) {
      showToast('Enter at least two characters', 'warning');
      return;
    }
    setBusy(true);
    try {
      const { duplicate } = await requestTaxonomy({ kind, name, boutiqueId });
      if (!has(name)) onChange([...values, name]);
      setAdding(false);
      setDraft('');
      showToast(
        duplicate
          ? `“${name}” already exists — added it for you`
          : `“${name}” sent to MangaiMart for approval`,
      );
      reload();
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Could not send the request', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <label style={css(LABEL)}>{label}</label>

      {/* Chosen occasions, each removable. */}
      {values.length > 0 && (
        <div style={css('display:flex;flex-wrap:wrap;gap:7px;margin-top:8px;')}>
          {values.map((name) => (
            <span
              key={name}
              style={css('display:inline-flex;align-items:center;gap:6px;border:1.5px solid var(--ag-crimson);background:var(--ag-surface-2);border-radius:999px;padding:6px 8px 6px 12px;font-size:12.5px;font-weight:700;color:var(--ag-crimson);')}
            >
              {name}
              <button
                type="button"
                onClick={() => remove(name)}
                aria-label={`Remove ${name}`}
                style={css('border:none;background:none;padding:0;cursor:pointer;display:flex;align-items:center;color:var(--ag-crimson);')}
              >
                <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:17px;")}>close</span>
              </button>
            </span>
          ))}
        </div>
      )}

      <div style={css('position:relative;')}>
        <button
          type="button"
          onClick={() => { setOpen((o) => !o); setQuery(''); }}
          style={css(`${TRIGGER}${error ? 'border-color:var(--ag-danger-text);' : ''}`)}
        >
          <span style={css('color:var(--ag-muted-soft);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;')}>
            {values.length ? `Add another ${kindLabel}…` : `Select ${kindLabel}…`}
          </span>
          <span aria-hidden="true" style={css(`font-family:'Material Symbols Outlined';font-size:20px;color:var(--ag-crimson);transition:transform .15s;transform:rotate(${open ? 180 : 0}deg);`)}>expand_more</span>
        </button>

        {open && (
          <>
            <div onClick={() => setOpen(false)} style={css('position:fixed;inset:0;z-index:40;')} />
            <div style={css('position:absolute;left:0;right:0;top:calc(100% + 6px);z-index:41;background:var(--ag-surface);border:1.5px solid var(--ag-border);border-radius:14px;box-shadow:0 22px 48px -22px rgba(107,20,54,.55);overflow:hidden;')}>
              <div style={css('padding:8px;border-bottom:1px solid var(--ag-border-soft);')}>
                <input
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setOpen(false);
                    if (e.key === 'Enter' && filtered[0]) { e.preventDefault(); toggle(filtered[0].name); }
                  }}
                  placeholder={`Search ${kindLabel}…`}
                  style={css(SEARCH_INPUT)}
                />
              </div>
              <div style={css('max-height:236px;overflow-y:auto;padding:5px;')}>
                {filtered.length === 0 ? (
                  <div style={css('padding:16px 12px;text-align:center;font-size:12.5px;font-weight:600;color:var(--ag-muted);line-height:1.5;')}>
                    No {kindLabel} matches “{query.trim()}”.
                  </div>
                ) : (
                  filtered.map((o) => {
                    const on = has(o.name);
                    return (
                      <button
                        key={o.name}
                        type="button"
                        onClick={() => toggle(o.name)}
                        style={css(`width:100%;display:flex;align-items:center;gap:10px;padding:10px 11px;border:none;border-radius:9px;background:${on ? 'var(--ag-surface-2)' : 'none'};cursor:pointer;font-family:inherit;text-align:left;`)}
                      >
                        <span aria-hidden="true" style={css(`font-family:'Material Symbols Outlined';font-size:19px;color:${on ? 'var(--ag-crimson)' : 'var(--ag-muted-soft)'};`)}>
                          {on ? 'check_box' : 'check_box_outline_blank'}
                        </span>
                        <span style={css('flex:1;min-width:0;font-size:13.5px;font-weight:700;color:var(--ag-ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;')}>
                          {o.name}{o.note ? ` · ${o.note}` : ''}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
              <button
                type="button"
                onClick={() => { setAdding(true); setDraft(query.trim()); setOpen(false); setQuery(''); }}
                style={css('width:100%;display:flex;align-items:center;gap:9px;padding:12px;border:none;border-top:1px solid var(--ag-border-soft);background:none;cursor:pointer;font-family:inherit;text-align:left;')}
              >
                <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:19px;color:var(--ag-crimson);")}>add_circle</span>
                <span style={css('font-size:13px;font-weight:800;color:var(--ag-crimson);')}>
                  {query.trim() ? `Request “${query.trim()}”` : `Add a new ${kindLabel}`}
                </span>
              </button>
            </div>
          </>
        )}
      </div>

      {error && <span style={css(ERR)}>{error}</span>}
      {hint && !error && <span style={css(HINT)}>{hint}</span>}

      {/* Inline request row — same as the single select's. */}
      {adding && (
        <div style={css('margin-top:8px;border:1.5px dashed var(--ag-border);background:var(--ag-surface-2);border-radius:13px;padding:12px;')}>
          <div style={css('font-size:12px;font-weight:700;color:var(--ag-crimson);')}>
            New {kindLabel}
          </div>
          <div style={css('display:flex;gap:8px;margin-top:8px;')}>
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && submitRequest()}
              autoFocus
              maxLength={40}
              placeholder="e.g. Sangeet"
              style={css('flex:1;min-width:0;border:1.5px solid var(--ag-border);background:var(--ag-surface);border-radius:11px;padding:0 12px;height:44px;font-size:14px;font-weight:600;font-family:inherit;color:var(--ag-ink);')}
            />
            <button className="agx-con-btn"
              type="button"
              onClick={submitRequest}
              disabled={busy}
              style={css(`flex:none;border:none;border-radius:11px;padding:0 18px;height:44px;color:#fff;font-weight:800;font-size:13px;font-family:inherit;cursor:${busy ? 'default' : 'pointer'};opacity:${busy ? 0.7 : 1};`)}
            >
              {busy ? 'Sending…' : 'Request'}
            </button>
            <button
              type="button"
              onClick={() => { setAdding(false); setDraft(''); }}
              style={css('flex:none;border:1.5px solid var(--ag-border);background:var(--ag-surface);border-radius:11px;width:44px;height:44px;cursor:pointer;display:flex;align-items:center;justify-content:center;')}
            >
              <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:19px;color:var(--ag-muted-soft);")}>close</span>
            </button>
          </div>
          <span style={css(HINT)}>
            Your product goes live under this name straight away. Once our team approves it, buyers can browse by it too.
          </span>
        </div>
      )}
    </div>
  );
}
