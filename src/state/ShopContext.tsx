import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { PAY_METHODS } from '@/data/demo';
import { sortSizes } from '@/lib/sizes';
import { computeTotals, findCoupon, undeliverableReason, type ShopTermsMap } from '@/lib/pricing';
import type { BuyerPlace } from '@/lib/deliveryZone';
import { resolvePincode } from '@/data/pincodes';
import { fetchDeliveryQuotes, type DeliveryQuotes } from '@/data/deliveryQuote';
import { loadSettings } from '@/data/settings';
import { fetchActiveCoupons, type CouponRow } from '@/data/coupons';
import { useCatalog } from '@/state/CatalogContext';
import { useAuth } from '@/auth/AuthContext';
import { EMPTY_GUEST, readGuest, writeGuest, hasContactDetails, readGuestOwner, writeGuestOwner, markGuestEntered, guestEnteredThisSession, clearGuestEntered } from '@/lib/buyerDetails';
import {
  readAddresses,
  writeAddresses,
  clearAddresses,
  normaliseDefault,
  defaultAddress,
  markAddressesEntered,
  addressesEnteredThisSession,
  clearAddressesEntered,
  newAddressId,
  addressKey,
  type SavedAddress,
} from '@/lib/addressBook';
import { syncAddresses, upsertAddress, deleteAddress as dbDeleteAddress, setDefaultAddress as dbSetDefaultAddress } from '@/data/buyerAddresses';
import { syncAccount } from '@/lib/accountSync';
import { updateMyProfile, type ProfilePatch } from '@/data/profiles';
import { addOrders, type PlacedOrder, type PlacedOrderItem } from '@/lib/orderHistory';
import {
  savePendingPayment,
  readPendingPayment,
  clearPendingPayment,
  type PendingOrderItem,
} from '@/lib/pendingPayment';
import {
  readLocalCart,
  writeLocalCart,
  readLocalWishlist,
  writeLocalWishlist,
  readLocalFollows,
  writeLocalFollows,
  readDeliveryPincode,
  writeDeliveryPincode,
  clearLocalCollections,
} from '@/lib/buyerLocal';
import { clearLocalFeedInteractions } from '@/lib/feedLocal';
import {
  loadCollections,
  mergeGuestCollections,
  dbUpsertCartItem,
  dbRemoveCartItem,
  dbClearCart,
  dbAddWishlist,
  dbRemoveWishlist,
  dbAddFollow,
  dbRemoveFollow,
} from '@/data/buyerCollections';
import { supabase } from '@/lib/supabase';

/**
 * Cross-screen shop state, mirroring the `state` object of the design's
 * single-file component (cart, wishlist, filters, coupon, payment method).
 * The design drives everything from one component; here the screens are
 * routed, so the shared slice lives in this context instead.
 */

export type Filters = {
  maxPrice: number;
  cats: string[];
  colors: string[];
  occasions: string[];
  sizes: string[];
  sort: string;
};

export type CartLine = { qty: number; size: string };
export type Cart = Record<string, CartLine>;

/**
 * A flash message and what it is telling the buyer.
 *
 * Every toast used to render the same green `check_circle`, so "Please select a
 * size" and "NOTACODE isn't a valid coupon" both arrived looking like a
 * confirmation of something that had in fact been refused.
 *
 * The four tones are a deliberate split, not a palette:
 *
 * - `success` — the thing they asked for happened. Past tense, no action left.
 * - `error`   — it did not happen, and the cause is ours or the network's.
 *               "Could not save your changes", "Photo upload failed".
 * - `warning` — it did not happen, and the cause is something they can fix
 *               right now. "Pick a reason", "Only 2 left in stock". Splitting
 *               these off `error` matters: a form nag styled as a failure
 *               reads as "the app is broken" rather than "your turn".
 * - `info`    — neither a win nor a refusal; a neutral statement of fact.
 *               "Ad scheduled for 12 Sep", "Code resent".
 */
export type ToastTone = 'success' | 'error' | 'warning' | 'info';
export type Toast = { msg: string; tone: ToastTone };

export type Guest = { name: string; phone: string; city: string; address: string; pincode: string };
export type PaymentInfo = {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
};

export const DEFAULT_FILTERS: Filters = { maxPrice: 10000, cats: [], colors: [], occasions: [], sizes: [], sort: 'Latest' };

// Buyers browse anonymously — their details start empty and are captured (and
// persisted) the first time they chat or check out. See `@/lib/buyerDetails`.
export const DEFAULT_GUEST: Guest = EMPTY_GUEST;

