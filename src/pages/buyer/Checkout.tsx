import { useEffect, useMemo, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { css } from '@/lib/css';
import { useShop } from '@/state/ShopContext';
import { useCatalog } from '@/state/CatalogContext';
import { usePageMeta } from '@/lib/pageMeta';
import { checkServiceability } from '@/data/shipments';
import { nameOk, phoneOk, pincodeOk } from '@/lib/buyerDetails';
import { joinAddressParts, pickupAddressIssue, splitAddressParts } from '@/lib/shiprocketAddress';
import { fmt } from '@/data/demo';
import { deliveryEtaLabel, shopFulfilment } from '@/lib/fulfilment';
import { AddressBook } from '@/components/buyer/AddressBook';

export function Checkout() {
  const navigate = useNavigate();
  const { cart, subtotal, discount, shipFee, total, guest, setGuest, showToast, undeliverable, buyerPlace, addresses } = useShop();
  const { productById, boutiques } = useCatalog();
  const [touched, setTouched] = useState(false);
  usePageMeta({ title: 'Checkout', description: 'Confirm your delivery details and place your MangaiMart order.' });

  // The delivery address is entered in three guided parts — door/house number,
  // street & area, and an optional landmark — which combine into the one
  // `guest.address` string that is stored and sent to the courier. Splitting the
  // input (not the storage) is what gets a buyer to include a door number, which
  // is what makes a parcel findable. A returning buyer's saved address is split
  // back into its parts so the door number re-seeds the Door box rather than
  // being dumped into Street (see `splitAddressParts`).
  const [addrDoor, setAddrDoor] = useState(() => splitAddressParts(guest.address).door);
  const [addrStreet, setAddrStreet] = useState(() => splitAddressParts(guest.address).street);
  const [addrLandmark, setAddrLandmark] = useState('');
  useEffect(() => {
    setGuest({ address: joinAddressParts([addrDoor, addrStreet, addrLandmark]) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addrDoor, addrStreet, addrLandmark]);
  const addrHint = pickupAddressIssue(guest.address);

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
      showToast('Please fill in your delivery details', 'error');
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

  const errorRing = (bad: boolean) => (touched && bad ? '#E0748C' : 'var(--ag-border)');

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
            {/* A returning buyer with saved addresses picks one (migration 0134);
                the raw form below is the first-time / no-saved-address path. The
                picker writes the chosen address straight into `guest`, so the
                validation and totals below are unchanged either way. */}
            {addresses.length > 0 ? (
              <AddressBook selectable />
            ) : (
            <>
            <label style={css('font-size:12.5px;font-weight:800;color:var(--ag-label);')}>
              Full name
              <input value={guest.name} onChange={(e) => setGuest({ name: e.target.value })} placeholder="Your name" style={css(`display:block;width:100%;margin-top:7px;border:1.5px solid ${errorRing(errors.name)};background:var(--ag-bg);border-radius:14px;padding:0 15px;height:52px;font-size:15px;font-weight:600;color:var(--ag-ink);`)} />
            </label>
            <label style={css('font-size:12.5px;font-weight:800;color:var(--ag-label);')}>
              Mobile number
              <div className="agx-field" style={css(`display:flex;align-items:center;margin-top:7px;border:1.5px solid ${errorRing(errors.phone)};background:var(--ag-bg);border-radius:14px;padding:0 15px;height:52px;`)}>
                <span style={css('font-weight:800;color:var(--ag-muted);font-size:15px;')}>+91</span>
                <input value={guest.phone} onChange={(e) => setGuest({ phone: e.target.value.replace(/\D/g, '').slice(0, 10) })} inputMode="numeric" placeholder="10-digit number" style={css('border:none;background:none;flex:1;margin-left:10px;font-size:15px;font-weight:600;color:var(--ag-ink);min-width:0;')} />
              </div>
              {/* Consent for the WhatsApp order updates (migration 0090). There is
                  no tick-box: consent here is implied by placing the order, which
                  only holds up if the buyer was actually told — at the moment they
                  hand over the number, in plain words, with the way out named. */}
              <span style={css('display:block;margin-top:7px;font-size:11.5px;font-weight:600;color:var(--ag-muted);line-height:1.5;')}>
                We&rsquo;ll send order updates to this number on WhatsApp. Reply STOP any time to opt out.
              </span>
            </label>
            <div>
              <div style={css('display:flex;gap:14px;flex-wrap:wrap;')}>
                <label style={css('flex:0 0 130px;min-width:110px;font-size:12.5px;font-weight:800;color:var(--ag-label);')}>
                  Door / House no.
                  <input value={addrDoor} onChange={(e) => setAddrDoor(e.target.value)} placeholder="e.g. No.12" style={css(`display:block;width:100%;margin-top:7px;border:1.5px solid ${errorRing(errors.address)};background:var(--ag-bg);border-radius:14px;padding:0 15px;height:52px;font-size:15px;font-weight:600;color:var(--ag-ink);box-sizing:border-box;`)} />
                </label>
                <label style={css('flex:1;min-width:150px;font-size:12.5px;font-weight:800;color:var(--ag-label);')}>
                  Street &amp; area
                  <input value={addrStreet} onChange={(e) => setAddrStreet(e.target.value)} placeholder="Gandhi Street, Gandhipuram" style={css(`display:block;width:100%;margin-top:7px;border:1.5px solid ${errorRing(errors.address)};background:var(--ag-bg);border-radius:14px;padding:0 15px;height:52px;font-size:15px;font-weight:600;color:var(--ag-ink);box-sizing:border-box;`)} />
                </label>
              </div>
              <label style={css('display:block;margin-top:12px;font-size:12.5px;font-weight:800;color:var(--ag-label);')}>
                Landmark <span style={css('font-weight:600;color:var(--ag-muted);')}>· optional</span>
                <input value={addrLandmark} onChange={(e) => setAddrLandmark(e.target.value)} placeholder="near Bus Stand" style={css('display:block;width:100%;margin-top:7px;border:1.5px solid var(--ag-border);background:var(--ag-bg);border-radius:14px;padding:0 15px;height:52px;font-size:15px;font-weight:600;color:var(--ag-ink);box-sizing:border-box;')} />
              </label>
              {/* A soft nudge only — never blocks Pay. A door number and enough
                  detail is what makes the parcel findable at delivery. */}
              {touched && addrHint && (
                <div style={css('font-size:11.5px;color:var(--ag-warn-text);font-weight:700;line-height:1.5;margin-top:7px;')}>
                  Add a door/house number and street so the courier can find you — e.g. “No.12, Gandhi Street, Gandhipuram”.
                </div>
              )}
            </div>
            <div style={css('display:flex;gap:14px;flex-wrap:wrap;')}>
              <label style={css('flex:1;min-width:130px;font-size:12.5px;font-weight:800;color:var(--ag-label);')}>
                City
                <input value={guest.city} onChange={(e) => setGuest({ city: e.target.value })} placeholder="City" style={css(`display:block;width:100%;margin-top:7px;border:1.5px solid ${errorRing(errors.city)};background:var(--ag-bg);border-radius:14px;padding:0 15px;height:52px;font-size:15px;font-weight:600;color:var(--ag-ink);`)} />
              </label>
              <label style={css('flex:1;min-width:130px;font-size:12.5px;font-weight:800;color:var(--ag-label);')}>
                Pincode
                <input value={guest.pincode} onChange={(e) => setGuest({ pincode: e.target.value.replace(/\D/g, '').slice(0, 6) })} inputMode="numeric" placeholder="6-digit PIN" style={css(`display:block;width:100%;margin-top:7px;border:1.5px solid ${errorRing(errors.pincode)};background:var(--ag-bg);border-radius:14px;padding:0 15px;height:52px;font-size:15px;font-weight:600;color:var(--ag-ink);`)} />
              </label>
            </div>
            </>
            )}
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
                Enter your name, a 10-digit mobile number, full address and a valid 6-digit pincode to continue.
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
