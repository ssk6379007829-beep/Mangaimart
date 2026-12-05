import { phoneOk, nameOk, pincodeOk } from '@/lib/buyerDetails';

/**
 * The buyer's address BOOK — their saved delivery addresses — kept in
 * `localStorage` so a returning buyer (guest or signed-in) picks from the places
 * they've shipped to before instead of re-typing one each visit.
 *
 * This is the multi-address sibling of `@/lib/buyerDetails` (the single
 * name/phone/address the checkout form binds to). The two work together: picking
 * an address here copies its fields into that single `guest` object, so every
 * downstream path — pricing, the delivery-zone lookup, `api/place-order.js`, the
 * profile write-through — sees exactly what it always has and needs no change.
 *
 * Durable rather than in-memory for the same reason the bag is (`@/lib/buyerLocal`):
 * buyers browse signed out, and a full page load — a refresh, a cold product
 * link, the chunk reload in `@/lib/appUpdate`, or the redirect back from the
 * payment gateway — would otherwise empty it. On sign-in the list is merged up
 * into the account (`@/data/buyerAddresses`) and the DB becomes the source of
 * truth; on logout it is cleared, so a name, phone and address never leak to the
 * next person on a shared device. A module cache fronts the store so
 * `readAddresses()` stays a cheap synchronous call.
 */

const ADDRESSES_KEY = 'agx:buyer-addresses';

export type AddressLabel = 'Home' | 'Work' | 'Other';
export const ADDRESS_LABELS: AddressLabel[] = ['Home', 'Work', 'Other'];

export type SavedAddress = {
  /** A real UUID, generated client-side, reused as the DB row id on sync so the
   *  local and account copies of one address stay the same record. */
  id: string;
  label: AddressLabel;
  name: string;
  phone: string;
  /** The one joined line (door, street, landmark) — see `@/lib/shiprocketAddress`. */
  address: string;
  city: string;
  pincode: string;
  isDefault: boolean;
};

/** A UUID for a new address, with a fallback for the rare browser (or non-secure
 *  context) where `crypto.randomUUID` is missing. */
export function newAddressId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    /* fall through to the manual form */
  }
  // RFC-4122-ish v4 — only reached on an ancient/insecure context; good enough as
  // a stable key, and the DB still accepts it as a uuid.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function asLabel(v: unknown): AddressLabel {
  return v === 'Work' || v === 'Other' ? v : 'Home';
}

/**
 * Anything could be sitting under our key (an older build, a hand-edit), so every
 * entry is validated rather than trusted — a bad field falls back to empty/false,
 * and an entry with no usable address or pincode is dropped entirely so it can
 * never reach the form or an order as junk.
 */
function parseAddresses(raw: unknown): SavedAddress[] | null {
  if (!Array.isArray(raw)) return null;
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  const out: SavedAddress[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const addr: SavedAddress = {
      id: str(r.id) || newAddressId(),
      label: asLabel(r.label),
      name: str(r.name),
      phone: str(r.phone),
      address: str(r.address),
      city: str(r.city),
      pincode: str(r.pincode),
      isDefault: r.isDefault === true,
    };
    // An address with nothing to ship to is noise, not a saved place.
    if (!addr.address.trim() && !addr.pincode.trim()) continue;
    out.push(addr);
  }
  return normaliseDefault(out);
}

/**
 * Exactly one default when the list is non-empty: keep the first row already
 * flagged, and if none is flagged promote the first. Idempotent, so it is safe to
 * run on every read and every write.
 */
export function normaliseDefault(list: SavedAddress[]): SavedAddress[] {
  if (list.length === 0) return list;
  let seenDefault = false;
  const out = list.map((a) => {
    if (a.isDefault && !seenDefault) {
      seenDefault = true;
      return a;
    }
    return a.isDefault ? { ...a, isDefault: false } : a;
  });
  if (!seenDefault) out[0] = { ...out[0], isDefault: true };
  return out;
}

/**
 * Storage can throw rather than merely fail (Safari private mode, a full quota,
 * storage blocked by policy), and a shopping session is never worth taking the
 * page down for, so every access is guarded and falls back to "no saved
 * addresses".
 */
function readStored(): SavedAddress[] {
  try {
    const raw = localStorage.getItem(ADDRESSES_KEY);
    if (!raw) return [];
    return parseAddresses(JSON.parse(raw)) ?? [];
  } catch {
    return [];
  }
}

let state: SavedAddress[] = readStored();

export function readAddresses(): SavedAddress[] {
  return state;
}

export function writeAddresses(list: SavedAddress[]): void {
  state = normaliseDefault(list);
  try {
    if (state.length > 0) {
      localStorage.setItem(ADDRESSES_KEY, JSON.stringify(state));
    } else {
      // Nothing worth keeping (e.g. the last address removed, or a logout wipe)
      // clears the key outright rather than leaving an empty array behind.
      localStorage.removeItem(ADDRESSES_KEY);
    }
  } catch {
    /* storage unavailable or full — the book stays in memory for this session */
  }
}

/**
 * Whether the person at the keyboard added or edited an address during THIS page
 * load — as opposed to the book merely being restored from a previous session's
 * localStorage. It is the guard against a shared-device PII leak, mirroring
 * `guestEnteredThisSession` in `@/lib/buyerDetails`: on sign-in, a book the
 * current person built is migrated up into the account, but a stale one sitting in
 * storage from a previous (possibly different) person is not. In-memory on
 * purpose — it must reset to false on every page load.
 */
let enteredThisSession = false;
export function markAddressesEntered(): void { enteredThisSession = true; }
export function addressesEnteredThisSession(): boolean { return enteredThisSession; }
export function clearAddressesEntered(): void { enteredThisSession = false; }

/** Wipe the local book — called on logout and after a successful merge into the
 *  account, so saved addresses never leak between accounts on a shared device. */
export function clearAddresses(): void {
  state = [];
  try {
    localStorage.removeItem(ADDRESSES_KEY);
  } catch {
    /* nothing to do — the account is the source of truth from here */
  }
}

/** The default address, or the first, or null when the book is empty. */
export function defaultAddress(list: SavedAddress[]): SavedAddress | null {
  return list.find((a) => a.isDefault) ?? list[0] ?? null;
}

/** Everything an address needs before it can be saved or used to ship. */
export function addressComplete(a: Pick<SavedAddress, 'name' | 'phone' | 'address' | 'city' | 'pincode'>): boolean {
  return (
    nameOk(a.name) &&
    phoneOk(a.phone) &&
    a.address.trim().length >= 5 &&
    a.city.trim().length >= 2 &&
    pincodeOk(a.pincode)
  );
}

/**
 * A content fingerprint used to tell two saved addresses apart when merging the
 * local book into the account — so signing in doesn't duplicate an address that
 * is already there. Deliberately ignores the id (local and server rows may differ)
 * and the label/default flags (cosmetic), keying only on where the parcel goes.
 */
export function addressKey(a: Pick<SavedAddress, 'address' | 'city' | 'pincode' | 'phone'>): string {
  return [a.address, a.city, a.pincode, a.phone]
    .map((s) => s.trim().toLowerCase().replace(/\s+/g, ' '))
    .join('|');
}
