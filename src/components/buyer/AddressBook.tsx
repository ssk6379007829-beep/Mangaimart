import { useState } from 'react';
import { css } from '@/lib/css';
import { useShop } from '@/state/ShopContext';
import { AddressSheet } from '@/components/buyer/AddressSheet';
import type { SavedAddress } from '@/lib/addressBook';

/**
 * The buyer's saved addresses as a list of cards (migration 0134).
 *
 * Two uses, one component:
 *  • `selectable` (checkout) — each card is a radio the buyer picks from, which
 *    sets the address the order ships to (`selectAddress` → `guest`).
 *  • management (Profile) — the same cards with edit / delete / set-default, no
 *    selection.
 *
 * Add / edit open the shared `AddressSheet`. Delete asks for confirmation inline
 * rather than with a browser dialog, so it matches the rest of the app.
 */
export function AddressBook({ selectable = false }: { selectable?: boolean }) {
  const { addresses, selectedAddressId, selectAddress, removeAddress, setAddressDefault, showToast } = useShop();
  const [editing, setEditing] = useState<SavedAddress | null>(null);
  const [adding, setAdding] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  const labelIcon = (l: SavedAddress['label']) => (l === 'Home' ? 'home' : l === 'Work' ? 'work' : 'location_on');

  const remove = (id: string) => {
    removeAddress(id);
    setConfirmingId(null);
    showToast('Address removed');
  };

  return (
    <div style={css('display:flex;flex-direction:column;gap:11px;')}>
      {addresses.length === 0 && (
        <div style={css('display:flex;align-items:center;gap:12px;border:1px solid var(--ag-surface-3);background:var(--ag-surface-2);border-radius:16px;padding:16px;')}>
          <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:24px;color:var(--ag-crimson);flex:none;")}>location_off</span>
          <div style={css('font-size:13px;font-weight:700;color:var(--ag-ink-2);line-height:1.5;')}>
            No saved addresses yet.<br />
            <span style={css('font-weight:600;color:var(--ag-muted);')}>Add one below — we&rsquo;ll remember it for next time.</span>
          </div>
        </div>
      )}
      {addresses.map((a) => {
        const picked = selectable && a.id === selectedAddressId;
        const confirming = confirmingId === a.id;
        return (
          <div
            key={a.id}
            onClick={selectable && !confirming ? () => selectAddress(a.id) : undefined}
            style={css(`border:1.5px solid ${picked ? 'var(--ag-crimson)' : 'var(--ag-surface-3)'};background:${picked ? 'var(--ag-surface-2)' : 'var(--ag-surface)'};border-radius:16px;padding:15px 16px;cursor:${selectable && !confirming ? 'pointer' : 'default'};`)}
          >
            <div style={css('display:flex;align-items:flex-start;gap:12px;')}>
              {selectable && (
                <span aria-hidden="true" style={css(`font-family:'Material Symbols Outlined';font-size:22px;flex:none;margin-top:1px;color:${picked ? 'var(--ag-crimson)' : 'var(--ag-muted)'};`)}>
                  {picked ? 'radio_button_checked' : 'radio_button_unchecked'}
                </span>
              )}
              <div style={css('flex:1;min-width:0;')}>
                <div style={css('display:flex;align-items:center;gap:8px;flex-wrap:wrap;')}>
                  <span style={css('display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.04em;color:var(--ag-crimson);background:var(--ag-surface-2);border-radius:8px;padding:3px 9px;')}>
                    <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:15px;")}>{labelIcon(a.label)}</span>
                    {a.label}
                  </span>
                  {a.isDefault && (
                    <span style={css('font-size:10.5px;font-weight:800;text-transform:uppercase;letter-spacing:.04em;color:var(--ag-good);')}>Default</span>
                  )}
                </div>
                <div style={css('font-weight:800;font-size:14.5px;color:var(--ag-ink);margin-top:8px;')}>
                  {a.name} <span style={css('font-variant-numeric:tabular-nums;font-weight:700;color:var(--ag-muted);font-size:13px;')}>· +91 {a.phone}</span>
                </div>
                <div style={css('font-size:13px;color:var(--ag-ink-2);line-height:1.5;margin-top:3px;overflow-wrap:anywhere;')}>
                  {a.address}, {a.city} — <span style={css('font-variant-numeric:tabular-nums;font-weight:700;')}>{a.pincode}</span>
                </div>

                {confirming ? (
                  <div style={css('display:flex;align-items:center;gap:10px;margin-top:12px;')}>
                    <span style={css('font-size:12.5px;font-weight:700;color:var(--ag-danger-text);')}>Remove this address?</span>
                    <button onClick={(e) => { e.stopPropagation(); remove(a.id); }} style={css('border:none;background:var(--ag-danger-text);color:#fff;border-radius:10px;padding:7px 13px;font-weight:800;font-size:12px;cursor:pointer;')}>Remove</button>
                    <button onClick={(e) => { e.stopPropagation(); setConfirmingId(null); }} style={css('border:none;background:none;color:var(--ag-muted);font-weight:800;font-size:12px;cursor:pointer;')}>Cancel</button>
                  </div>
                ) : (
                  <div style={css('display:flex;align-items:center;gap:16px;margin-top:12px;')}>
                    <button
                      onClick={(e) => { e.stopPropagation(); setEditing(a); }}
                      style={css('display:inline-flex;align-items:center;gap:5px;border:none;background:none;color:var(--ag-crimson);font-weight:800;font-size:12.5px;cursor:pointer;padding:0;')}
                    >
                      <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:17px;")}>edit</span>Edit
                    </button>
                    {!a.isDefault && (
                      <button
                        onClick={(e) => { e.stopPropagation(); setAddressDefault(a.id); showToast('Default address updated'); }}
                        style={css('display:inline-flex;align-items:center;gap:5px;border:none;background:none;color:var(--ag-ink-2);font-weight:800;font-size:12.5px;cursor:pointer;padding:0;')}
                      >
                        <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:17px;")}>star</span>Set default
                      </button>
                    )}
                    <button
                      onClick={(e) => { e.stopPropagation(); setConfirmingId(a.id); }}
                      style={css('display:inline-flex;align-items:center;gap:5px;border:none;background:none;color:var(--ag-muted);font-weight:800;font-size:12.5px;cursor:pointer;padding:0;')}
                    >
                      <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:17px;")}>delete</span>Delete
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })}

      <button
        onClick={() => setAdding(true)}
        style={css('display:flex;align-items:center;justify-content:center;gap:9px;height:52px;border:1.5px dashed var(--ag-crimson);background:none;color:var(--ag-crimson);border-radius:16px;font-weight:800;font-size:14px;cursor:pointer;')}
      >
        <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:21px;")}>add_location_alt</span>
        Add a new address
      </button>

      {adding && <AddressSheet onClose={() => setAdding(false)} />}
      {editing && <AddressSheet initial={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}
