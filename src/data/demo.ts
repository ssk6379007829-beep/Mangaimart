/**
 * Shared shapes, design tokens and formatting helpers, ported from the
 * `MangaiMart v2.dc.html` design so the screens keep the palette, copy and
 * imagery tones they were composed against.
 *
 * There is NO sample content here. The mock `PRODUCTS`/`BOUTIQUES`/`ORDERS`/
 * `ANALYTICS` records this file used to carry were deleted once every surface
 * read from Supabase — nothing imported them any more, and keeping them around
 * invited them back onto a screen. Everything the app renders comes from the
 * database. Sample rows for a local database live in `supabase/seed.sql`,
 * which is locked; `supabase/scripts/purge_seed.sql` removes them again.
 */

export const TONES = ['#F4D6E2', '#F1DCC7', '#E2DAEF', '#D7E7DE', '#F3DFD0', '#E7D9E6', '#DCE4EF', '#F0DAD4'];

/**
 * Demo photography. Builds a sized, cropped Unsplash CDN URL from a photo id.
 * These are free-to-use images used only to populate the demo; `ImageSlot`
 * falls back to its tinted placeholder if any fail to load.
 */
export const img = (id: string, w = 640): string =>
  `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=${w}&q=80`;

export type Product = {
  id: string;
  /** URL slug, generated and indexed by the database (migration 0057). The
   *  authority for the product's public address — see @/lib/seo. */
  slug?: string | null;
  title: string;
  price: number;
  cat: string;
  boutique: string;
  /** The owning boutique's id. The reliable join key — `boutique` (name) is for
   *  display only and is not unique. Absent on legacy rows, which fall back to
   *  the name match. */
  boutiqueId?: string;
  city: string;
  color: string;
  /** Primary occasion (= occasions[0]) — kept for display and the SEO canonical. */
  occasion: string;
  /** Every occasion this piece suits (migration 0131). Buyer filters, landing
   *  pages and tile counts match against this, so a piece shows under each. */
  occasions: string[];
  rating: number;
  reviews: number;
  tone: number;
  featured?: boolean;
  stock: number;
  fabric: string;
  image: string;
  description?: string;
  mrp?: number | null;
  sizes?: string[];
  /** Pieces per size (migration 0103). Absent/null means the sizes share the
   *  pooled `stock` above, the way every product worked before — so a missing
   *  map is never "out of stock", it is "we only know the total". */
  sizeStock?: Record<string, number> | null;
  /** The colour set this piece belongs to (migration 0103). Every product
   *  sharing the id is the same piece in another colour, each with its own
   *  photos, price and stock — the product page offers them as swatches. */
  variantGroupId?: string | null;
  washCare?: string;
  images?: string[];
  /** Buyer PDP detail sections the seller fills in (migration 0054). Absent on
   *  any product listed before the seller form grew them — the product page
   *  hides whatever is empty. */
  badges?: string[];
  feedingFriendly?: boolean;
  feedingNote?: string;
  shippingInfo?: string;
  colorDisclaimer?: string;
  specs?: { label: string; value: string }[];
  /** When the piece was listed. Drives New arrivals and the freshness term in
   *  the best-seller score — see @/lib/ranking. */
  createdAt?: string;
  /** Units sold on orders the seller accepted (migration 0023). Absent until
   *  that migration is applied, which the ranking degrades around. */
  soldCount?: number;
};

