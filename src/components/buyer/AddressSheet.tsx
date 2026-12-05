import { useEffect, useState } from 'react';
import { css } from '@/lib/css';
import { useShop } from '@/state/ShopContext';
import { nameOk, phoneOk, pincodeOk } from '@/lib/buyerDetails';
import { joinAddressParts, pickupAddressIssue, splitAddressParts } from '@/lib/shiprocketAddress';
import { locateBuyerAddress, type LocateFailure } from '@/lib/geolocate';
import { ADDRESS_LABELS, newAddressId, type AddressLabel, type SavedAddress } from '@/lib/addressBook';

/**
 * Add a new saved address, or edit an existing one, in the buyer's address book
 * (migration 0134). A superset of `ProfileEditSheet`: it adds a Home/Work/Other
 * label, a per-address recipient (so you can ship to someone else), a
 * "use my current location" GPS fill, and a "set as default" toggle — the
 * Flipkart-style add-address card.
 *
 * It collects the address in the same three guided parts the rest of the app uses
 * (door, street, landmark) and stores only the one joined line, so the saved
 * address stays the exact shape the courier payload and `guest` expect.
 */
export function AddressSheet({
  initial,
  onClose,
}: {
  /** The address to edit, or null/undefined to add a new one. */
  initial?: SavedAddress | null;
  onClose: () => void;
}) {
  const { saveAddress, addresses, showToast, guest } = useShop();
  const editing = !!initial;

  // Seed a new address from the buyer's current `guest` details, so a first-time
  // buyer who already typed their name/phone doesn't retype them.
  const seed: SavedAddress = initial ?? {
    id: newAddressId(),
    label: 'Home',
    name: guest.name,
    phone: guest.phone,
    address: guest.address,
    city: guest.city,
    pincode: guest.pincode,
    isDefault: addresses.length === 0,
  };

  const [label, setLabel] = useState<AddressLabel>(seed.label);
  const [name, setName] = useState(seed.name);
  const [phone, setPhone] = useState(seed.phone);
  const [addrDoor, setAddrDoor] = useState(() => splitAddressParts(seed.address).door);
  const [addrStreet, setAddrStreet] = useState(() => splitAddressParts(seed.address).street);
  const [addrLandmark, setAddrLandmark] = useState('');
  const [city, setCity] = useState(seed.city);
  const [pincode, setPincode] = useState(seed.pincode);
  const [isDefault, setIsDefault] = useState(seed.isDefault);
  const [touched, setTouched] = useState(false);
  const [locating, setLocating] = useState(false);
  // Once a buyer has blocked location for the site, the browser will not prompt
  // again on click (by design) — so detect that up front and after a denied tap,
  // and show how to re-enable it rather than letting the button fail silently.
  const [locationBlocked, setLocationBlocked] = useState(false);
  useEffect(() => {
    let live = true;
    const perms = (navigator as Navigator & { permissions?: Permissions }).permissions;
    perms?.query({ name: 'geolocation' as PermissionName })
      .then((s) => { if (live) setLocationBlocked(s.state === 'denied'); })
      .catch(() => { /* Permissions API unsupported — nothing to surface up front */ });
    return () => { live = false; };
  }, []);

  const address = joinAddressParts([addrDoor, addrStreet, addrLandmark]);
  const addrHint = pickupAddressIssue(address);
  const nameValid = nameOk(name);
  const phoneValid = phoneOk(phone);
  const pincodeValid = pincodeOk(pincode);
  const addressValid = address.trim().length >= 5;
  const cityValid = city.trim().length >= 2;

  const locate = async () => {
    setLocating(true);
    try {
      const res = await locateBuyerAddress();
      if (!res.ok) {
        // Tell the buyer the ONE thing that will help for this exact failure.
        const msg: Record<LocateFailure, string> = {
          unsupported: "This browser can't share your location — please type your address.",
          insecure: 'Location needs a secure (https) connection — please type your address.',
          denied: "Location is blocked for this site. Allow it from the icon in your browser's address bar, then tap again — or just type your address.",
          unavailable: "Couldn't get a location fix — please type your address.",
          timeout: 'Locating took too long — please try again, or type your address.',
          geocode: "Got your location but couldn't read the address — please type it in.",
        };
        if (res.reason === 'denied') setLocationBlocked(true);
        showToast(msg[res.reason], 'warning');
        return;
      }
      setLocationBlocked(false);
      const place = res.place;
      // The buyer explicitly asked to use their current location, so REPLACE the
      // address with it rather than only filling blanks — overwriting a stale
      // address is the whole point. The door/house number is never in GPS, so it
      // is cleared for the buyer to add (which the toast then asks for).
      let filled = 0;
      const line = place.street || [place.locality, place.city].filter(Boolean).join(', ');
      if (line) { setAddrStreet(line); setAddrDoor(''); filled++; }
      if (place.city) { setCity(place.city); filled++; }
      const gotPin = !!place.postcode && pincodeOk(place.postcode);
      if (gotPin) { setPincode(place.postcode); filled++; }

      if (filled === 0) {
        showToast("Got your location but couldn't read a usable address — please type it in", 'warning');
        return;
      }
      // Be honest: GPS gives the nearby AREA + pincode, not the exact cross/door —
      // especially on a laptop, which locates by Wi-Fi. Ask the buyer to correct
      // the street and add the door, rather than implying it's their full address.
      showToast(
        gotPin
          ? 'Area & pincode filled — check the street and add your door number'
          : 'Nearby area filled — correct the street, add your door number & pincode',
        'info',
      );
    } finally {
      setLocating(false);
    }
  };

  const save = () => {
    if (!nameValid || !phoneValid || !addressValid || !cityValid || !pincodeValid) {
      setTouched(true);
      showToast('Please complete the address', 'warning');
      return;
    }
    saveAddress({
      id: seed.id,
      label,
      name: name.trim(),
      phone: phone.trim(),
      address: address.trim(),
      city: city.trim(),
      pincode: pincode.trim(),
      isDefault,
    });
    showToast(editing ? 'Address updated' : 'Address saved');
    onClose();
  };

  const labelStyle = css('font-size:12.5px;font-weight:800;color:var(--ag-label);display:block;');
  const inputStyle = (valid: boolean) =>
    css(`display:block;width:100%;margin-top:7px;border:1.5px solid ${touched && !valid ? '#E0748C' : 'var(--ag-border)'};background:var(--ag-bg);border-radius:14px;padding:0 15px;height:52px;font-size:15px;font-weight:600;color:var(--ag-ink);box-sizing:border-box;`);

  return (
    <div
      onClick={onClose}
      style={css('position:fixed;inset:0;z-index:230;background:rgba(40,10,22,.5);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:20px;overflow-y:auto;')}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={css('width:100%;max-width:460px;margin:auto;background:var(--ag-surface);border-radius:28px;padding:24px 24px 26px;box-shadow:0 30px 80px -30px rgba(107,20,54,.6);')}
      >
        <div style={css('display:flex;align-items:center;gap:12px;')}>
          <div style={css('width:48px;height:48px;border-radius:15px;background:linear-gradient(135deg,#D6336C,#B02454);display:flex;align-items:center;justify-content:center;flex:none;box-shadow:0 14px 30px -16px rgba(214,51,108,.8);')}>
            <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';color:#fff;font-size:24px;")}>{editing ? 'edit_location_alt' : 'add_location_alt'}</span>
          </div>
          <div>
            <div style={css("font-family:var(--ag-display);font-weight:700;font-size:22px;line-height:1.1;")}>{editing ? 'Edit address' : 'Add a new address'}</div>
            <div style={css('color:var(--ag-muted);font-size:12.5px;margin-top:3px;')}>Where should we deliver?</div>
          </div>
        </div>

        {/* Use my current location — GPS. The buyer confirms every field after. */}
        <button
          onClick={locate}
          disabled={locating}
          style={css(`display:flex;align-items:center;justify-content:center;gap:9px;width:100%;margin-top:20px;height:48px;border:1.5px solid var(--ag-crimson);background:var(--ag-surface-2);color:var(--ag-crimson);border-radius:14px;font-weight:800;font-size:13.5px;cursor:${locating ? 'default' : 'pointer'};opacity:${locating ? '.7' : '1'};`)}
        >
          <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:20px;")}>{locating ? 'progress_activity' : 'my_location'}</span>
          {locating ? 'Locating…' : 'Use my current location'}
        </button>
        <span style={css('display:block;margin-top:7px;font-size:11px;font-weight:600;color:var(--ag-muted);line-height:1.5;text-align:center;')}>
          Fills your area &amp; pincode — most accurate on a phone. Edit the street to your exact address and add the door number.
        </span>

        {/* Blocked permission can't be re-prompted by the site — the browser
            forbids it — so tell the buyer exactly how to turn it back on. */}
        {locationBlocked && (
          <div style={css('display:flex;gap:9px;align-items:flex-start;margin-top:10px;padding:11px 13px;border-radius:12px;border:1px solid var(--ag-warn-text);background:var(--ag-warn-bg);')}>
            <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:19px;color:var(--ag-warn-text);flex:none;")}>info</span>
            <span style={css('font-size:11.5px;font-weight:700;color:var(--ag-warn-text);line-height:1.55;')}>
              Location is blocked for this site. Tap the lock or &ldquo;&#9432;&rdquo; icon at the left of the browser address bar → <strong>Location</strong> → <strong>Allow</strong>, then reload and tap again. Or just fill the address in below.
            </span>
          </div>
        )}

        <div style={css('display:flex;flex-direction:column;gap:14px;margin-top:18px;')}>
          {/* Label chips */}
          <div>
            <span style={labelStyle}>Save as</span>
            <div style={css('display:flex;gap:9px;margin-top:9px;')}>
              {ADDRESS_LABELS.map((l) => {
                const on = label === l;
                return (
                  <button
                    key={l}
                    onClick={() => setLabel(l)}
                    style={css(`flex:1;height:44px;border-radius:13px;border:1.5px solid ${on ? 'var(--ag-crimson)' : 'var(--ag-border)'};background:${on ? 'var(--ag-surface-2)' : 'var(--ag-bg)'};color:${on ? 'var(--ag-crimson)' : 'var(--ag-ink-2)'};font-weight:800;font-size:13px;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;`)}
                  >
                    <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:18px;")}>{l === 'Home' ? 'home' : l === 'Work' ? 'work' : 'location_on'}</span>
                    {l}
                  </button>
                );
              })}
            </div>
          </div>

          <label style={labelStyle}>
            Full name
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Recipient's name" style={inputStyle(nameValid)} />
          </label>

          <label style={labelStyle}>
            Mobile number
            <div className="agx-field" style={css(`display:flex;align-items:center;margin-top:7px;border:1.5px solid ${touched && !phoneValid ? '#E0748C' : 'var(--ag-border)'};background:var(--ag-bg);border-radius:14px;padding:0 15px;height:52px;`)}>
              <span style={css('font-weight:800;color:var(--ag-muted);font-size:15px;')}>+91</span>
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                inputMode="numeric"
                placeholder="10-digit number"
                style={css('border:none;background:none;flex:1;margin-left:10px;font-size:15px;font-weight:600;color:var(--ag-ink);min-width:0;')}
              />
            </div>
          </label>

          <div>
            <div style={css('display:flex;gap:12px;flex-wrap:wrap;')}>
              <label style={css('flex:0 0 120px;min-width:100px;font-size:12.5px;font-weight:800;color:var(--ag-label);')}>
                Door / House no.
                <input value={addrDoor} onChange={(e) => setAddrDoor(e.target.value)} placeholder="e.g. No.12" style={inputStyle(addressValid)} />
              </label>
              <label style={css('flex:1;min-width:150px;font-size:12.5px;font-weight:800;color:var(--ag-label);')}>
                Street &amp; area
                <input value={addrStreet} onChange={(e) => setAddrStreet(e.target.value)} placeholder="Gandhi Street, Gandhipuram" style={inputStyle(addressValid)} />
              </label>
            </div>
            <label style={css('display:block;margin-top:12px;font-size:12.5px;font-weight:800;color:var(--ag-label);')}>
              Landmark <span style={css('font-weight:600;color:var(--ag-muted);')}>· optional</span>
              <input value={addrLandmark} onChange={(e) => setAddrLandmark(e.target.value)} placeholder="near Bus Stand" style={css('display:block;width:100%;margin-top:7px;border:1.5px solid var(--ag-border);background:var(--ag-bg);border-radius:14px;padding:0 15px;height:52px;font-size:15px;font-weight:600;color:var(--ag-ink);box-sizing:border-box;')} />
            </label>
            {touched && addrHint && (
              <div style={css('font-size:11.5px;color:var(--ag-warn-text);font-weight:700;line-height:1.5;margin-top:7px;')}>
                Add a door/house number and street so the courier can find you — e.g. “No.12, Gandhi Street, Gandhipuram”.
              </div>
            )}
          </div>

          <div style={css('display:flex;gap:12px;flex-wrap:wrap;')}>
            <label style={css('flex:1;min-width:130px;font-size:12.5px;font-weight:800;color:var(--ag-label);')}>
              City
              <input value={city} onChange={(e) => setCity(e.target.value)} placeholder="e.g. Coimbatore" style={inputStyle(cityValid)} />
            </label>
            <label style={css('flex:1;min-width:130px;font-size:12.5px;font-weight:800;color:var(--ag-label);')}>
              Pincode
              <input
                value={pincode}
                onChange={(e) => setPincode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                inputMode="numeric"
                placeholder="6-digit PIN"
                style={inputStyle(pincodeValid)}
              />
            </label>
          </div>

          {/* Set as default — hidden for the first address, which is default by
              definition. */}
          {addresses.length > 0 && (
            <button
              onClick={() => setIsDefault((v) => !v)}
              style={css('display:flex;align-items:center;gap:10px;background:none;border:none;padding:2px 0;cursor:pointer;text-align:left;')}
            >
              <span aria-hidden="true" style={css(`font-family:'Material Symbols Outlined';font-size:22px;color:${isDefault ? 'var(--ag-crimson)' : 'var(--ag-muted)'};`)}>{isDefault ? 'check_box' : 'check_box_outline_blank'}</span>
              <span style={css('font-size:13px;font-weight:700;color:var(--ag-ink-2);')}>Make this my default delivery address</span>
            </button>
          )}
        </div>

        <div style={css('display:flex;flex-direction:column;gap:10px;margin-top:22px;')}>
          <button
            onClick={save}
            style={css('height:54px;border:none;border-radius:16px;background:linear-gradient(135deg,#D6336C,#B02454);color:#fff;font-weight:800;font-size:16px;cursor:pointer;box-shadow:0 14px 30px -14px rgba(214,51,108,.8);display:flex;align-items:center;justify-content:center;gap:8px;')}
          >
            <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:20px;")}>check</span>{editing ? 'Save changes' : 'Save address'}
          </button>
          <button onClick={onClose} style={css('height:44px;border:none;background:none;color:var(--ag-muted);font-weight:700;font-size:14px;cursor:pointer;')}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