type ShopValue = {
  wishlist: Record<string, boolean>;
  toggleWish: (id: string) => void;

  /** Boutiques the buyer follows. Persisted to their account when signed in. */
  follows: Record<string, boolean>;
  isFollowing: (boutiqueId: string) => boolean;
  toggleFollow: (boutiqueId: string) => boolean;

  cart: Cart;
  cartCount: number;
  addToCart: (id: string, size?: string) => void;
  buyNow: (id: string) => void;
  cartQty: (id: string, delta: number) => void;
  setCartSize: (id: string, size: string) => void;
  removeCart: (id: string) => void;
  clearCart: () => void;

  filters: Filters;
  setFilters: (next: Filters) => void;
  toggleFilter: (group: 'cats' | 'colors' | 'occasions' | 'sizes', value: string) => void;
  setSort: (v: string) => void;
  setMaxPrice: (v: number) => void;
  resetFilters: () => void;

  query: string;
  setQuery: (q: string) => void;

  appliedCoupon: string | null;
  applyCoupon: (code: string, resolved?: CouponRow) => void;
  removeCoupon: () => void;
  /** Active coupons (platform + all sellers') the buyer can browse / type. */
  coupons: CouponRow[];
  /** Goods value in the bag per boutique — a seller coupon measures against its
   *  own boutique's slice, so the coupon screen needs this to preview savings. */
  boutiqueSubtotals: Record<string, number>;
  /** Each boutique's own delivery / COD terms, keyed by id (migration 0076).
   *  Exposed because a free-delivery coupon is worth whatever the bag's
   *  delivery actually costs, which is now a per-shop question. */
  shopTerms: ShopTermsMap;

  /**
   * The pincode the storefront is pricing delivery for (migration 0077).
   *
   * Set from the "Deliver to" box on a product page and remembered across
   * visits; the checkout address wins over it once entered. Until one is known
   * every shop quotes its furthest zone, so this is what turns "delivery ₹150"
   * into "delivery ₹30" for a buyer down the road.
   */
  deliveryPincode: string;
  setDeliveryPincode: (pincode: string) => void;
  /** That pincode resolved to a district and state, or null while unknown. */
  buyerPlace: BuyerPlace | null;
  /** Why this bag cannot be sent to that address, or null. Set when a boutique
   *  in the bag does not deliver that far. */
  undeliverable: string | null;

  /**
   * The cart as the server-priced order payload — product ids + quantities +
   * size. Sent to /api/create-order so the Razorpay amount is derived from
   * DB prices, not the browser's totals.
   */
  orderItems: { product_id: string; qty: number; size: string }[];

  payMethod: string;
  setPayMethod: (m: string) => void;

  guest: Guest;
  setGuest: (patch: Partial<Guest>) => void;
  /** Clears guest details and resets to empty state. */
  clearGuest: () => void;
  /** True once the buyer has saved a valid name + phone. */
  hasBuyerDetails: boolean;

  /**
   * The buyer's saved delivery addresses (migration 0134) — their address BOOK.
   * Kept in localStorage for a guest and synced to the account on sign-in
   * (`@/lib/addressBook`, `@/data/buyerAddresses`). Picking one copies its fields
   * into `guest`, so checkout and the order path are unchanged.
   */
  addresses: SavedAddress[];
  /** The address currently chosen for checkout, or null before one is picked. */
  selectedAddressId: string | null;
  /** Use this saved address for checkout — copies it into `guest`. */
  selectAddress: (id: string) => void;
  /** Add a new address, or overwrite the one whose id matches. */
  saveAddress: (addr: SavedAddress) => void;
  /** Remove a saved address; the default falls back to another. */
  removeAddress: (id: string) => void;
  /** Make one address the default checkout address. */
  setAddressDefault: (id: string) => void;

  lastOrderId: string;
  /**
   * Creates the real prepaid order(s) server-side (one per boutique) and returns
   * the primary order number, taking the verified Razorpay payment. Throws with
   * a user-facing message on failure.
   */
  placeOrder: (payment: PaymentInfo) => Promise<string>;
  /**
   * Completes an order whose payment was captured but never settled (see
   * `@/lib/pendingPayment`). Replays the stored payment — it never re-charges.
   */
  retryPendingPayment: () => Promise<string>;

  toast: Toast | null;
  /**
   * Flash a message. `tone` defaults to 'success', so an un-toned call claims
   * the thing worked — pass the tone explicitly for anything that did not.
   * See `Toast` for which of the four to reach for.
   */
  showToast: (msg: string, tone?: ToastTone) => void;

  sellModal: boolean;
  openSellModal: () => void;
  closeSellModal: () => void;

  /** Totals derived from the cart, matching the design's pricing rules. */
  subtotal: number;
  discount: number;
  shipFee: number;
  total: number;
  coupon: CouponRow | undefined;

  /**
   * Signed live-delivery quote tokens for the boutiques in the bag (migration
   * 0120), one per boutique that got a live Shiprocket rate. Passed to
   * /api/create-order and /api/place-order, which verify them and bind the payment
   * to the live rate; empty when every boutique fell back to its flat zone rate.
   */
  deliveryTokens: string[];
};

const ShopContext = createContext<ShopValue | null>(null);