export type Boutique = {
  id: string;
  name: string;
  slug: string;
  city: string;
  area: string;
  insta: string;
  /** Google Maps share link (`boutiques.map_url`) — the "Shop Location" tap target. */
  mapUrl?: string;
  phone: string;
  since?: number;
  followers: number;
  positiveRating: number;
  rating: number;
  reviews: number;
  tone: number;
  verified: boolean;
  featured?: boolean;
  products: number;
  desc: string;
  /** Cover photo. */
  image: string;
  /** Shop logo (`boutiques.logo_url`). Optional — surfaces fall back to a monogram. */
  logo?: string;
  /** When the boutique row was created — the denominator of its sales rate. */
  createdAt?: string;
  /** Units and fulfilled orders across the shop (migration 0023). */
  unitsSold?: number;
  ordersCount?: number;
  /**
   * The boutique's own delivery setting (`boutiques.delivery_available` etc,
   * migration 0021) — replaces the generic "Standard delivery" copy on the
   * product page and checkout with what this seller actually offers.
   * Undefined on older rows, which are treated as delivering free.
   */
  deliveryAvailable?: boolean;
  deliveryAreas?: string;
  /**
   * What this boutique charges the buyer to deliver, and the terms around it
   * (migrations 0076 and 0077). `deliveryCharge` used to be a private logistics
   * note the checkout ignored; it is now the actual charge for a delivery
   * inside the shop's own town, waived once this boutique's goods in the bag
   * reach `freeDeliveryOver` (0 = never).
   *
   * The three zone rates price distance: elsewhere in the shop's district, its
   * state, and the rest of India. `null` on any of them means the shop does not
   * deliver that far — see `src/lib/deliveryZone.ts`. Undefined (rather than
   * null) means the row predates 0077, and is read as "same rate everywhere".
   */
  deliveryCharge?: number;
  deliveryChargeDistrict?: number | null;
  deliveryChargeState?: number | null;
  deliveryChargeNational?: number | null;
  freeDeliveryOver?: number;
  /**
   * What this shop promises about fulfilment (migration 0078). `dispatchMin/Max`
   * are working days to pack, before transit; `returnWindowDays` is its own
   * change-of-mind window, 0 meaning none. Undefined where 0078 has not been
   * applied, and the platform copy stands in.
   */
  dispatchMin?: number;
  dispatchMax?: number;
  returnWindowDays?: number;
  /** The shop's own address, which the buyer's is measured against to pick a
   *  delivery zone. `city` is above; these three complete it. */
  district?: string;
  state?: string;
  pincode?: string;
};

export const CATEGORIES = [
  { name: 'Sarees', icon: 'checkroom', slotId: 'cat-sarees', toneHex: '#F3D3DF', image: img('1616756141603-6d37d5cde2a2') },
  { name: 'Lehengas', icon: 'apparel', slotId: 'cat-lehengas', toneHex: '#EAD6E8', image: img('1619715613791-89d35b51ff81') },
  { name: 'Gowns', icon: 'woman', slotId: 'cat-gowns', toneHex: '#E6D8EC', image: img('1756483509254-3cc48a5a15b2') },
  { name: 'Kurtis', icon: 'styler', slotId: 'cat-kurtis', toneHex: '#F1DAD0', image: img('1745313452052-0e4e341f326c') },
  { name: 'Bridal', icon: 'diamond', slotId: 'cat-bridal', toneHex: '#F0CBD6', image: img('1649930055986-ca57250a7fd4') },
  { name: 'More', icon: 'grid_view', slotId: 'cat-more', toneHex: '#E3DCEC', image: img('1610189025857-f42fe6e8dd91') },
];

export const COLORS = [
  { name: 'Pink', hex: '#E7719F' },
  { name: 'Red', hex: 'var(--ag-danger-text)' },
  { name: 'Green', hex: '#5FA37E' },
  { name: 'Purple', hex: '#9B7FC7' },
  { name: 'Yellow', hex: 'var(--ag-star)' },
  { name: 'Teal', hex: '#4F9CA3' },
  { name: 'Peach', hex: '#E8A583' },
];

export const OCCASIONS = ['Bridal', 'Wedding', 'Reception', 'Festive', 'Party', 'Casual'];
export const SORTS = ['Latest', 'Price: Low to High', 'Price: High to Low', 'Popularity'];
export const SIZES = ['S', 'M', 'L', 'XL'];

// `productSizes()` used to fabricate a product's sizes from a hash of its id,
// as a stand-in before per-variant inventory existed. Variant stock has since
// landed (`products.sizes`, migration 0008; per-size `size_stock`, 0103), so
// every surface now filters on the real `Product.sizes` — the shop grid via
// `matchesFilters` in @/lib/shopFilter, the Inspire feed via @/lib/feedFilters,
// and the product page directly. The fabricated helper has been removed so it
// cannot creep back onto a screen and show sizes a piece does not actually come
// in. Read `p.sizes` (optionally gated on `p.sizeStock[size] > 0`) instead.

