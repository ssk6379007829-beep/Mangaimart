import { supabase } from '@/lib/supabase';
import { addressKey, normaliseDefault, type AddressLabel, type SavedAddress } from '@/lib/addressBook';

/**
 * The account-backed half of the buyer address book (migration 0134).
 *
 * A signed-in buyer has a real account, so everything works through existing RLS
 * from the browser — no service role: `buyer_addresses` is readable and writable
 * only by its owner (`user_id = auth.uid()`). The id is the SAME uuid the local
 * book generated, so a local address and its account row are one record, which is
 * what lets edits and deletes address the right row on either side.
 *
 * Every call is fault-tolerant at the caller (ShopContext): a DB hiccup — RLS lag,
 * or the migration not yet applied — leaves the local book untouched, exactly like
 * `@/lib/accountSync` does for the single profile address.
 */

type AddressRow = {
  id: string;
  label: string | null;
  recipient_name: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  pincode: string | null;
  is_default: boolean | null;
};

const COLUMNS = 'id, label, recipient_name, phone, address, city, pincode, is_default';

function fromRow(r: AddressRow): SavedAddress {
  const label = (r.label === 'Work' || r.label === 'Other' ? r.label : 'Home') as AddressLabel;
  return {
    id: r.id,
    label,
    name: r.recipient_name ?? '',
    phone: r.phone ?? '',
    address: r.address ?? '',
    city: r.city ?? '',
    pincode: r.pincode ?? '',
    isDefault: r.is_default === true,
  };
}

function toRow(uid: string, a: SavedAddress) {
  return {
    id: a.id,
    user_id: uid,
    label: a.label,
    recipient_name: a.name.trim(),
    phone: a.phone.trim(),
    address: a.address.trim(),
    city: a.city.trim(),
    pincode: a.pincode.trim(),
    is_default: a.isDefault,
  };
}

/** The buyer's saved addresses from their account, newest default first. Throws
 *  on a real DB error so the caller can keep the local book instead. */
export async function listAddresses(uid: string): Promise<SavedAddress[]> {
  const { data, error } = await supabase
    .from('buyer_addresses')
    .select(COLUMNS)
    .eq('user_id', uid)
    .order('is_default', { ascending: false })
    .order('created_at', { ascending: true });
  if (error) throw error;
  return normaliseDefault((data ?? []).map((r) => fromRow(r as AddressRow)));
}

/** Insert or overwrite one address (keyed by its shared uuid). The DB trigger
 *  keeps a single default per buyer, so a default write here demotes the rest. */
export async function upsertAddress(uid: string, a: SavedAddress): Promise<void> {
  const { error } = await supabase.from('buyer_addresses').upsert(toRow(uid, a), { onConflict: 'id' });
  if (error) throw error;
}

export async function deleteAddress(uid: string, id: string): Promise<void> {
  const { error } = await supabase.from('buyer_addresses').delete().eq('user_id', uid).eq('id', id);
  if (error) throw error;
}

/** Mark one address the default; the trigger clears the others. */
export async function setDefaultAddress(uid: string, id: string): Promise<void> {
  const { error } = await supabase
    .from('buyer_addresses')
    .update({ is_default: true })
    .eq('user_id', uid)
    .eq('id', id);
  if (error) throw error;
}

/**
 * Reconcile the local book with the account on sign-in and return the merged
 * list (the account is then the source of truth).
 *
 * The account wins, and any LOCAL address not already there — a place a guest
 * saved before signing in — is pushed up, deduped by content so signing in twice
 * never doubles an address. Best-effort by contract: it throws on a DB failure and
 * the caller keeps the local book, so a refresh can never blank a saved address.
 */
export async function syncAddresses(uid: string, local: SavedAddress[]): Promise<SavedAddress[]> {
  let server = await listAddresses(uid);

  const seen = new Set(server.map(addressKey));
  const toPush = local.filter((a) => !seen.has(addressKey(a)));
  if (toPush.length > 0) {
    // If the account had no addresses at all, the local default becomes the
    // account default; otherwise the account's existing default stands and the
    // migrated-up ones come in as non-default.
    const serverHasDefault = server.some((a) => a.isDefault);
    for (const a of toPush) {
      await upsertAddress(uid, { ...a, isDefault: a.isDefault && !serverHasDefault });
    }
    server = await listAddresses(uid);
  }
  return server;
}