export function ShopProvider({ children }: { children: ReactNode }) {
  const { productById, boutiques, loading: catalogLoading } = useCatalog();
  const { session } = useAuth();
  const signedIn = !!session;

  // Collections are seeded from local storage so guests keep their bag / saved
  // items / follows across refreshes. On sign-in they're merged up into the
  // account and reloaded from the DB, which then becomes the source of truth
  // (see the account-sync effect below).
  const [wishlist, setWishlist] = useState<Record<string, boolean>>(() => readLocalWishlist());
  const [cart, setCart] = useState<Cart>(() => readLocalCart());
  const [follows, setFollows] = useState<Record<string, boolean>>(() => readLocalFollows());
  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS);
  const [query, setQuery] = useState('');
  const [appliedCoupon, setAppliedCoupon] = useState<string | null>(null);
  const [coupons, setCoupons] = useState<CouponRow[]>([]);
  // Secret coupons (migration 0130) resolved by exact code: they are deliberately
  // absent from `coupons` (the browsable list), so when one is applied we keep its
  // row here so the client can price it and show the right total. Kept separate so
  // a secret code never leaks into the public offers list the buyer browses.
  const [resolvedExtras, setResolvedExtras] = useState<CouponRow[]>([]);
  const [payMethod, setPayMethod] = useState(PAY_METHODS[0].key);
  const [guest, setGuestState] = useState<Guest>(() => readGuest());
  // The saved address book, seeded from localStorage for a guest and reconciled
  // with the account on sign-in (effect below). `selectedAddressId` is which one
  // checkout is using; null until the buyer (or the default-selection effect)
  // picks one.
  const [addresses, setAddresses] = useState<SavedAddress[]>(() => readAddresses());
  const [selectedAddressId, setSelectedAddressId] = useState<string | null>(null);
  // Empty until this session actually places an order — the confirmation screen
  // uses it to tell a real completion apart from someone landing on the URL.
  const [lastOrderId, setLastOrderId] = useState('');
  const [toast, setToast] = useState<Toast | null>(null);
  const [sellModal, setSellModal] = useState(false);

  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const showToast = useCallback((msg: string, tone: ToastTone = 'success') => {
    setToast({ msg, tone });
    clearTimeout(toastTimer.current);
    // Anything the buyer has to act on stays put long enough to actually be
    // read; a confirmation they already expected does not need the dwell.
    const dwell = tone === 'error' || tone === 'warning' ? 3600 : 2200;
    toastTimer.current = setTimeout(() => setToast(null), dwell);
  }, []);

  // The signed-in buyer's id, or null for a guest. Held in a ref so the
  // (stable) mutators below can decide at call time whether to write through to
  // the account without being re-created when the session changes.
  const buyerIdRef = useRef<string | null>(session?.user?.id ?? null);
  useEffect(() => {
    buyerIdRef.current = session?.user?.id ?? null;
  }, [session]);

  // The id of a REAL account (not an anonymous chat identity), or null. The
  // address book is only persisted to the DB for a real account — an anonymous
  // session is throwaway, exactly as the profile sync treats it.
  const realUidRef = useRef<string | null>(
    session?.user && !session.user.is_anonymous ? session.user.id : null,
  );
  useEffect(() => {
    realUidRef.current = session?.user && !session.user.is_anonymous ? session.user.id : null;
  }, [session]);

  // Current address book, for the stable mutators/handlers that need to read it
  // without being re-created on every change.
  const addressesRef = useRef<SavedAddress[]>(addresses);
  useEffect(() => { addressesRef.current = addresses; }, [addresses]);
  // Latest guest details, read by the default-selection effect without making it
  // re-run on every keystroke.
  const guestRef = useRef<Guest>(guest);
  useEffect(() => { guestRef.current = guest; }, [guest]);

  // Run an account write-through, fire-and-forget. Local state is already
  // updated optimistically; a failure only surfaces a toast (the change is kept
  // locally and re-synced on the next sign-in), so the UI never blocks on the DB.
  const pushToAccount = useCallback((op: () => Promise<unknown>) => {
    if (!buyerIdRef.current) return;
    op().catch(() => showToast("Couldn't sync — will retry when you're back online", 'error'));
  }, [showToast]);

  /**
   * How many of a piece the bag is allowed to hold.
   *
   * The catalogue publishes "Low · 2 left" but the quantity stepper used to be
   * unbounded, so a bag could be walked up to nine of a two-in-stock piece and
   * taken all the way through checkout — the boutique only found out when it
   * came to pack it. Every path that raises a quantity clamps through here.
   *
   * A product the catalogue hasn't loaded yet returns `Infinity` rather than 0:
   * refusing to add something we simply don't know about would be a worse bug
   * than the one being fixed, and the server re-checks stock when the order is
   * written.
   */
  const catalogRef = useRef(productById);
  useEffect(() => { catalogRef.current = productById; }, [productById]);
  const stockLimit = useCallback((id: string, size?: string): number => {
    const p = catalogRef.current(id);
    if (!p || typeof p.stock !== 'number' || !Number.isFinite(p.stock)) return Infinity;
    // Per-size stock (migration 0103). A size the seller counted separately is
    // capped by its own number rather than by the shop's total for the piece —
    // that total is what let two pieces be sold as an XL that ran out weeks
    // ago. A product with no map, or a size that isn't in it, keeps the pooled
    // behaviour: a missing map means "we only know the total", never "none".
    if (size && p.sizeStock) {
      const n = Number(p.sizeStock[size]);
      if (Number.isFinite(n)) return Math.max(0, n);
    }
    return Math.max(0, p.stock);
  }, []);

  /**
   * Which size a bag line carries when the screen adding it didn't ask for one.
   *
   * Grid cards and Buy now add straight off a card, and used to hardcode `M`.
   * That was always a guess — a shop that never cut an M got orders for one —
   * and once stock is counted per size it becomes a guess that fails at
   * checkout. So: the buyer's own pick, else what the line already holds, else
   * the smallest size actually in stock, and only then `M`. The product page
   * doesn't come through here at all; it still requires a deliberate choice.
   */
  const resolveSize = useCallback((id: string, wanted?: string, current?: string): string => {
    if (wanted) return wanted;
    if (current) return current;
    const sizes = sortSizes(catalogRef.current(id)?.sizes ?? []);
    return sizes.find((s) => stockLimit(id, s) > 0) ?? sizes[0] ?? 'M';
  }, [stockLimit]);

  const toggleWish = useCallback((id: string) => {
    setWishlist((w) => {
      const next = { ...w };
      const nowSaved = !next[id];
      if (nowSaved) next[id] = true;
      else delete next[id];
      const uid = buyerIdRef.current;
      if (uid) pushToAccount(() => (nowSaved ? dbAddWishlist(uid, id) : dbRemoveWishlist(uid, id)));
      return next;
    });
  }, [pushToAccount]);

  // `size` comes from screens that let the buyer pick one (the product page);
  // grid cards omit it and keep whatever the line already had.
  const addToCart = useCallback((id: string, size?: string) => {
    // The size decides the limit now, and the size can depend on what the bag
    // already holds — so both are worked out inside the updater and reported
    // back out, the way `capped` already was.
    let capped = false;
    let soldOut = false;
    let limit = 0;
    let chosen = '';
    setCart((c) => {
      chosen = resolveSize(id, size, c[id]?.size);
      limit = stockLimit(id, chosen);
      if (limit === 0) {
        soldOut = true;
        return c;
      }
      const wanted = (c[id]?.qty ?? 0) + 1;
      const qty = Math.min(wanted, limit);
      capped = qty < wanted;
      const line = { qty, size: chosen };
      const uid = buyerIdRef.current;
      if (uid) pushToAccount(() => dbUpsertCartItem(uid, id, line.qty, line.size));
      return { ...c, [id]: line };
    });
    if (soldOut) {
      showToast(chosen ? `Size ${chosen} is sold out` : 'That piece is out of stock', 'error');
      return;
    }
    // Naming the size matters when nobody picked it: the buyer is told what
    // they got and can change it in the bag, rather than finding out on arrival.
    showToast(
      capped ? `Only ${limit} left — that's all we can add`
        : size ? 'Added to cart'
          : `Added to cart · size ${chosen}`,
      // The piece did go in the bag either way — being held at the stock
      // limit is a caveat on that, not a refusal.
      capped ? 'warning' : 'success',
    );
  }, [showToast, pushToAccount, stockLimit, resolveSize]);

  const buyNow = useCallback((id: string) => {
    let soldOut = false;
    setCart((c) => {
      if (c[id]) return c;
      const chosen = resolveSize(id);
      if (stockLimit(id, chosen) === 0) {
        soldOut = true;
        return c;
      }
      const line = { qty: 1, size: chosen };
      const uid = buyerIdRef.current;
      if (uid) pushToAccount(() => dbUpsertCartItem(uid, id, line.qty, line.size));
      return { ...c, [id]: line };
    });
    if (soldOut) showToast('That piece is out of stock', 'error');
  }, [pushToAccount, showToast, stockLimit, resolveSize]);

  const cartQty = useCallback((id: string, delta: number) => {
    let capped = false;
    let limit = 0;
    setCart((c) => {
      const line = c[id];
      if (!line) return c;
      // The ceiling is this line's own size, not the piece's total.
      limit = stockLimit(id, line.size);
      const wanted = line.qty + delta;
      const qty = Math.min(wanted, limit);
      capped = qty < wanted;
      if (qty === line.qty) return c;
      const next = { ...c };
      const uid = buyerIdRef.current;
      if (qty <= 0) {
        delete next[id];
        if (uid) pushToAccount(() => dbRemoveCartItem(uid, id));
      } else {
        next[id] = { ...line, qty };
        if (uid) pushToAccount(() => dbUpsertCartItem(uid, id, qty, line.size));
      }
      return next;
    });
    if (capped) showToast(`Only ${limit} left in stock`, 'error');
  }, [pushToAccount, showToast, stockLimit]);

  const setCartSize = useCallback((id: string, size: string) => {
    let soldOut = false;
    let trimmed = 0;
    setCart((c) => {
      const line = c[id];
      if (!line) return c;
      // Sizes are stocked separately (0103), so switching can land on one the
      // shop has fewer of — or none at all. Refuse the sold-out switch and
      // trim the quantity to what the new size can actually cover, rather than
      // carrying five of a size there is one of through to checkout.
      const limit = stockLimit(id, size);
      if (limit === 0) {
        soldOut = true;
        return c;
      }
      const qty = Math.min(line.qty, limit);
      if (qty < line.qty) trimmed = qty;
      const uid = buyerIdRef.current;
      if (uid) pushToAccount(() => dbUpsertCartItem(uid, id, qty, size));
      return { ...c, [id]: { ...line, qty, size } };
    });
    if (soldOut) showToast(`Size ${size} is sold out`, 'error');
    else if (trimmed) showToast(`Only ${trimmed} left in size ${size}`, 'error');
  }, [pushToAccount, showToast, stockLimit]);

  const removeCart = useCallback((id: string) => {
    setCart((c) => {
      const next = { ...c };
      delete next[id];
      const uid = buyerIdRef.current;
      if (uid) pushToAccount(() => dbRemoveCartItem(uid, id));
      return next;
    });
    showToast('Removed from cart');
  }, [showToast, pushToAccount]);

  const clearCart = useCallback(() => {
    setCart({});
    const uid = buyerIdRef.current;
    if (uid) pushToAccount(() => dbClearCart(uid));
  }, [pushToAccount]);

  const isFollowing = useCallback((boutiqueId: string) => !!follows[boutiqueId], [follows]);

  const toggleFollow = useCallback((boutiqueId: string): boolean => {
    const next = !follows[boutiqueId];
    setFollows((f) => {
      const m = { ...f };
      if (next) m[boutiqueId] = true;
      else delete m[boutiqueId];
      return m;
    });
    const uid = buyerIdRef.current;
    if (uid) pushToAccount(() => (next ? dbAddFollow(uid, boutiqueId) : dbRemoveFollow(uid, boutiqueId)));
    return next;
  }, [follows, pushToAccount]);

  // Guest durability: while browsing without an account, mirror every change to
  // local storage so a refresh keeps the bag / saved items / follows. When
  // signed in the account is the source of truth (write-through above), so we
  // skip local writes to avoid leaking one account's data onto the device.
  useEffect(() => { if (!signedIn) writeLocalCart(cart); }, [cart, signedIn]);
  useEffect(() => { if (!signedIn) writeLocalWishlist(wishlist); }, [wishlist, signedIn]);
  useEffect(() => { if (!signedIn) writeLocalFollows(follows); }, [follows, signedIn]);

  // Account sync on sign-in / sign-out.
  //  • Sign-in: merge whatever the guest built locally up into the account,
  //    then reload all three collections from the DB (source of truth) and
  //    clear the local copy.
  //  • Sign-out: drop the in-memory + local collections so the next person on
  //    this device starts clean (their data is safe on their account).
  const prevUidRef = useRef<string | null>(null);
  useEffect(() => {
    const uid = session?.user?.id ?? null;
    if (uid) {
      let active = true;
      (async () => {
        const local = { cart: readLocalCart(), wishlist: readLocalWishlist(), follows: readLocalFollows() };
        try {
          await mergeGuestCollections(uid, local);
        } catch {
          /* merge is best-effort; still load what the account has */
        }
        const loaded = await loadCollections(uid);
        if (!active) return;
        setCart(loaded.cart);
        setWishlist(loaded.wishlist);
        setFollows(loaded.follows);
        clearLocalCollections();
      })().catch(() => {
        /* offline / RLS lag — keep whatever's on screen */
      });
      prevUidRef.current = uid;
      return () => { active = false; };
    }
    // uid is null: only wipe if we were previously signed in (a real logout).
    // A first-load guest keeps the collections seeded from local storage.
    if (prevUidRef.current) {
      prevUidRef.current = null;
      setCart({});
      setWishlist({});
      setFollows({});
      clearLocalCollections();
      // Feed likes/saves are per-buyer too — leaving them would show the next
      // person on this device the previous account's hearts.
      clearLocalFeedInteractions();
    }
  }, [session?.user?.id]);

  const toggleFilter = useCallback((group: 'cats' | 'colors' | 'occasions' | 'sizes', value: string) => {
    setFilters((f) => {
      const arr = f[group];
      return { ...f, [group]: arr.includes(value) ? arr.filter((x) => x !== value) : [...arr, value] };
    });
  }, []);

  const setSort = useCallback((v: string) => setFilters((f) => ({ ...f, sort: v })), []);
  const setMaxPrice = useCallback((v: number) => setFilters((f) => ({ ...f, maxPrice: v })), []);
  const resetFilters = useCallback(() => setFilters(DEFAULT_FILTERS), []);

  // Validation and the confirmation message live on the coupon screen, which
  // knows the bag's subtotal and what the code is worth on it.
  const applyCoupon = useCallback((code: string, resolved?: CouponRow) => {
    // A secret coupon isn't in the browsable list, so its resolved row is passed
    // in and stashed (deduped by code) — that's what lets `coupon`/`discount`
    // below find it and show the right total. A public code passes nothing and
    // is already in `coupons`.
    if (resolved) {
      setResolvedExtras((prev) =>
        prev.some((c) => c.code.toUpperCase() === resolved.code.toUpperCase())
          ? prev
          : [...prev, resolved]);
    }
    setAppliedCoupon(code);
  }, []);

  const removeCoupon = useCallback(() => setAppliedCoupon(null), []);

  // Load the live coupon list once. Best-effort: a failure just leaves the buyer
  // with no offers to browse (they can still checkout), and the server re-derives
  // any typed code independently, so this never blocks a purchase.
  useEffect(() => {
    let active = true;
    fetchActiveCoupons()
      .then((list) => { if (active) setCoupons(list); })
      .catch(() => { /* offline / RLS lag — no offers shown */ });
    return () => { active = false; };
  }, []);

  // Only count lines whose product the catalogue can still resolve. A product
  // that was deleted or unpublished after it was added lingers in the saved cart
  // (localStorage), but the cart page and `subtotal` both skip it (`productById`
  // returns undefined) — so counting it here left the bag badge, the Profile
  // "Bag" tile and the floating bar all saying "2 items" over a one-line bag the
  // buyer couldn't reconcile or clear. While the catalogue is still loading
  // nothing resolves yet, so the raw count stands in rather than flashing empty
  // for a real bag; once loaded, an unresolvable id is a removed product and
  // drops out of the count exactly as it already drops out of the cart.
  const cartCount = useMemo(
    () =>
      Object.entries(cart).reduce(
        (a, [id, l]) => (catalogLoading || productById(id) ? a + l.qty : a),
        0,
      ),
    [cart, productById, catalogLoading],
  );

  const subtotal = useMemo(
    () => Object.entries(cart).reduce((sum, [id, line]) => {
      const p = productById(id);
      return sum + (p ? p.price * line.qty : 0);
    }, 0),
    [cart, productById],
  );

  // Goods value per boutique in the bag, keyed by the same boutique id the server
  // groups orders on (see place-order.js). This is what lets a seller coupon
  // price against just its own boutique's slice, matching the server exactly.
  const boutiqueSubtotals = useMemo(() => {
    const map: Record<string, number> = {};
    for (const [id, line] of Object.entries(cart)) {
      const p = productById(id);
      if (!p) continue;
      const bid = p.boutiqueId ?? boutiques.find((x) => x.name === p.boutique)?.id;
      if (!bid) continue;
      map[bid] = (map[bid] ?? 0) + p.price * line.qty;
    }
    return map;
  }, [cart, productById, boutiques]);

  /**
   * Each boutique's own delivery terms (migration 0076).
   *
   * Built for the whole catalogue rather than just the bag: it is a plain map
   * over rows already in memory, and keying it off the cart would rebuild it on
   * every add. The server derives the identical map in `loadShopTerms`
   * (api/_pricing.js) and prices the payment from it, so a boutique missing
   * here must fall back to exactly what the server falls back to — charging
   * nothing — or checkout would reject its own quote as underpaid.
   */
  const shopTerms = useMemo(() => {
    const map: ShopTermsMap = {};
    for (const b of boutiques) {
      const local = b.deliveryCharge ?? 0;
      // `undefined` means the zone columns were not selected (0077 not applied),
      // and the shop charges its one rate everywhere as it always did. `null`
      // means the seller chose not to deliver that far. The server draws the
      // same distinction, which is what keeps the two totals equal.
      const zone = (v: number | null | undefined) => (v === undefined ? local : v);
      map[b.id] = {
        rates: {
          local,
          district: zone(b.deliveryChargeDistrict),
          state: zone(b.deliveryChargeState),
          national: zone(b.deliveryChargeNational),
        },
        freeDeliveryOver: b.freeDeliveryOver ?? 0,
        place: { pincode: b.pincode, city: b.city, district: b.district, state: b.state },
        name: b.name,
      };
    }
    return map;
  }, [boutiques]);

  /**
   * Where the bag is being delivered, resolved to a district and state.
   *
   * Delivery is priced by distance (migration 0077), so the totals cannot be
   * final until this is known. It comes from the buyer's checkout pincode, or —
   * before they reach checkout — from the "Deliver to" box on the product page,
   * which is why that box exists: without it the cart would quote a national
   * rate and then drop at the payment screen.
   *
   * Null while unknown, and pricing reads that as "charge the furthest zone".
   * The resolved row is the same one the server reads (`pincodes`, filled by
   * `resolvePincode` below), so both sides land on the same zone.
   */
  const [deliveryPincode, setDeliveryPincodeState] = useState<string>(() => readDeliveryPincode());
  const [buyerPlace, setBuyerPlace] = useState<BuyerPlace | null>(null);

  const setDeliveryPincode = useCallback((pin: string) => {
    const code = pin.replace(/\D/g, '').slice(0, 6);
    setDeliveryPincodeState(code);
    writeDeliveryPincode(code);
  }, []);

  // The checkout address is authoritative once it has a valid pincode: it is the
  // address the parcel actually goes to, so it overrides whatever was typed into
  // the product page's box earlier.
  const effectivePincode = /^[1-9]\d{5}$/.test(guest.pincode ?? '') ? guest.pincode : deliveryPincode;

  useEffect(() => {
    let live = true;
    if (!/^[1-9]\d{5}$/.test(effectivePincode ?? '')) { setBuyerPlace(null); return; }
    void resolvePincode(effectivePincode).then((area) => {
      if (!live) return;
      setBuyerPlace(area && area.district && area.state
        ? { pincode: area.pincode, district: area.district, state: area.state, places: area.places }
        : null);
    });
    return () => { live = false; };
  }, [effectivePincode]);

  // The commission and returns window are still admin-editable (Platform
  // Settings); delivery is the seller's, above. Fetch the row once at boot —
  // the policy copy reads it, and nothing here can render a fee from it.
  useEffect(() => { void loadSettings(); }, []);

  /**
   * Live delivery quotes from Shiprocket (migration 0120).
   *
   * Fetched whenever the bag or the delivery pincode changes: each boutique gets
   * the cheapest live courier rate (plus the platform buffer, or free when its
   * threshold is met), SIGNED so the server can bind the payment to it without
   * re-quoting. A boutique the function could not price live stays absent here and
   * falls back to its flat zone rate — so until a quote lands, and whenever
   * Shiprocket is unreachable, the bag prices exactly as it did before live rates.
   *
   * Debounced so a burst of quantity taps makes one call, and guarded so a slow
   * response for an old cart cannot overwrite a newer one.
   */
  const [deliveryQuotes, setDeliveryQuotes] =
    useState<DeliveryQuotes>({ quotes: {}, degraded: new Set(), unserviceable: new Set() });

  useEffect(() => {
    // Only quote products the catalogue can still resolve. A cart holding only a
    // since-removed product (see `cartCount`) otherwise sent its orphan id to the
    // Edge Function, which looks up live products exactly as place-order does,
    // found none, and answered 400 "None of the items are available" — a console
    // error on every load with a stored pincode, for a bag that prices fine at
    // the flat rate anyway. Dropping unresolvable lines mirrors the server and
    // skips the call entirely when nothing is left to quote.
    const lines = Object.entries(cart)
      .filter(([product_id]) => productById(product_id))
      .map(([product_id, line]) => ({ product_id, qty: line.qty }));
    if (!/^[1-9]\d{5}$/.test(effectivePincode ?? '') || lines.length === 0) {
      setDeliveryQuotes({ quotes: {}, degraded: new Set(), unserviceable: new Set() });
      return;
    }
    let active = true;
    const t = setTimeout(() => {
      void fetchDeliveryQuotes(lines, effectivePincode)
        .then((q) => { if (active) setDeliveryQuotes(q); })
        .catch(() => { /* network blip — the flat zone rate still prices the bag */ });
    }, 400);
    return () => { active = false; clearTimeout(t); };
  }, [cart, effectivePincode, productById]);

  // The live, signed delivery charge per boutique in the bag, in rupees — what
  // pricing overrides the flat zone rate with. Keyed only to boutiques actually in
  // the bag so it mirrors exactly what the server verifies and prices from.
  const shipOverride = useMemo(() => {
    const m: Record<string, number> = {};
    for (const id of Object.keys(boutiqueSubtotals)) {
      const q = deliveryQuotes.quotes[id];
      if (q) m[id] = q.shipRupees;
    }
    return m;
  }, [deliveryQuotes, boutiqueSubtotals]);

  // The tokens for those same boutiques, passed to create-order / place-order.
  const deliveryTokens = useMemo(
    () => Object.keys(boutiqueSubtotals)
      .map((id) => deliveryQuotes.quotes[id]?.token)
      .filter((t): t is string => !!t),
    [deliveryQuotes, boutiqueSubtotals],
  );

  // The applied code resolved to the coupon row that actually qualifies on this
  // bag (per-boutique aware), or undefined.
  const coupon = useMemo(
    // Search the public list AND any resolved secret coupons, so an applied
    // shared code prices correctly even though it never appears in the browse list.
    () => findCoupon([...coupons, ...resolvedExtras], appliedCoupon, subtotal, boutiqueSubtotals),
    [coupons, resolvedExtras, appliedCoupon, subtotal, boutiqueSubtotals],
  );

  /**
   * A shop in the bag that will not deliver to this address, put into words.
   *
   * Two sources: a boutique whose flat zone rate is NULL for this distance (the
   * pre-0120 check, skipped for any boutique that got a live quote), or a boutique
   * Shiprocket reports no courier serves at all (`unserviceable`). Either blocks
   * checkout; the live-quote case is named from the catalogue.
   */
  const undeliverable = useMemo(() => {
    const flat = undeliverableReason(boutiqueSubtotals, shopTerms, buyerPlace, shipOverride);
    if (flat) return flat;
    for (const id of Object.keys(boutiqueSubtotals)) {
      if (boutiqueSubtotals[id] > 0 && deliveryQuotes.unserviceable.has(id)) {
        const name = boutiques.find((b) => b.id === id)?.name ?? 'One of the boutiques in your bag';
        const where = [buyerPlace?.district, buyerPlace?.state].filter(Boolean).join(', ') || buyerPlace?.pincode || 'that address';
        return `${name} cannot deliver to ${where} — no courier serves that route. Remove those items, or use a different delivery address.`;
      }
    }
    return null;
  }, [boutiqueSubtotals, shopTerms, buyerPlace, shipOverride, deliveryQuotes, boutiques]);

  // Mirrors the design: a flat coupon only counts once its minimum is met.
  // Coupon eligibility, discount, delivery and total all come from the shared
  // rules in `@/lib/pricing`, so the coupon screen previews exactly what
  // checkout will charge (and both stay aligned with api/_pricing.js).
  const { discount, shipFee, total } = useMemo(
    () => computeTotals(subtotal, boutiqueSubtotals, coupon, shopTerms, buyerPlace, shipOverride),
    [subtotal, boutiqueSubtotals, coupon, shopTerms, buyerPlace, shipOverride],
  );

  const orderItems = useMemo(
    () => Object.entries(cart).map(([product_id, line]) => ({ product_id, qty: line.qty, size: line.size })),
    [cart],
  );

  const setGuest = useCallback(
    (patch: Partial<Guest>) => {
      // A call through the public setter is the person typing in a form, so these
      // details are "entered this session" and may migrate up on sign-in. The
      // sign-in sync writes state directly (below), NOT through here, so restoring
      // the account's own details never counts as the guest typing them.
      markGuestEntered();
      setGuestState((g) => {
        const next = { ...g, ...patch };
        writeGuest(next);
        return next;
      });
    },
    [],
  );

  const clearGuest = useCallback(() => {
    setGuestState(EMPTY_GUEST);
    writeGuest(EMPTY_GUEST);
    // Drop the ownership stamp and the typed-this-session flag too, so the next
    // person on a shared device starts as a true anonymous guest rather than
    // inheriting the last account's claim or its "entered" state.
    writeGuestOwner(null);
    clearGuestEntered();
    // The address book is the same person's PII; clear it alongside so the next
    // person on a shared device starts with no saved addresses either.
    setAddresses([]);
    setSelectedAddressId(null);
    clearAddresses();
    clearAddressesEntered();
  }, []);

  const hasBuyerDetails = useMemo(() => hasContactDetails(guest), [guest]);

  // ── Address book mutators ──────────────────────────────────────────────────
  // Local state is updated optimistically; for a real account the change is
  // written through to `buyer_addresses` fire-and-forget (pushToAccount), for a
  // guest it is mirrored to localStorage. A guest who edits the book this session
  // has "entered" it, so it migrates up on their next sign-in but a previous
  // person's stale book on a shared device does not (see the sync effect).

  // Choosing an address is just setting which id is current; the effect below
  // mirrors it into the single `guest` object every downstream path reads
  // (pricing, delivery-zone lookup, place-order, profile write-through).
  const selectAddress = useCallback((id: string) => {
    if (addressesRef.current.some((x) => x.id === id)) setSelectedAddressId(id);
  }, []);

  const saveAddress = useCallback((addr: SavedAddress) => {
    markAddressesEntered();
    setAddresses((list) => {
      const exists = list.some((a) => a.id === addr.id);
      // A new address asked to be default, OR the very first one saved, becomes
      // the default and demotes the rest; an edit that didn't touch the flag
      // leaves the current default alone.
      const beDefault = addr.isDefault || !exists && list.length === 0;
      const merged = exists
        ? list.map((a) => (a.id === addr.id ? { ...addr, isDefault: beDefault } : (beDefault ? { ...a, isDefault: false } : a)))
        : [...(beDefault ? list.map((a) => ({ ...a, isDefault: false })) : list), { ...addr, isDefault: beDefault }];
      const norm = normaliseDefault(merged);
      const saved = norm.find((a) => a.id === addr.id);
      if (!realUidRef.current) writeAddresses(norm);
      else if (saved) pushToAccount(() => upsertAddress(realUidRef.current!, saved));
      return norm;
    });
    // Picking "save" on a new address also makes it the one checkout uses.
    setSelectedAddressId(addr.id);
  }, [pushToAccount]);

  const removeAddress = useCallback((id: string) => {
    setAddresses((list) => {
      const removed = list.find((a) => a.id === id);
      const norm = normaliseDefault(list.filter((a) => a.id !== id));
      const uid = realUidRef.current;
      if (!uid) writeAddresses(norm);
      else {
        pushToAccount(async () => {
          await dbDeleteAddress(uid, id);
          // If the one removed was the default, another was promoted locally —
          // persist that promotion so the account agrees.
          const promoted = removed?.isDefault ? norm.find((a) => a.isDefault) : null;
          if (promoted) await dbSetDefaultAddress(uid, promoted.id);
        });
      }
      return norm;
    });
    setSelectedAddressId((cur) => (cur === id ? null : cur));
  }, [pushToAccount]);

  const setAddressDefault = useCallback((id: string) => {
    setAddresses((list) => {
      const norm = normaliseDefault(list.map((a) => ({ ...a, isDefault: a.id === id })));
      if (!realUidRef.current) writeAddresses(norm);
      else pushToAccount(() => dbSetDefaultAddress(realUidRef.current!, id));
      return norm;
    });
  }, [pushToAccount]);

  // Guest durability: mirror the book to localStorage while browsing without an
  // account. When signed in the account is the source of truth (write-through
  // above), so skip local writes to avoid leaving one account's addresses on the
  // device. Guarded by `realUidRef` so an anonymous chat session counts as a guest.
  const realUid = session?.user && !session.user.is_anonymous ? session.user.id : null;
  useEffect(() => { if (!realUid) writeAddresses(addresses); }, [addresses, realUid]);

  // Keep a sensible address selected for checkout. A deliberate pick stands; when
  // nothing valid is chosen, prefer the one matching the buyer's current details
  // (so a restored last-used address stays selected), else the default/first.
  useEffect(() => {
    if (addresses.length === 0) { setSelectedAddressId(null); return; }
    setSelectedAddressId((cur) => {
      if (cur && addresses.some((a) => a.id === cur)) return cur;
      const g = guestRef.current;
      const match = g.address.trim() ? addresses.find((a) => addressKey(a) === addressKey(g)) : undefined;
      return (match ?? defaultAddress(addresses))?.id ?? null;
    });
  }, [addresses]);

  // The selected address IS the delivery address: mirror its fields into `guest`
  // so checkout validation, totals and the order payload all follow the picker.
  // Written straight to state (not through `setGuest`), because choosing a saved
  // address is not the guest typing new details — so it is never counted as
  // "entered this session" and migrated onto another account. No-ops when the
  // fields already match, so it cannot loop.
  useEffect(() => {
    if (!selectedAddressId) return;
    const a = addresses.find((x) => x.id === selectedAddressId);
    if (!a) return;
    setGuestState((g) => {
      if (g.name === a.name && g.phone === a.phone && g.address === a.address && g.city === a.city && g.pincode === a.pincode) return g;
      const next: Guest = { name: a.name, phone: a.phone, address: a.address, city: a.city, pincode: a.pincode };
      writeGuest(next);
      return next;
    });
  }, [selectedAddressId, addresses]);

  /**
   * Reconcile the local address book with the account on sign-in, and clear it on
   * logout — the address sibling of the collections and profile syncs.
   *
   * On sign-in the account is the source of truth; the local book merges up ONLY
   * when it can be trusted to belong to the person signing in (stamped with this
   * account, or edited on the keyboard this session), so a previous person's book
   * on a shared device is dropped rather than written onto the new account. On a
   * real logout the in-memory + local book is wiped. Fault-tolerant: a DB hiccup
   * or a not-yet-applied migration 0134 leaves the local book exactly as it is.
   */
  const addressSyncedRef = useRef<string | null>(null);
  useEffect(() => {
    const u = session?.user;
    const uid = u && !u.is_anonymous ? u.id : null;
    if (!uid) {
      if (addressSyncedRef.current) {
        addressSyncedRef.current = null;
        setAddresses([]);
        setSelectedAddressId(null);
        clearAddresses();
        clearAddressesEntered();
      }
      return;
    }
    if (addressSyncedRef.current === uid) return;
    addressSyncedRef.current = uid;

    const trusted = readGuestOwner() === uid || addressesEnteredThisSession();
    const localForSync = trusted ? readAddresses() : [];
    if (!trusted) clearAddresses();

    let active = true;
    void syncAddresses(uid, localForSync)
      .then((list) => {
        if (!active) return;
        setAddresses(normaliseDefault(list));
        clearAddresses(); // the account holds it now
        clearAddressesEntered();
      })
      .catch(() => { /* offline / RLS lag / migration pending — keep local book */ });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.user?.id]);

  /**
   * Pull the buyer's saved delivery details off their account on sign-in, so the
   * NEXT order is pre-filled everywhere — a new device, a cleared browser, or
   * straight after a logout wiped the local copy. `syncAccount` merges: the
   * account's saved address fills any blank, while anything the buyer typed as a
   * guest in this session is kept (and migrated up). Runs once per account, and is
   * fault-tolerant — a DB hiccup leaves what is already on screen untouched.
   *
   * Separate from the collections sync above because it is the buyer's identity,
   * not their bag, and it is the half that makes "save my address for next time"
   * actually reach checkout without the buyer visiting their Profile first.
   */
  const profileSyncedRef = useRef<string | null>(null);
  useEffect(() => {
    const uid = session?.user?.id ?? null;
    // An anonymous session (opening a chat) is not a real account — nothing to
    // pull, and its id must not be marked as synced or the real sign-in that
    // follows would be skipped.
    if (!uid || session?.user?.is_anonymous) return;
    if (profileSyncedRef.current === uid) return;
    profileSyncedRef.current = uid;

    // Local details may only migrate into this account when we can trust they
    // belong to the person signing in: either they are already stamped with this
    // account (a returning buyer, or their own in-progress checkout surviving a
    // reload), or they were typed on the keyboard THIS session (the guest who
    // fills checkout and then signs in to pay). Details merely restored from a
    // previous session's storage — which may be a DIFFERENT person on a shared
    // device — are dropped: `syncAccount` writes what it is handed onto the
    // profile, so trusting them would save one buyer's name, phone and address
    // onto another's account. See @/lib/buyerDetails.
    const owner = readGuestOwner();
    const trusted = owner === uid || guestEnteredThisSession();
    if (!trusted) {
      setGuestState(EMPTY_GUEST);
      writeGuest(EMPTY_GUEST);
    }
    // Whatever stands on the device now belongs to the account signing in.
    writeGuestOwner(uid);
    const localForSync = trusted ? guest : EMPTY_GUEST;

    let active = true;
    // `syncAccount` already merges the local copy into what it returns (account
    // value wins, local fills a blank), so the result is authoritative — the old
    // `prof.x || guest.x` re-merge here is what reintroduced the dropped data.
    // Written straight to state, NOT through `setGuest`, so restoring the
    // account's own details is not counted as the guest typing them.
    void syncAccount(localForSync)
      .then((prof) => {
        if (!active) return;
        setGuestState(prof);
        writeGuest(prof);
        // These fields are now the account's, not something the guest typed —
        // so a later account switch in this same page load won't migrate them.
        clearGuestEntered();
      })
      .catch(() => { /* offline / RLS lag — keep whatever is already filled in */ });
    return () => { active = false; };
    // `guest` is read once at sign-in on purpose; re-running on every keystroke
    // would fight the buyer's typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.user?.id]);

  /**
   * Settles one order payload against the server. Split out of `placeOrder` so
   * the recovery path can replay a stranded payment with the exact cart it was
   * authorised for, rather than whatever happens to be in the bag now.
   */
  const settleOrder = useCallback(async (
    items: PendingOrderItem[],
    couponCode: string | null,
    payment: PaymentInfo,
    quoteTokens: string[],
  ): Promise<string> => {
    // Every order is tied to its buyer's account (readable cross-device via
    // RLS), so the access token is required, not optional — the server refuses
    // the request without it. getSession() refreshes a token that expired while
    // the buyer was shopping.
    const { data: sessionData } = await supabase.auth.getSession();
    const token = sessionData.session?.access_token;
    if (!token || sessionData.session?.user?.is_anonymous) {
      // Reached only if the session lapsed mid-checkout; the route guard keeps
      // signed-out buyers off these screens in the first place. The payment is
      // already parked, so signing back in and tapping "Complete my order"
      // settles it — nothing is lost and nothing is charged twice.
      throw new Error('Please sign in again to finish your order — your payment is safe.');
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    };

    // The server re-derives the discount/shipping from this code and binds the
    // paid amount to it — the browser's discount value is never trusted.
    const res = await fetch('/api/place-order', {
      method: 'POST',
      headers,
      // `deliveryQuotes` are the same signed tokens create-order verified; the
      // server re-verifies them and binds the payment to the live rate they carry,
      // falling back to the flat zone rate for any that fail (migration 0120).
      body: JSON.stringify({ items, guest, payment, couponCode, deliveryQuotes: quoteTokens }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      orders?: {
        order_number: string;
        boutique_id: string;
        total?: number;
        platform_discount?: number;
        shipping_fee?: number;
      }[];
      error?: string;
    };

    // 409 means this payment already produced an order (the replay guard fired):
    // a previous attempt actually succeeded and we only lost the response. That
    // is a settled payment, not a failure — stop retrying it.
    if (res.status === 409) {
      clearPendingPayment();
      throw new Error(data.error || 'This payment has already been used for an order.');
    }
    if (!res.ok || !data.orders?.length) {
      throw new Error(data.error || 'Could not place the order. Please try again.');
    }

    // Mirror the just-paid cart into the buyer's local order history, grouped by
    // boutique the same way the server split it. The account copy is the real
    // record; this local one shows the order instantly, before the DB read.
    const boutiqueIdByName = new Map(boutiques.map((b) => [b.name, b.id]));
    const itemsByBoutique = new Map<string, PlacedOrderItem[]>();
    for (const line of items) {
      const p = productById(line.product_id);
      if (!p) continue;
      // Group by the product's boutique id — the same key the server split the
      // order on — so each line lands under the right boutique even when two
      // shops share a name. Name lookup remains only for legacy records.
      const bid = p.boutiqueId ?? boutiqueIdByName.get(p.boutique);
      if (!bid) continue;
      const arr = itemsByBoutique.get(bid) ?? [];
      arr.push({ pid: line.product_id, title: p.title, tone: p.tone, qty: line.qty, size: line.size, price: p.price });
      itemsByBoutique.set(bid, arr);
    }
    const placedAt = new Date().toISOString();
    const placed: PlacedOrder[] = data.orders.map((o) => {
      const orderLines = itemsByBoutique.get(o.boutique_id) ?? [];
      const shipping = Number(o.shipping_fee ?? 0);
      // A platform coupon is funded by us, so the server keeps it out of the
      // order's goods total and records it beside — it still has to come off
      // what we tell the buyer they paid.
      const platformDiscount = Number(o.platform_discount ?? 0);
      return {
        id: '#' + o.order_number,
        orderNumber: o.order_number,
        placedAt,
        boutique: boutiques.find((b) => b.id === o.boutique_id)?.name ?? 'Boutique',
        boutiqueId: o.boutique_id,
        status: 'pending',
        // Prefer the server's total: it's the authoritative goods figure, plus
        // the delivery this particular order carries.
        total: Math.max(
          0,
          (o.total ?? orderLines.reduce((s, it) => s + it.price * it.qty, 0)) + shipping - platformDiscount,
        ),
        items: orderLines,
        paymentMethod: 'Razorpay',
        paymentStatus: 'paid',
        shippingFee: shipping,
        platformDiscount,
      };
    });
    addOrders(placed);

    // Save the delivery details this order used to the buyer's account, so the
    // NEXT order is pre-filled — on this device and any other they sign in on.
    // Only non-empty fields are written, so a half-filled value can never blank a
    // good one on the profile, and only for a real account (an anonymous chat
    // session is not one). Best-effort: the order is already placed, so a failed
    // profile write is swallowed rather than surfaced.
    const buyerUid = sessionData.session?.user?.id;
    if (buyerUid && !sessionData.session?.user?.is_anonymous) {
      const patch: ProfilePatch = {};
      if (guest.name.trim()) patch.full_name = guest.name.trim();
      if (guest.phone.trim()) patch.phone = guest.phone.trim();
      if (guest.city.trim()) patch.city = guest.city.trim();
      if (guest.address.trim()) patch.address = guest.address.trim();
      if (guest.pincode.trim()) patch.pincode = guest.pincode.trim();
      if (Object.keys(patch).length > 0) void updateMyProfile(buyerUid, patch).catch(() => { /* saved locally anyway */ });
    }

    // Remember this delivery address in the buyer's book (migration 0134) so next
    // time they pick it rather than retype it — the same way Flipkart saves the
    // place you shipped to. Only when an identical one isn't already saved, and
    // only a complete address. Works for a guest too (localStorage). Best-effort:
    // remembering an address must never fail an order that already succeeded.
    try {
      if (guest.name.trim() && guest.phone.trim() && guest.address.trim() && guest.city.trim() && guest.pincode.trim()) {
        const key = addressKey(guest);
        if (!addressesRef.current.some((a) => addressKey(a) === key)) {
          saveAddress({
            id: newAddressId(),
            label: 'Home',
            name: guest.name.trim(),
            phone: guest.phone.trim(),
            address: guest.address.trim(),
            city: guest.city.trim(),
            pincode: guest.pincode.trim(),
            isDefault: addressesRef.current.length === 0,
          });
        }
      }
    } catch { /* never let remembering an address disturb a placed order */ }

    // This order is on record, so its payment is no longer at risk.
    clearPendingPayment();

    const oid = data.orders[0].order_number;
    // Empty the bag through `clearCart`, not `setCart({})`: a signed-in buyer's
    // cart lives in the account, so wiping only the in-memory copy left the
    // just-ordered rows in the DB and the next load put them straight back.
    clearCart();
    setAppliedCoupon(null);
    setLastOrderId(oid);
    showToast('Order placed successfully');
    return oid;
  }, [guest, boutiques, productById, showToast, clearCart, saveAddress]);

  const placeOrder = useCallback(async (payment: PaymentInfo): Promise<string> => {
    // The server prices the order from the product ids, so the browser only
    // sends what it can't derive: which products, how many, and the size.
    const items = Object.entries(cart).map(([product_id, line]) => ({
      product_id,
      qty: line.qty,
      size: line.size,
    }));
    if (items.length === 0) throw new Error('Your bag is empty');

    // Park the verified payment BEFORE attempting settlement. If this call never
    // returns — dropped network, closed tab, server error — the money is already
    // captured, and this record is what lets the buyer finish the order instead
    // of waiting on a manual refund.
    // Persist the live-delivery tokens with the parked payment so a retry re-prices
    // delivery at the exact rate the buyer paid, not the flat fallback (0120).
    savePendingPayment({ payment, items, couponCode: appliedCoupon, total, deliveryQuotes: deliveryTokens });

    return settleOrder(items, appliedCoupon, payment, deliveryTokens);
  }, [cart, appliedCoupon, total, deliveryTokens, settleOrder]);

  /**
   * Finishes a payment that was captured but never became an order. Replays the
   * stored cart and payment id; the server's replay guard guarantees this can't
   * double-charge or double-create.
   */
  const retryPendingPayment = useCallback(async (): Promise<string> => {
    const pending = readPendingPayment();
    if (!pending) throw new Error('Nothing left to complete.');
    return settleOrder(pending.items, pending.couponCode, pending.payment, pending.deliveryQuotes ?? []);
  }, [settleOrder]);

  const value: ShopValue = {
    wishlist, toggleWish,
    follows, isFollowing, toggleFollow,
    cart, cartCount, addToCart, buyNow, cartQty, setCartSize, removeCart, clearCart,
    filters, setFilters, toggleFilter, setSort, setMaxPrice, resetFilters,
    query, setQuery,
    appliedCoupon, applyCoupon, removeCoupon, coupons, boutiqueSubtotals, shopTerms,
    deliveryPincode, setDeliveryPincode, buyerPlace, undeliverable,
    orderItems,
    payMethod, setPayMethod,
    guest, setGuest, clearGuest, hasBuyerDetails,
    addresses, selectedAddressId, selectAddress, saveAddress, removeAddress, setAddressDefault,
    lastOrderId, placeOrder, retryPendingPayment,
    toast, showToast,
    sellModal,
    openSellModal: useCallback(() => setSellModal(true), []),
    closeSellModal: useCallback(() => setSellModal(false), []),
    subtotal, discount, shipFee, total, coupon,
    deliveryTokens,
  };

  return <ShopContext.Provider value={value}>{children}</ShopContext.Provider>;
}

export function useShop() {
  const ctx = useContext(ShopContext);
  if (!ctx) throw new Error('useShop must be used within a ShopProvider');
  return ctx;
}