export type Thread = {
  id: string;
  name: string;
  last: string;
  time: string;
  unread: number;
  online: boolean;
  tone: number;
  /** Boutique logo, where the inbox knows one. Falls back to a monogram. */
  avatar?: string;
};

/**
 * The buyer's tracking timeline.
 *
 * Every step here is now backed by something real. "Packed" comes from the
 * seller's own action (migration 0063); "Awaiting pickup", "In Transit" and
 * "Out for Delivery" come from courier scans (0067, pickup widened in 0116) and
 * can only be set by the courier, never by the seller — which is the point.
 * Anything we cannot evidence stays dim rather than being invented from a timer.
 *
 * INDEX-SENSITIVE: `STATUS_STAGE` and `trackStage()` in src/lib/orderHistory.ts,
 * and the `stageTimes`/`COURIER_ONLY_STEPS` maps in buyer/TrackOrder.tsx, map
 * onto these positions. Inserting a step means updating all of them.
 */
export const TRACK_STAGES = [
  { label: 'Order Placed', icon: 'receipt_long', sub: 'We’ve received your order' },
  { label: 'Confirmed', icon: 'task_alt', sub: 'Boutique confirmed your order' },
  { label: 'Packed', icon: 'inventory_2', sub: 'Your item is packed & ready' },
  { label: 'Shipped', icon: 'local_shipping', sub: 'Booked with the courier' },
  // "Awaiting pickup" is a courier-scan stage, not a seller action: it lights up
  // only on a `pickup_pending` scan (the courier is assigned and on its way to
  // collect, but the parcel is still with the boutique). Dropped for manual
  // parcels, which have no scans — see COURIER_ONLY_STEPS in TrackOrder.
  { label: 'Awaiting pickup', icon: 'package_2', sub: 'Courier is on its way to collect' },
  { label: 'In Transit', icon: 'conveyor_belt', sub: 'On its way to your city' },
  { label: 'Out for Delivery', icon: 'moped', sub: 'Arriving today' },
  { label: 'Delivered', icon: 'home', sub: 'Order delivered — enjoy!' },
];

// Coupons now live in the `coupons` table (migration 0036) and are served from
// `@/data/coupons`; the pricing maths are in `@/lib/pricing`, mirrored by the
// server in api/_pricing.js. The old hardcoded COUPONS list was removed with that
// migration.

/**
 * Prepaid only — every order settles through the gateway before it is placed.
 * Cash on delivery was withdrawn from the platform (migration 0085), so these
 * are all `online`: they open the same Razorpay modal and the buyer picks the
 * exact instrument there, which is why they differ only in copy.
 */
export const PAY_METHODS = [
  { key: 'upi', label: 'UPI', sub: 'GPay, PhonePe, Paytm & more', icon: 'qr_code_2', kind: 'online' as const },
  { key: 'card', label: 'Credit / Debit Card', sub: 'Visa, Mastercard, RuPay', icon: 'credit_card', kind: 'online' as const },
  { key: 'netbanking', label: 'Net Banking', sub: 'All major banks supported', icon: 'account_balance', kind: 'online' as const },
];

/**
 * Status chip colours. These MUST stay as `--ag-*` custom properties rather
 * than literal hex: the console is themeable, and hardcoded pastels left the
 * badge glowing light-pink on the dark page background.
 */
export function statusStyle(status: string): { bg: string; fg: string } {
  const neutral = { bg: 'var(--ag-surface-2)', fg: 'var(--ag-muted)' };
  const map: Record<string, { bg: string; fg: string }> = {
    'Pending': { bg: 'var(--ag-warn-bg)', fg: 'var(--ag-warn-text)' },
    'Accepted': { bg: 'var(--ag-purple-bg)', fg: 'var(--ag-purple-text)' },
    'Shipped': { bg: 'var(--ag-info-bg)', fg: 'var(--ag-info-text)' },
    'Delivered': { bg: 'var(--ag-good-bg)', fg: 'var(--ag-good-text)' },
    'Approved': { bg: 'var(--ag-good-bg)', fg: 'var(--ag-good-text)' },
    'Rejected': { bg: 'var(--ag-bad-bg)', fg: 'var(--ag-bad-text)' },
    'Cancelled': neutral,
  };
  return map[status] || neutral;
}

export const fmt = (n: number) => '₹' + n.toLocaleString('en-IN');
