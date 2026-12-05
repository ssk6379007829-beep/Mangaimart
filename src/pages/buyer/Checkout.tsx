import { useEffect, useMemo, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { css } from '@/lib/css';
import { useShop } from '@/state/ShopContext';
import { useCatalog } from '@/state/CatalogContext';
import { usePageMeta } from '@/lib/pageMeta';
import { checkServiceability } from '@/data/shipments';
import { nameOk, phoneOk, pincodeOk } from '@/lib/buyerDetails';
import { fmt } from '@/data/demo';
import { deliveryEtaLabel, shopFulfilment } from '@/lib/fulfilment';
import { AddressBook } from '@/components/buyer/AddressBook';

export function Checkout() {
  const navigate = useNavigate();
  const { cart, subtotal, discount, shipFee, total, guest, showToast, undeliverable, buyerPlace } = useShop();
  const { productById, boutiques } = useCatalog();
  const [touched, setTouched] = useState(false);
  usePageMeta({ title: 'Checkout', description: 'Confirm your delivery details and place your MangaiMart order.' });

  // Delivery addresses are the buyer's saved address book (migration 0134).
  // Checkout always picks from it — pick a saved one, or add a new one right here,
  // which saves it for next time. Choosing an address mirrors its fields into
  // `guest`, which is what the validation and totals below read.

  // Nothing to check out. Deep-linking (or emptying the bag in another tab) used
  // to leave a full delivery form quoting a ₹0 total with a live "Continue to
  // payment" button — a dead end that only fails at the payment step.
  const bagIsEmpty = Object.keys(cart).length === 0;

  // The boutiques actually in the bag — checkout becomes one order per
  // boutique, so each one's own delivery setting (not a single generic
  // line) is what the buyer needs to see before paying.
  const cartBoutiques = useMemo(() => {
    const ids = new Set<string>();
    const list: typeof boutiques = [];
    for (const id of Object.keys(cart)) {
      const p = productById(id);
      if (!p) continue;
      const b = p.boutiqueId ? boutiques.find((x) => x.id === p.boutiqueId) : boutiques.find((x) => x.name === p.boutique);
      if (!b || ids.has(b.id)) continue;
      ids.add(b.id);
      list.push(b);
    }
    return list;
  }, [cart, productById, boutiques]);

  /**
   * What this boutique's despatch will cost the buyer.
   *
   * Delivery is each boutique's own charge, waived once that boutique's goods
   * reach whatever threshold it set (migration 0076, `@/lib/pricing`). This
   * block prints `shipFee` — the bag's total delivery across every boutique in
   * it — which is by construction the number the summary below charges. It used
   * to print the seller's raw `delivery_charge` while the summary charged a
   * platform fee, so a buyer read "lilium · ₹150 delivery" immediately above a
   * line that said FREE. Both numbers now come from the same calculation.
   *
   * It also no longer reports `boutiques.delivery_available` as "Store pickup
   * only". That flag records whether the *seller* runs their own delivery; it
   * has no bearing on the buyer, because MangaiMart ships every order through
   * its logistics partners regardless (delivery policy, "Where we deliver").
   * Surfacing it here put "Store pickup only" under the heading "Where should we
   * deliver?", beside an address form, above a ₹79 delivery charge — three
   * statements the buyer cannot reconcile, on the screen where they are deciding
   * whether to trust us with money. The flag still shows to sellers and admins,
   * where it means something.
   */
  const deliveryLine = () =>
    !buyerPlace ? 'Delivery priced from your pincode' : shipFee === 0 ? 'Free delivery' : `${fmt(shipFee)} delivery`;

  const errors = {
    name: !nameOk(guest.name),
    phone: !phoneOk(guest.phone),
    address: guest.address.trim().length < 5,
    city: guest.city.trim().length < 2,
    pincode: !pincodeOk(guest.pincode),
  };
  const invalid = errors.name || errors.phone || errors.address || errors.city || errors.pincode;

  /**
   * Which boutiques in the bag no courier will deliver from, to this pincode.
   *
   * Checked against Shiprocket's aggregated serviceability (the only real
   * source — DTDC's own API can't answer it). Fails OPEN: an outage or a shop
   * with no origin pincode is treated as "can't tell", never as blocked, so a
   * serviceability hiccup never stops a sale the couriers could actually carry.
   */
  const [courierBlockedShops, setCourierBlockedShops] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    const dest = (guest.pincode ?? '').replace(/\D/g, '');
    if (dest.length !== 6 || cartBoutiques.length === 0) { setCourierBlockedShops([]); return; }
    void (async () => {
      const names = await Promise.all(
        cartBoutiques.map(async (b) => {
          const origin = (b.pincode ?? '').replace(/\D/g, '');
          if (origin.length !== 6) return null; // no origin to check from → don't block
          const r = await checkServiceability(origin, dest);
          return r.serviceable === false ? b.name : null;
        }),
      );
      if (live) setCourierBlockedShops(names.filter((n): n is string => !!n));
    })();
    return () => { live = false; };
  }, [guest.pincode, cartBoutiques]);

  const courierUndeliverable = courierBlockedShops.length > 0
    ? `No courier delivers to PIN ${guest.pincode} from ${courierBlockedShops.join(', ')}. Please try a different delivery pincode.`
    : null;

  const continueToPayment = () => {
    if (invalid) {
      setTouched(true);
      showToast('Select a delivery address, or add one, to continue', 'warning');
      return;
    }
    // A boutique in the bag does not reach this pincode. Stopping here rather
    // than at the payment screen means the buyer is told before they have
    // chosen how to pay, and the server refuses the same order anyway.
    if (undeliverable) {
      showToast(undeliverable, 'error');
      return;
    }
    // No courier serves this lane — caught before payment, the same way the
    // seller's own zone block is. Fails open: only a definite `false` blocks.
    if (courierUndeliverable) {
      showToast(courierUndeliverable, 'error');
      return;
    }
    navigate('/payment');
  };

  if (bagIsEmpty) return <Navigate to="/cart" replace />;

  return (
    <div style={css('min-height:100%;background:var(--ag-bg);padding-bottom:20px;')}>
      <div style={css('max-width:980px;margin:0 auto;')}>
        <div style={css('padding:4px 0 2px;')}>
          <div className="agx-eyebrow" style={css('font-size:10.5px;color:var(--ag-crimson);')}>Step 2 of 3 · Delivery</div>
          <h1 style={css("font-family:var(--ag-display);font-weight:700;font-size:clamp(28px,3vw,40px);line-height:1.05;margin:4px 0 0;")}>Where should we deliver?</h1>
        </div>

        <div className="agx-cart-grid" style={css('display:grid;gap:22px;align-items:start;margin-top:18px;')}>
          <div style={css('background:var(--ag-surface);border:1px solid var(--ag-surface-3);border-radius:22px;padding:22px;box-shadow:0 14px 32px -28px rgba(107,20,54,.5);display:flex;flex-direction:column;gap:15px;')}>
            {/* Checkout always uses the saved address book (migration 0134): pick
                a saved address or add a new one here — the one you add is saved for
                next time. Choosing an address mirrors its fields into `guest`, so
                the validation and totals follow the picker. */}
            <AddressBook selectable />
            {/* Consent for the WhatsApp order updates (migration 0090). No tick-box:
                consent is implied by placing the order, stated plainly at the point
                the number is handed over, with the way out named. */}
            <span style={css('display:block;font-size:11.5px;font-weight:600;color:var(--ag-muted);line-height:1.5;')}>
              We&rsquo;ll send order updates to your mobile number on WhatsApp. Reply STOP any time to opt out.
            </span>
            <div>
              <div className="agx-eyebrow" style={css('font-size:10px;color:var(--ag-muted);')}>Delivery{cartBoutiques.length > 1 ? ` · ${cartBoutiques.length} boutiques` : ''}</div>

              {/* A shop in the bag does not reach this pincode. Stated where the
                  address was just typed, because changing one of those two is
                  the only way forward — and said before the buyer picks a
                  payment method, not after. */}
              {undeliverable && (
                <div style={css('display:flex;gap:11px;align-items:flex-start;margin-top:9px;padding:13px 15px;border-radius:15px;border:1.5px solid var(--ag-danger-text);background:var(--ag-surface-2);')}>
                  <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';color:var(--ag-danger-text);font-size:20px;")}>wrong_location</span>
                  <span style={css('flex:1;min-width:0;font-size:12.5px;font-weight:700;color:var(--ag-danger-text);line-height:1.55;')}>{undeliverable}</span>
                </div>
              )}

              {/* No courier serves this pincode (Shiprocket serviceability).
                  Separate from the seller's own zone block above. */}
              {!undeliverable && courierUndeliverable && (
                <div style={css('display:flex;gap:11px;align-items:flex-start;margin-top:9px;padding:13px 15px;border-radius:15px;border:1.5px solid var(--ag-danger-text);background:var(--ag-surface-2);')}>
                  <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';color:var(--ag-danger-text);font-size:20px;")}>local_shipping</span>
                  <span style={css('flex:1;min-width:0;font-size:12.5px;font-weight:700;color:var(--ag-danger-text);line-height:1.55;')}>{courierUndeliverable}</span>
                </div>
              )}

              <div style={css('display:flex;flex-direction:column;gap:8px;margin-top:9px;')}>
                {cartBoutiques.map((b) => (
                  <div key={b.id} style={css('display:flex;align-items:center;gap:12px;border:1.5px solid #D6336C;background:var(--ag-surface-2);border-radius:15px;padding:13px 15px;')}>
                    <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';color:#D6336C;")}>local_shipping</span>
                    <div style={css('flex:1;min-width:0;')}>
                      <div style={css('font-weight:800;font-size:14px;color:var(--ag-crimson);')}>
                        {b.name}{cartBoutiques.length > 1 ? '' : ' · ' + deliveryLine()}
                      </div>
                      <div style={css('color:var(--ag-muted);font-size:12px;margin-top:3px;')}>
                        {/* Each shop's own dispatch time (migration 0078), not
                            one platform estimate for the whole marketplace —
                            this is the screen where a buyer decides whether the
                            piece will arrive in time. */}
                        {deliveryEtaLabel(shopFulfilment(b))}{b.deliveryAreas ? ` · Delivers to ${b.deliveryAreas}` : ''}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="agx-cart-sticky" style={css('background:var(--ag-surface);border:1px solid var(--ag-surface-3);border-radius:22px;padding:20px;box-shadow:0 20px 44px -30px rgba(107,20,54,.55);position:sticky;top:80px;')}>
            <div style={css("font-weight:700;font-size:20px;")}>Summary</div>
            <div style={css('display:flex;flex-direction:column;gap:11px;margin-top:16px;font-size:14px;')}>
              <div style={css('display:flex;justify-content:space-between;color:var(--ag-ink-2);')}><span>Subtotal</span><span style={css('font-weight:700;')}>{fmt(subtotal)}</span></div>
              {discount > 0 && (
                <div style={css('display:flex;justify-content:space-between;color:var(--ag-good);')}><span>Discount</span><span style={css('font-weight:800;')}>– {fmt(discount)}</span></div>
              )}
              <div style={css('display:flex;justify-content:space-between;color:var(--ag-ink-2);')}>
                <span>Delivery{buyerPlace ? '' : ' (estimate)'}</span>
                <span style={css('font-weight:800;color:var(--ag-good);')}>{shipFee === 0 ? 'FREE' : fmt(shipFee)}</span>
              </div>
              {/* Delivery is priced by distance, so until the pincode above is
                  filled in this row is each shop's furthest rate — it can only
                  fall once we know where the parcel is going, never rise. */}
              {!buyerPlace && (
                <div style={css('font-size:11.5px;color:var(--ag-muted);font-weight:600;line-height:1.5;')}>
                  Enter your pincode above for the exact delivery charge.
                </div>
              )}
            </div>
            <div style={css('height:1px;background:var(--ag-surface-3);margin:16px 0;')} />
            <div style={css('display:flex;justify-content:space-between;align-items:baseline;')}>
              <span style={css('font-weight:800;')}>Total</span>
              <span style={css("font-variant-numeric:tabular-nums;font-weight:700;color:var(--ag-crimson);font-size:26px;")}>{fmt(total)}</span>
            </div>
            {touched && invalid && (
              <div style={css('color:#C0455E;font-size:12px;font-weight:700;margin-top:16px;text-align:center;')}>
                Select a delivery address above, or add a new one, to continue.
              </div>
            )}
            <button onClick={continueToPayment} style={css(`width:100%;height:54px;margin-top:${touched && invalid ? '10px' : '18px'};border:none;border-radius:15px;background:linear-gradient(135deg,#D6336C,#B02454);color:#fff;font-weight:800;font-size:15px;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px;box-shadow:0 16px 34px -16px rgba(214,51,108,.85);`)}>
              Continue to payment<span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:20px;")}>arrow_forward</span>
            </button>
            <div style={css('text-align:center;font-size:11.5px;line-height:1.5;color:var(--ag-muted);font-weight:600;margin-top:11px;')}>
              By placing your order you agree to our{' '}
              <a href="/terms" target="_blank" rel="noopener noreferrer" style={css('font-weight:800;color:var(--ag-crimson);text-decoration:underline;')}>Terms</a>,{' '}
              <a href="/return-refund-policy" target="_blank" rel="noopener noreferrer" style={css('font-weight:800;color:var(--ag-crimson);text-decoration:underline;')}>Return &amp; Refund</a> and{' '}
              <a href="/cancellation-policy" target="_blank" rel="noopener noreferrer" style={css('font-weight:800;color:var(--ag-crimson);text-decoration:underline;')}>Cancellation</a> policies.
            </div>
            <button onClick={() => navigate('/cart')} style={css('width:100%;height:44px;margin-top:9px;border:none;background:none;cursor:pointer;color:var(--ag-muted);font-weight:800;font-size:13px;')}>Back to bag</button>
          </div>
        </div>
      </div>
    </div>
  );
}
