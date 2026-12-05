import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { css } from '@/lib/css';
import { ImageSlot } from '@/components/ui/ImageSlot';
import { Skeleton, SkeletonGroup, SkeletonText } from '@/components/ui/Skeleton';
import { useShop } from '@/state/ShopContext';
import { useCatalog } from '@/state/CatalogContext';
import { ProductReviews } from '@/components/buyer/ProductReviews';
import { ImageZoom } from '@/components/buyer/ImageZoom';
import { WishButton } from '@/components/buyer/WishButton';
import { CardLink } from '@/components/buyer/CardLink';
import { BoutiqueLogo } from '@/components/buyer/BoutiqueLogo';
import { shareProduct } from '@/lib/share';
import { recordProductView, recordProductShare } from '@/data/products';
import { sortSizes } from '@/lib/sizes';
import { occasionLabel } from '@/lib/vocabulary';
import { usePageMeta } from '@/lib/pageMeta';
import { useGoBack } from '@/hooks/useGoBack';
import { useShowsRating } from '@/lib/ratingDisplay';
import { matchesProductSlug, productIdFromSlug, routes, clampDescription } from '@/lib/seo';
import { breadcrumbSchema, graph, organizationSchema, productSchema } from '@/lib/schema';
import { TONES, fmt } from '@/data/demo';
import { POLICY_TERMS } from '@/data/company';
import { dispatchLabel, returnsDetail, returnsLabel, shopFulfilment } from '@/lib/fulfilment';
import { badgesFor, DEFAULT_COLOR_DISCLAIMER } from '@/lib/productBadges';

const reviewsF = (n: number) => (n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n));

const FALLBACK_SIZES = ['S', 'M', 'L', 'XL'];

// Reference body measurements in inches. Sarees ship with an unstitched
// blouse piece tailored to these; every other category is a finished
// garment, so the chart shows how the buyer's own body compares instead of
// claiming a "blouse" fit no non-saree piece has.
// `measurements` is a plain Record rather than fixed fields so the blouse and
// body charts — which don't share every column — can be rendered by the same
// generic table without TypeScript narrowing the row to whichever shape has
// fewer keys.
// The chart has to reach every size a boutique can actually list, or a buyer
// choosing XXL is sent to a "fit guide" that stops at XL and tells them nothing.
const BLOUSE_SIZE_CHART: { size: string; measurements: Record<string, string> }[] = [
  { size: 'XS', measurements: { bust: '30', waist: '26', shoulder: '13', length: '14.5' } },
  { size: 'S', measurements: { bust: '32', waist: '28', shoulder: '13.5', length: '15' } },
  { size: 'M', measurements: { bust: '34', waist: '30', shoulder: '14', length: '15' } },
  { size: 'L', measurements: { bust: '36', waist: '32', shoulder: '14.5', length: '15.5' } },
  { size: 'XL', measurements: { bust: '38', waist: '34', shoulder: '15', length: '15.5' } },
  { size: 'XXL', measurements: { bust: '40', waist: '36', shoulder: '15.5', length: '16' } },
  { size: '3XL', measurements: { bust: '42', waist: '38', shoulder: '16', length: '16' } },
  { size: '4XL', measurements: { bust: '44', waist: '40', shoulder: '16.5', length: '16.5' } },
  { size: '5XL', measurements: { bust: '46', waist: '42', shoulder: '17', length: '16.5' } },
  { size: '6XL', measurements: { bust: '48', waist: '44', shoulder: '17.5', length: '17' } },
];
const BODY_SIZE_CHART: { size: string; measurements: Record<string, string> }[] = [
  { size: 'XS', measurements: { bust: '30', waist: '24', hip: '33' } },
  { size: 'S', measurements: { bust: '32', waist: '26', hip: '35' } },
  { size: 'M', measurements: { bust: '34', waist: '28', hip: '37' } },
  { size: 'L', measurements: { bust: '36', waist: '30', hip: '39' } },
  { size: 'XL', measurements: { bust: '38', waist: '32', hip: '41' } },
  { size: 'XXL', measurements: { bust: '40', waist: '34', hip: '43' } },
  { size: '3XL', measurements: { bust: '42', waist: '36', hip: '45' } },
  { size: '4XL', measurements: { bust: '44', waist: '38', hip: '47' } },
  { size: '5XL', measurements: { bust: '46', waist: '40', hip: '49' } },
  { size: '6XL', measurements: { bust: '48', waist: '42', hip: '51' } },
];

export function ProductDetail() {
  const navigate = useNavigate();
  // Declared up here with the other hooks: the loading and not-found branches
  // below return early, and a hook after them would change call order.
  const goBack = useGoBack('/');
  /** Whether a rating may be printed at all — see src/lib/ratingDisplay.ts. */
  const showsRating = useShowsRating();
  /**
   * The route is `/products/:slug`, where slug is `title-slug-idprefix`. The id
   * prefix is read straight back out, so a product page resolves without a
   * database lookup of the slug and a retitled piece never 404s its own URL.
   * A bare UUID also resolves — that is what every legacy `/buyer/product/:id`
   * link and every 301 from `vercel.json` arrives as.
   */
  const { slug } = useParams();
  const idKey = productIdFromSlug(slug);
  // Delivery copy must quote the fee checkout actually charges — which since
  // migration 0076 is this boutique's own, read off `boutique` below rather than
  // from a platform setting.
  const { wishlist, toggleWish, addToCart, cart, cartQty, setCartSize, showToast, coupons } = useShop();
  const { products: PRODUCTS, boutiques: BOUTIQUES, loading } = useCatalog();
  // Null until the buyer picks one, so the shown size can fall back to what the
  // bag already holds for this piece (see `selectedSize` below).
  const [pickedSize, setPickedSize] = useState<string | null>(null);
  const [showSizeChart, setShowSizeChart] = useState(false);
  // Tapping "Add to Bag" with no size chosen scrolls the size chips into view and
  // briefly flashes them, so the buyer doesn't have to hunt back up the page for
  // the control the toast is asking them to use — the Add button is often in the
  // sticky bottom bar, far from the chips.
  const sizeRef = useRef<HTMLDivElement>(null);
  const [sizeNudge, setSizeNudge] = useState(false);
  const sizeNudgeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(sizeNudgeTimer.current), []);
  const nudgeToSize = () => {
    sizeRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setSizeNudge(true);
    clearTimeout(sizeNudgeTimer.current);
    sizeNudgeTimer.current = setTimeout(() => setSizeNudge(false), 1500);
  };
  const [zoomOpen, setZoomOpen] = useState(false);
  const [openPanels, setOpenPanels] = useState<Record<string, boolean>>({ description: true });
  const togglePanel = (k: string) => setOpenPanels((p) => ({ ...p, [k]: !p[k] }));

  // Gallery: the main frame is a horizontal snap-scroller so the photo can be
  // swiped on touch; thumbnails and the arrows scroll it to the picked slide.
  const galleryRef = useRef<HTMLDivElement>(null);
  const [activeImg, setActiveImg] = useState(0);
  // A multi-occasion piece (migration 0131) can carry many chips; collapse past
  // the first few behind a "+N more" pill so the row stays short by default.
  const [showAllTags, setShowAllTags] = useState(false);
  const reviewsRef = useRef<HTMLDivElement>(null);

  /**
   * The piece this page is about. Declared here rather than further down
   * because the effects below (view tracking, canonical rewrite) read it, and a
   * `const` referenced above its declaration is a runtime TDZ error, not just a
   * lint complaint.
   */
  const ap = PRODUCTS.find((p) => matchesProductSlug(p, slug));

  // "1 Review" in the summary opens the Ratings & reviews panel and scrolls it
  // into view, rather than leaving the buyer to hunt for it further down.
  const jumpToReviews = () => {
    setOpenPanels((p) => ({ ...p, ratings: true }));
    requestAnimationFrame(() => reviewsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  // Navigating straight from one product to another reuses this component, so
  // reset the gallery and the size choice instead of carrying the previous
  // product's slide and size over.
  useEffect(() => {
    setActiveImg(0);
    setPickedSize(null);
    setZoomOpen(false);
    galleryRef.current?.scrollTo({ left: 0 });
  }, [idKey]);

  // Tell the seller their piece was viewed. Fire-and-forget and throttled once
  // per session inside recordProductView, so a re-render never double-counts.
  useEffect(() => {
    if (ap?.id) void recordProductView(ap.id);
  }, [ap?.id]);

  /**
   * Settle the address bar on the one canonical form of this URL.
   *
   * A bare id gets here from three directions — a legacy `/buyer/product/:id`
   * link, the `vercel.json` 301 that rewrites it, and any in-app navigation
   * that only had an id to hand. All of them resolve, but they leave a URL with
   * no keywords in it and a second address for a page that should have one.
   * Replacing (not pushing) keeps the back button honest.
   */
  useEffect(() => {
    if (!ap) return;
    const canonical = routes.product(ap);
    if (`/products/${slug}` !== canonical) navigate(canonical, { replace: true });
  }, [ap, slug, navigate]);

  // Escape closes the size chart, like every other overlay in the app (the
  // photo viewer already handles its own).
  useEffect(() => {
    if (!showSizeChart) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setShowSizeChart(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showSizeChart]);

  /**
   * The photo viewer is a full-screen surface, but the floating nav dock and
   * the PDP's own sticky action bar are fixed siblings that kept drawing over
   * the photo — the viewer's zoom controls ended up sitting on top of "Add to
   * Bag". Mark the body while it is open and let CSS retire both, the same way
   * an open chat already does.
   */
  useEffect(() => {
    document.body.classList.toggle('agx-photo-open', zoomOpen);
    return () => document.body.classList.remove('agx-photo-open');
  }, [zoomOpen]);

  const goToImage = (i: number) => {
    const el = galleryRef.current;
    if (!el) return;
    setActiveImg(i);
    el.scrollTo({ left: i * el.clientWidth, behavior: 'smooth' });
  };

  const onGalleryScroll = () => {
    const el = galleryRef.current;
    if (!el || !el.clientWidth) return;
    const i = Math.round(el.scrollLeft / el.clientWidth);
    setActiveImg((prev) => (prev === i ? prev : i));
  };

  /**
   * Tapping a slide opens the full-screen viewer — but a swipe to the next
   * photo starts as a press on the same slide, and a short one still ends in a
   * click. Remember where the press began and treat anything that travelled as
   * a swipe, so browsing the gallery no longer throws the viewer open.
   */
  const slidePress = useRef<{ x: number; y: number } | null>(null);
  const onSlidePointerDown = (e: React.PointerEvent) => { slidePress.current = { x: e.clientX, y: e.clientY }; };
  const onSlideClick = (e: React.MouseEvent) => {
    const p = slidePress.current;
    slidePress.current = null;
    if (p && (Math.abs(e.clientX - p.x) > 10 || Math.abs(e.clientY - p.y) > 10)) return;
    setZoomOpen(true);
  };


  /**
   * A shared product link used to preview as "MangaiMart" with no description;
   * now it carries the piece, its boutique, its price and its photo — and, in
   * `Product`/`Offer`/`AggregateRating` JSON-LD, everything Google needs to put
   * the price, the stock status and the stars in the result itself.
   *
   * The rating is only claimed when there is at least one real review. Emitting
   * an `aggregateRating` of 0 out of 0 is the single most common cause of a
   * review-snippet manual action.
   */
  const pdpBoutique = ap ? BOUTIQUES.find((x) => x.id === ap.boutiqueId || x.name === ap.boutique) : undefined;
  usePageMeta({
    title: ap ? `${ap.title} — ${ap.boutique}` : null,
    description: ap
      ? clampDescription(
          `${ap.title} from ${ap.boutique}, ${ap.city}. ${fmt(ap.price)}${ap.fabric ? ` · ${ap.fabric}` : ''}${ap.color ? ` · ${ap.color}` : ''}. ${ap.stock === 0 ? 'Currently sold out.' : 'In stock'}${ap.stock > 0 ? ', 7-day returns, secure online payment.' : ''}`,
        )
      : null,
    image: ap?.image ?? null,
    canonical: ap ? routes.product(ap) : null,
    // A slug that resolves to nothing renders the "isn't available" screen, and
    // that is a 404 in everything but the status line the SPA cannot set. Mark
    // it, or every dead or taken-down product URL stays an indexable page. Only
    // once loading has settled — mid-load `ap` is legitimately undefined.
    noindex: !ap && !loading,
    type: 'product',
    product: ap ? { price: ap.price, currency: 'INR', availability: ap.stock === 0 ? 'oos' : 'instock' } : null,
    schema: ap
      ? graph(
          organizationSchema(),
          productSchema(ap, { boutique: pdpBoutique }),
          breadcrumbSchema([
            { name: 'Home', path: '/' },
            { name: 'Collections', path: routes.collections() },
            { name: ap.cat, path: routes.category(ap.cat) },
            { name: ap.title, path: routes.product(ap) },
          ]),
        )
      : null,
  });

  // While the catalogue is still arriving we don't yet know whether this id
  // exists, so "not found" would be a lie. Lay out the page it is about to
  // become instead — same grid, so nothing shifts when the real photo lands.
  if (!ap && loading) {
    return (
      <div className="agx-blend-root agx-pdp-root" style={css('width:100vw;margin-left:calc(50% - 50vw);min-height:100%;background:var(--ag-bg);')}>
        <SkeletonGroup label="Loading this piece…" style="max-width:1300px;margin:0 auto;">
          <div style={css('padding:14px clamp(16px,4vw,44px) 0;')}>
            <Skeleton w={210} h={11} />
          </div>
          <div className="agx-pdp">
            <div className="agx-pdp-media" style={css('padding:clamp(16px,2.5vw,28px) 0 clamp(16px,2.5vw,28px) clamp(16px,4vw,44px);')}>
              <Skeleton w="100%" h="auto" radius={24} style="aspect-ratio:4/5;max-height:78vh;" />
              <div style={css('display:flex;gap:10px;margin-top:14px;')}>
                {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} w={62} h={78} radius={14} />)}
              </div>
            </div>
            <div style={css('padding:clamp(16px,2.5vw,28px) clamp(16px,4vw,44px);')}>
              <Skeleton w={130} h={11} />
              <Skeleton w="88%" h={30} radius={10} style="margin-top:16px;" />
              <Skeleton w="55%" h={30} radius={10} style="margin-top:10px;" />
              <Skeleton w={150} h={24} radius={10} style="margin-top:22px;" />
              <div style={css('display:flex;gap:10px;margin-top:26px;')}>
                {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} w={54} h={44} radius={13} />)}
              </div>
              <Skeleton w="100%" h={54} radius={16} style="margin-top:26px;" />
              <Skeleton w="100%" h={54} radius={16} style="margin-top:12px;" />
              <div style={css('margin-top:30px;')}><SkeletonText lines={3} /></div>
            </div>
          </div>
        </SkeletonGroup>
      </div>
    );
  }

  if (!ap) {
    // A bare "Product not found." line was the only thing on screen here, with
    // no way onward. Match the empty state the policy and order screens use: say
    // what happened, and give the buyer somewhere to go.
    return (
      <div style={css('min-height:60vh;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:40px 20px;')}>
        <div style={css('width:88px;height:88px;border-radius:26px;background:var(--ag-surface-2);display:flex;align-items:center;justify-content:center;')}>
          <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:44px;color:#D6336C;")}>search_off</span>
        </div>
        <h1 style={css("font-family:var(--ag-display);font-weight:700;font-size:24px;margin:20px 0 0;")}>This piece isn’t available</h1>
        <p style={css('color:var(--ag-muted);font-size:14px;margin:6px 0 0;max-width:380px;')}>
          It may have sold out or been taken down by the boutique. There is plenty more to see.
        </p>
        <div style={css('display:flex;flex-wrap:wrap;gap:10px;justify-content:center;margin-top:22px;')}>
          <button onClick={() => navigate('/shop')} style={css('height:50px;padding:0 26px;border:none;border-radius:14px;background:linear-gradient(135deg,#D6336C,#B02454);color:#fff;font-weight:800;font-size:14.5px;cursor:pointer;')}>Browse collections</button>
          <button onClick={() => navigate('/')} style={css('height:50px;padding:0 26px;border:1.5px solid var(--ag-border);border-radius:14px;background:var(--ag-surface);color:var(--ag-crimson);font-weight:800;font-size:14.5px;cursor:pointer;')}>Back to home</button>
        </div>
      </div>
    );
  }
  // More from the same boutique/shop
  const sameBoutique = PRODUCTS.filter((p) => p.boutique === ap.boutique && p.id !== ap.id).slice(0, 12);
  const boutique = BOUTIQUES.find((x) => x.name === ap.boutique);
  // Always prefer the product's own foreign key. Matching a boutique by *name*
  // fails whenever two shops share a name or the name isn't in the loaded list,
  // and the old 'b1' fallback was a demo id that doesn't exist in the database —
  // opening a chat with it made conversation creation fail ("Could not start
  // chat"). The real boutique_id the product carries can't miss.
  const boutiqueId = ap.boutiqueId || boutique?.id || '';
  /*
   * The shop's canonical address, for the link below the price.
   *
   * `boutique` is matched by name and can be missing from the loaded list, in
   * which case the id the product carries still gives a working URL — the edge
   * redirects it to the slug. Empty only when there is no id either, and then
   * there is nothing to link to.
   */
  const boutiqueLink = boutique ? routes.boutique(boutique) : boutiqueId ? `/boutique/${boutiqueId}` : '';
  /** This shop's dispatch time and return window, normalised (migration 0078). */
  const fulfilment = shopFulfilment(boutique);

  // Broad "you may also like" — same category surfaced first, up to 30 items
  const youMayLike = [...PRODUCTS.filter((p) => p.id !== ap.id)]
    .sort((a, b) => (b.cat === ap.cat ? 1 : 0) - (a.cat === ap.cat ? 1 : 0))
    .slice(0, 30);

  // Other boutiques to discover — the shop-profiles strip at the foot of the
  // page. Excludes this product's own shop (it already has "More from this
  // boutique" above) and any with nothing listed; verified and best-stocked
  // shops lead, then rating.
  const exploreBoutiques = BOUTIQUES
    .filter((b) => b.id !== boutiqueId && b.products > 0)
    .sort((a, b) => Number(b.verified) - Number(a.verified) || b.products - a.products || b.rating - a.rating)
    .slice(0, 6);

  // The same piece in its other colours (migration 0103). Read straight off the
  // catalogue already in memory rather than a fresh query — it is the same
  // buyer-visible set, so a colour whose shop isn't approved, or whose listing
  // is hidden, simply isn't in it. Oldest first, so the strip doesn't reshuffle
  // under a returning buyer as the boutique adds colours.
  const colourSet = ap.variantGroupId
    ? PRODUCTS.filter((p) => p.variantGroupId === ap.variantGroupId)
      .sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''))
    : [];

  /** How many of one size this piece has, or null when the shop only counts a
   *  total (every listing before 0103, and any the seller hasn't split yet).
   *  Null is "unknown", never "none" — a pooled product must stay buyable. */
  const sizeLeft = (s: string): number | null => {
    const n = ap.sizeStock ? Number(ap.sizeStock[s]) : NaN;
    return Number.isFinite(n) ? n : null;
  };

  const stockLabel = ap.stock === 0 ? 'Out of stock' : ap.stock <= 5 ? `Low · ${ap.stock} left` : 'In stock';
  const stockFg = ap.stock === 0 ? 'var(--ag-danger-text)' : ap.stock <= 5 ? 'var(--ag-gold-text)' : 'var(--ag-good-text)';

  const sizeOptions = sortSizes(ap.sizes?.length ? ap.sizes : FALLBACK_SIZES);
  const isSaree = ap.cat.trim().toLowerCase() === 'sarees';
  const sizeChart = isSaree ? BLOUSE_SIZE_CHART : BODY_SIZE_CHART;
  const sizeChartCols = isSaree
    ? (['bust', 'waist', 'shoulder', 'length'] as const)
    : (['bust', 'waist', 'hip'] as const);
  const sizeChartHeaders = isSaree ? ['Bust', 'Waist', 'Shoulder', 'Length'] : ['Bust', 'Waist', 'Hip'];
  // What the buyer picked, else the size this piece is already in the bag at,
  // else M when the boutique offers it — never a size that isn't on sale.
  const bagLine = cart[ap.id];
  // No default size — a buyer must pick one before the piece can be added to
  // the bag, rather than silently shipping in whatever the code guessed.
  const selectedSize =
    (pickedSize && sizeOptions.includes(pickedSize) ? pickedSize : null) ??
    (bagLine && sizeOptions.includes(bagLine.size) ? bagLine.size : null);
  const selectedLeft = selectedSize ? sizeLeft(selectedSize) : null;
  const hasMrp = !!ap.mrp && ap.mrp > ap.price;
  const discountPct = hasMrp ? Math.round((1 - ap.price / (ap.mrp as number)) * 100) : null;
  const gallery = [...new Set([ap.image, ...(ap.images ?? [])].filter(Boolean))];
  if (!gallery.length) gallery.push(ap.image);
  const imgIndex = Math.min(activeImg, gallery.length - 1);

  // Every occasion this piece suits (migration 0131), falling back to the single
  // primary on a product from before the migration.
  const occasions = ap.occasions?.length ? ap.occasions : (ap.occasion ? [ap.occasion] : []);

  // Only chips backed by what the seller actually entered — no invented
  // "Handcrafted" claim, and no fallback text standing in for a blank field.
  const highlights = [
    ...(ap.fabric ? [{ icon: 'diamond', label: ap.fabric }] : []),
    ...occasions.map((o) => ({ icon: 'event_available', label: occasionLabel(o) })),
  ];

  // Derived from what the piece already is, then whatever else the seller chose
  // to spell out. Wash care used to sit in this table; it now has a section of
  // its own, so it isn't repeated here.
  const specs = [
    { label: 'Fabric', value: ap.fabric || 'Premium fabric' },
    { label: 'Category', value: ap.cat },
    { label: occasions.length > 1 ? 'Occasions' : 'Occasion', value: occasions.map(occasionLabel).join(', ') || '—' },
    { label: 'Colour', value: ap.color || '—' },
    ...(ap.sizes?.length ? [{ label: 'Sizes', value: sortSizes(ap.sizes).join(', ') }] : []),
    { label: 'Crafted in', value: ap.city },
    { label: 'SKU', value: ap.id.toUpperCase() },
    ...(ap.specs ?? []),
  ];

  const badges = badgesFor(ap.badges);

  // Codes a buyer could actually use on this piece: the platform's own, plus
  // this boutique's. Another shop's coupon is real but irrelevant here.
  const offers = coupons.filter((c) => c.boutique_id === null || c.boutique_id === boutiqueId);
  const offerLine = (c: (typeof offers)[number]) =>
    c.type === 'ship' ? 'Free delivery' : c.type === 'flat' ? `${fmt(c.off)} off` : `${c.off}% off${c.max_discount ? ` up to ${fmt(c.max_discount)}` : ''}`;

  const thumbs = gallery.map((src, i) => ({
    id: `prod-${ap.id}-t${i}`,
    src,
    ring: i === imgIndex ? '2px #D6336C' : '1px var(--ag-border-soft)',
  }));

  const openBoutique = () => {
    if (!boutiqueId) return showToast('This boutique is unavailable right now', 'error');
    navigate(`/boutique/${boutiqueId}`);
  };
  /** The shop row's contents, shared by its link and its no-destination form. */
  const shopRow = (
    <>
      <BoutiqueLogo name={ap.boutique} src={boutique?.logo} size={42} radius={12} />
      <div style={css('flex:1;')}>
        <div style={css('display:flex;align-items:center;gap:5px;')}>
          <span style={css('font-weight:700;font-size:14.5px;')}>{ap.boutique}</span>
          <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:16px;color:#3A8DD6;")}>verified</span>
        </div>
        {/* The star is appended only when it may be shown; otherwise the strip
            is the city alone rather than "Coimbatore · ★ 0".
            See src/lib/ratingDisplay.ts. */}
        <div style={css('color:var(--ag-muted);font-size:12.5px;')}>{ap.city}{showsRating(ap.rating, ap.reviews) ? ` · ★ ${ap.rating}` : ''}</div>
      </div>
      <span style={css("font-size:10px;font-weight:600;letter-spacing:.12em;color:var(--ag-crimson);")}>VISIT →</span>
    </>
  );
  const openChat = () => {
    if (!boutiqueId) return showToast('This boutique is unavailable right now', 'error');
    navigate(`/chat/${boutiqueId}`, {
      state: {
        product: { id: ap.id, title: ap.title, price: ap.price, image: ap.image, tone: ap.tone, cat: ap.cat },
      },
    });
  };
  // Shares the photo alongside the caption where the browser supports it, so
  // the piece arrives in WhatsApp looking like the piece — see `shareProduct`.
  const onShare = async () => {
    const result = await shareProduct({
      title: ap.title,
      price: fmt(ap.price),
      url: window.location.href,
      image: gallery[imgIndex] || ap.image,
      boutique: ap.boutique,
    });
    if (result === 'copied') showToast('Product details copied — paste to share');
    else if (result === 'failed') showToast("Couldn't share this product", 'error');
    // Count everything except an outright failure — a native share or a copy
    // both mean the buyer sent the piece on. Best-effort.
    if (result !== 'failed') void recordProductShare(ap.id);
  };

  // Once the piece is in the bag the "Add to Bag" button becomes a quantity
  // stepper, so a second tap adjusts the count instead of silently re-adding.
  const bagQty = bagLine?.qty ?? 0;
  const atStockCap = bagQty >= ap.stock;
  const soldOut = ap.stock === 0;

  // Changing the size while the piece is already in the bag has to follow it
  // through, or the bag would keep whichever size was picked at add time.
  const pickSize = (s: string) => {
    setPickedSize(s);
    if (bagQty > 0) setCartSize(ap.id, s);
  };


  const onAddToBag = () => {
    if (soldOut) {
      showToast('This piece is out of stock', 'error');
      return;
    }
    if (!selectedSize) {
      // It's the buyer's turn, not a failure — nudge them to the size chips and
      // bring the control on screen rather than leaving a red error hanging over
      // a selector they can't see.
      showToast('Choose a size to add it to your bag', 'warning');
      nudgeToSize();
      return;
    }
    addToCart(ap.id, selectedSize);
  };

  const onIncrease = () => {
    if (atStockCap) {
      showToast(`Only ${ap.stock} left in stock`, 'error');
      return;
    }
    cartQty(ap.id, 1);
  };

  const renderBagControl = (height: number) => {
    // A sold-out piece used to keep a live crimson "Add to Bag" that silently
    // did nothing when tapped. Say so on the button itself instead — the buyer
    // can still chat to the boutique about a restock.
    if (soldOut) {
      return (
        <button
          disabled
          aria-disabled="true"
          style={css(`flex:1;min-width:160px;height:${height}px;border:1.5px solid var(--ag-border);border-radius:16px;background:var(--ag-surface-2);color:var(--ag-muted);font-weight:800;font-size:15px;cursor:not-allowed;display:flex;align-items:center;justify-content:center;gap:8px;`)}
        >
          <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:20px;")}>remove_shopping_cart</span>Out of stock
        </button>
      );
    }
    if (bagQty === 0) {
      return (
        <button onClick={onAddToBag} style={css(`flex:1;min-width:160px;height:${height}px;border:none;border-radius:16px;background:linear-gradient(135deg,#D6336C,#B02454);color:#fff;font-weight:800;font-size:15px;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px;box-shadow:0 16px 34px -16px rgba(214,51,108,.85);`)}>
          <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:20px;")}>shopping_bag</span>Add to Bag
        </button>
      );
    }
    const step = height - 12;
    return (
      <div style={css(`flex:1;min-width:160px;height:${height}px;display:flex;align-items:center;gap:6px;padding:6px;border-radius:16px;background:linear-gradient(135deg,#D6336C,#B02454);box-shadow:0 16px 34px -16px rgba(214,51,108,.85);`)}>
        <button
          onClick={() => cartQty(ap.id, -1)}
          aria-label={bagQty === 1 ? 'Remove from bag' : 'Reduce quantity'}
          style={css(`width:${step}px;height:${step}px;flex:none;padding:0;border:none;border-radius:12px;background:rgba(255,255,255,.2);color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;`)}
        >
          <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:20px;color:#fff;")}>{bagQty === 1 ? 'delete' : 'remove'}</span>
        </button>
        <button
          onClick={() => navigate('/cart')}
          style={css('flex:1;min-width:0;height:100%;padding:0;border:none;background:none;color:#fff;cursor:pointer;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;')}
        >
          <span style={css('font-weight:800;font-size:15px;')}>{bagQty} in bag</span>
          <span className="agx-eyebrow" style={css('font-size:8.5px;color:rgba(255,255,255,.8);')}>View bag</span>
        </button>
        <button
          onClick={onIncrease}
          aria-label="Increase quantity"
          style={css(`width:${step}px;height:${step}px;flex:none;padding:0;border:none;border-radius:12px;background:rgba(255,255,255,.2);color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;opacity:${atStockCap ? '.45' : '1'};`)}
        >
          <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:20px;color:#fff;")}>add</span>
        </button>
      </div>
    );
  };

  const renderPanel = (id: string, icon: string, title: string, meta: string, body: JSX.Element) => {
    const isOpen = !!openPanels[id];
    return (
      <div style={css('border:1px solid var(--ag-surface-3);border-radius:16px;overflow:hidden;background:var(--ag-surface);')}>
        <button onClick={() => togglePanel(id)} style={css('width:100%;display:flex;align-items:center;gap:12px;padding:16px 16px;border:none;background:none;cursor:pointer;text-align:left;')}>
          <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:20px;color:var(--ag-crimson);")}>{icon}</span>
          <span style={css('flex:1;font-weight:800;font-size:14.5px;color:var(--ag-ink);')}>{title}</span>
          {meta && <span style={css('font-size:12px;color:var(--ag-muted);font-weight:600;')}>{meta}</span>}
          <span aria-hidden="true" style={css(`font-family:'Material Symbols Outlined';font-size:22px;color:var(--ag-crimson);transition:transform .2s;transform:rotate(${isOpen ? 180 : 0}deg);`)}>expand_more</span>
        </button>
        {isOpen && <div style={css('padding:0 16px 18px;')}>{body}</div>}
      </div>
    );
  };

  const renderCard = (p: (typeof PRODUCTS)[number]) => {
    return (
      <CardLink key={p.id} to={routes.product(p)} label={p.title} className="agx-lift">
        <div className="agx-prod-media agx-zoom" style={css(`background:${TONES[p.tone]};`)}>
          <ImageSlot src={p.image} placeholder={p.title} className="agx-prod-fill" />
          {p.featured && (
            <div style={css('position:absolute;left:9px;top:9px;display:flex;align-items:center;gap:5px;background:linear-gradient(135deg,#D9B25A,#B0863B);color:#fff;padding:4px 9px;border-radius:999px;')}>
              <span className="agx-eyebrow" style={css('font-size:8px;letter-spacing:.14em;')}>Featured</span>
            </div>
          )}
          <WishButton
            wished={!!wishlist[p.id]}
            title={p.title}
            size={34}
            onToggle={(e) => { e.stopPropagation(); toggleWish(p.id); }}
            className="agx-card-wish"
          />
        </div>
        <div style={css('padding:10px 2px 0;')}>
          <div className="agx-card-title" style={css('font-size:14px;font-weight:700;')}>{p.title}</div>
          <div className="agx-card-sub" style={css('font-size:12px;color:var(--ag-muted);margin-top:2px;')}>{p.boutique}</div>
          <div style={css('display:flex;align-items:center;justify-content:space-between;margin-top:6px;')}>
            <span style={css("font-variant-numeric:tabular-nums;font-weight:700;color:var(--ag-crimson);font-size:18px;")}>{fmt(p.price)}</span>
            {showsRating(p.rating, p.reviews) && (
              <span style={css('display:flex;align-items:center;gap:3px;font-size:12px;font-weight:700;color:var(--ag-ink-2);')}>
                <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:14px;color:var(--ag-star);")}>star</span>{p.rating}
              </span>
            )}
          </div>
        </div>
      </CardLink>
    );
  };

  return (
    <div className="agx-blend-root agx-pdp-root" style={css('width:100vw;margin-left:calc(50% - 50vw);min-height:100%;background:var(--ag-bg);')}>
      <div style={css('max-width:1300px;margin:0 auto;padding:14px clamp(16px,4vw,44px) 0;')}>
        <nav aria-label="Breadcrumb" style={css('display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--ag-muted);')}>
          <Link to="/" style={css('color:var(--ag-muted);')}>Home</Link><span aria-hidden="true">/</span>
          <Link to="/shop" style={css('color:var(--ag-muted);')}>{ap.cat}</Link><span aria-hidden="true">/</span>
          <span aria-current="page" style={css('color:var(--ag-ink);font-weight:700;')}>{ap.title}</span>
        </nav>
      </div>

      <div className="agx-pdp" style={css('max-width:1300px;margin:0 auto;')}>
        <div className="agx-pdp-media" style={css('padding:clamp(16px,2.5vw,28px) 0 clamp(16px,2.5vw,28px) clamp(16px,4vw,44px);')}>
          <div style={css(`position:relative;aspect-ratio:4/5;max-height:78vh;background:${TONES[ap.tone]};overflow:hidden;border-radius:24px;box-shadow:0 24px 54px -34px rgba(107,20,54,.5);`)}>
            <div
              ref={galleryRef}
              onScroll={onGalleryScroll}
              className="agx-scroll"
              style={css('position:absolute;inset:0;display:flex;overflow-x:auto;overflow-y:hidden;scroll-snap-type:x mandatory;-webkit-overflow-scrolling:touch;overscroll-behavior-x:contain;')}
            >
              {gallery.map((src, i) => (
                <div
                  key={`${ap.id}-g${i}`}
                  onPointerDown={onSlidePointerDown}
                  onClick={onSlideClick}
                  style={css('position:relative;flex:0 0 100%;width:100%;height:100%;scroll-snap-align:center;scroll-snap-stop:always;cursor:zoom-in;')}
                >
                  {/* The first slide is the product page's LCP element, so it
                      is eager and high-priority; the rest stay lazy.

                      `sizes` matters more here than anywhere else in the app.
                      This frame is the full width of the viewport on a phone
                      and ~620px of the two-column layout from 900px up; left to
                      ImageSlot's grid-tile default it claimed half that, so the
                      browser fetched a 480w file and stretched it — which is
                      why the photo read as soft until the zoom viewer (which
                      loads the original) opened over it. */}
                  <ImageSlot
                    src={src}
                    placeholder={ap.title}
                    alt={i === 0
                      ? `${ap.title} — ${ap.cat}${ap.fabric ? ` in ${ap.fabric}` : ''} from ${ap.boutique}, ${ap.city}`
                      : `${ap.title} — photo ${i + 1} of ${gallery.length}`}
                    priority={i === 0}
                    sizes="(min-width: 900px) 620px, 100vw"
                    detail
                    style={css('position:absolute;inset:0;')}
                  />
                </div>
              ))}
            </div>
            {/* Goes back where the buyer came from — a search, a boutique, a
                "See all" grid — instead of always dropping them on Home and
                losing their place. Home is only the fallback for a cold deep
                link with no history behind it. */}
            <button onClick={goBack} aria-label="Go back" title="Back" style={css('position:absolute;left:16px;top:16px;width:44px;height:44px;border-radius:14px;border:none;background:rgba(255,255,255,.92);cursor:pointer;display:flex;align-items:center;justify-content:center;box-shadow:0 10px 26px -12px rgba(0,0,0,.4);')}>
              <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';color:var(--ag-crimson);")}>arrow_back</span>
            </button>
            {/* No zoom button: the photo itself opens the viewer on tap, and
                `cursor:zoom-in` on the slide says so without extra chrome. */}
            <div style={css('position:absolute;right:16px;top:16px;display:flex;gap:10px;')}>
              <button
                onClick={onShare}
                aria-label={`Share ${ap.title}`}
                title="Share"
                style={css('width:44px;height:44px;border-radius:14px;border:none;background:rgba(255,255,255,.92);cursor:pointer;display:flex;align-items:center;justify-content:center;box-shadow:0 10px 26px -12px rgba(0,0,0,.4);')}
              >
                <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';color:var(--ag-crimson);")}>share</span>
              </button>
              <WishButton
                wished={!!wishlist[ap.id]}
                title={ap.title}
                size={44}
                onToggle={() => toggleWish(ap.id)}
              />
            </div>

            {gallery.length > 1 && (
              <>
                {imgIndex > 0 && (
                  <button aria-label="Previous photo" className="agx-gal-arrow" onClick={() => goToImage(imgIndex - 1)} style={css('position:absolute;left:14px;top:50%;transform:translateY(-50%);width:42px;height:42px;border-radius:50%;border:none;background:rgba(255,255,255,.94);cursor:pointer;align-items:center;justify-content:center;box-shadow:0 10px 26px -12px rgba(0,0,0,.45);')}>
                    <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';color:var(--ag-crimson);")}>chevron_left</span>
                  </button>
                )}
                {imgIndex < gallery.length - 1 && (
                  <button aria-label="Next photo" className="agx-gal-arrow" onClick={() => goToImage(imgIndex + 1)} style={css('position:absolute;right:14px;top:50%;transform:translateY(-50%);width:42px;height:42px;border-radius:50%;border:none;background:rgba(255,255,255,.94);cursor:pointer;align-items:center;justify-content:center;box-shadow:0 10px 26px -12px rgba(0,0,0,.45);')}>
                    <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';color:var(--ag-crimson);")}>chevron_right</span>
                  </button>
                )}
                {/* The dot stays 7px; the BUTTON around it is 44px tall and
                    transparent, so the thumb has something to hit. As 7×7
                    controls these were unhittable, and a buyer who missed them
                    never discovered photos 2–4. Negative margins keep the pill
                    visually identical. */}
                <div style={css('position:absolute;left:50%;bottom:16px;transform:translateX(-50%);display:flex;align-items:center;gap:6px;padding:7px 10px;border-radius:999px;background:rgba(36,16,25,.42);backdrop-filter:blur(6px);')}>
                  {gallery.map((_, i) => (
                    <button
                      key={`${ap.id}-d${i}`}
                      aria-label={`Go to photo ${i + 1}`}
                      aria-current={i === imgIndex}
                      onClick={() => goToImage(i)}
                      style={css('display:flex;align-items:center;justify-content:center;width:26px;height:44px;margin:-18px -9px;padding:0;border:none;background:none;cursor:pointer;')}
                    >
                      <span
                        aria-hidden="true"
                        style={css(`display:block;width:${i === imgIndex ? 18 : 7}px;height:7px;border-radius:999px;background:${i === imgIndex ? '#fff' : 'rgba(255,255,255,.5)'};transition:width .25s ease,background .25s ease;`)}
                      />
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
          {thumbs.length > 1 && (
            <div className="agx-scroll" style={css('display:flex;gap:10px;margin-top:14px;overflow-x:auto;padding-bottom:2px;')}>
              {thumbs.map((t, i) => (
                <button
                  key={t.id}
                  onClick={() => goToImage(i)}
                  aria-label={`Show photo ${i + 1}`}
                  style={css(`width:64px;height:64px;flex:none;padding:0;border:none;border-radius:12px;overflow:hidden;background:${TONES[ap.tone]};box-shadow:0 0 0 ${t.ring};cursor:pointer;position:relative;opacity:${i === imgIndex ? 1 : 0.72};transition:opacity .2s ease,box-shadow .2s ease;`)}
                >
                  {/* Decorative: the button already announces "Show photo 3",
                      so an alt here would make a screen reader say it twice.
                      Passing "" is the explicit mark — omitting it entirely
                      makes ImageSlot fall back to the placeholder text. */}
                  <ImageSlot src={t.src} alt="" sizes="64px" style={css('position:absolute;inset:0;')} />
                </button>
              ))}
            </div>
          )}
        </div>

        <div style={css('padding:clamp(20px,3vw,40px) clamp(16px,4vw,44px);display:flex;flex-direction:column;')}>
          <div className="agx-eyebrow" style={css('font-size:11px;color:var(--ag-crimson);')}>{ap.cat} · {ap.occasion}</div>
          <h1 style={css("font-family:var(--ag-display);font-weight:700;font-size:clamp(30px,3.2vw,46px);line-height:1.06;letter-spacing:-.015em;margin:10px 0 0;padding-bottom:2px;")}>{ap.title}</h1>
          <div style={css('display:flex;align-items:center;gap:14px;margin-top:12px;flex-wrap:wrap;')}>
            <div style={css("font-variant-numeric:tabular-nums;font-weight:700;color:var(--ag-crimson);font-size:clamp(26px,2.8vw,38px);")}>{fmt(ap.price)}</div>
            {hasMrp && (
              <>
                <span style={css('text-decoration:line-through;color:var(--ag-muted-soft);font-size:16px;font-weight:700;')}>{fmt(ap.mrp as number)}</span>
                <span style={css('background:var(--ag-good-bg);color:var(--ag-good-text);font-size:11px;font-weight:800;padding:5px 9px;border-radius:8px;')}>{discountPct}% off</span>
              </>
            )}
            {/* Nothing is lost by hiding this below the threshold: it is a
                shortcut to the Ratings & reviews panel, which is still on the
                page and still invites the first review.
                See src/lib/ratingDisplay.ts. */}
            {showsRating(ap.rating, ap.reviews) && (
            <button
              onClick={jumpToReviews}
              style={css('display:flex;align-items:center;gap:5px;font-size:13px;font-weight:700;color:var(--ag-ink-2);background:var(--ag-bg);border:1px solid var(--ag-surface-3);border-radius:10px;padding:6px 10px;cursor:pointer;')}
            >
              <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:16px;color:var(--ag-star);")}>star</span>{ap.rating} <span style={css('color:var(--ag-muted);font-weight:500;')}>· {reviewsF(ap.reviews)} {ap.reviews === 1 ? 'review' : 'reviews'}</span>
            </button>
            )}
            <span style={css(`font-size:12.5px;font-weight:800;color:${stockFg};`)}>{stockLabel}</span>
          </div>

          <div style={css('display:flex;flex-wrap:wrap;gap:9px;margin-top:20px;')}>
            {(showAllTags ? highlights : highlights.slice(0, 4)).map((h) => (
              <span key={h.label} style={css('display:flex;align-items:center;gap:7px;background:var(--ag-bg);border:1px solid var(--ag-surface-3);border-radius:12px;padding:9px 13px;font-size:12.5px;font-weight:700;color:var(--ag-ink-2);')}>
                <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:17px;color:var(--ag-crimson);")}>{h.icon}</span>{h.label}
              </span>
            ))}
            {/* Collapse a long occasion list (migration 0131) behind a pill that
                matches the chips but reads as a control — crimson, with a chevron. */}
            {highlights.length > 4 && (
              <button
                type="button"
                onClick={() => setShowAllTags((v) => !v)}
                aria-expanded={showAllTags}
                style={css('display:flex;align-items:center;gap:5px;background:var(--ag-surface);border:1px solid var(--ag-crimson);border-radius:12px;padding:9px 13px;font-size:12.5px;font-weight:800;color:var(--ag-crimson);cursor:pointer;font-family:inherit;')}
              >
                {showAllTags ? 'Show less' : `+${highlights.length - 4} more`}
                <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:16px;")}>{showAllTags ? 'expand_less' : 'expand_more'}</span>
              </button>
            )}
          </div>

          {/* The one link on the site that says a shop's name and points at that
              shop's page — repeated across every piece it lists.

              It was a `<div onClick={navigate}>`, so it was not a link at all:
              nothing crawling the catalogue could get from a product to the shop
              that sells it, and the shop's own name — the exact words someone
              types into Google to find it — was anchor text on nothing. It also
              navigated to `/boutique/<uuid>`, which the edge answers with a 301
              to the slug, so every visit paid for a redirect.

              `boutiqueLink` prefers the slug and falls back to the id; where
              neither resolves the row stays a button, because a link with no
              destination is worse than the toast. */}
          {boutiqueLink ? (
            <CardLink
              to={boutiqueLink}
              label={`Visit ${ap.boutique}`}
              className="agx-lift"
              style={css('display:flex;align-items:center;gap:11px;margin-top:20px;padding:13px 15px;background:var(--ag-bg);border:1px solid var(--ag-surface-3);border-radius:16px;')}
            >
              {shopRow}
            </CardLink>
          ) : (
            <div onClick={openBoutique} className="agx-lift" style={css('display:flex;align-items:center;gap:11px;margin-top:20px;padding:13px 15px;background:var(--ag-bg);border:1px solid var(--ag-surface-3);border-radius:16px;cursor:pointer;')}>
              {shopRow}
            </div>
          )}

          {/* ── The same piece in its other colours (migration 0103) ──────────
              Each colour is its own listing with its own photos, price and
              stock, so the swatch is that colour's actual cover photo and the
              tap is a real navigation — reviews, delivery and stock all belong
              to the colour being looked at. A price only appears where the
              colour costs something different, so a set priced alike stays
              quiet and a dearer colour warns before the tap. */}
          {colourSet.length > 1 && (
            <div style={css('margin-top:24px;')}>
              <div className="agx-eyebrow" style={css('font-size:10px;color:var(--ag-muted);')}>
                Colour{ap.color ? ` · ${ap.color}` : ''}
              </div>
              <div style={css('display:flex;gap:10px;flex-wrap:wrap;margin-top:9px;')}>
                {colourSet.map((c) => {
                  const on = c.id === ap.id;
                  const gone = c.stock === 0;
                  const differs = Number(c.price) !== Number(ap.price);
                  const tile = (
                    <div style={css(`width:84px;border:1.5px solid ${on ? 'var(--ag-crimson)' : 'var(--ag-border)'};border-radius:14px;overflow:hidden;background:var(--ag-bg);`)}>
                      <div style={css(`position:relative;width:100%;height:96px;opacity:${gone ? 0.5 : 1};`)}>
                        <ImageSlot src={c.image} placeholder={c.title} sizes="84px" style={css('position:absolute;inset:0;')} />
                      </div>
                      <div style={css('padding:5px 7px 7px;')}>
                        <div style={css(`font-size:11px;font-weight:800;color:${on ? 'var(--ag-crimson)' : 'var(--ag-ink)'};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;`)}>
                          {c.color || 'Colour'}
                        </div>
                        {gone ? (
                          <div style={css('font-size:10px;font-weight:800;color:var(--ag-muted);')}>Sold out</div>
                        ) : differs ? (
                          <div style={css('font-size:10px;font-weight:800;color:var(--ag-ink-2);')}>
                            {fmt(c.price)}
                            {c.mrp && c.mrp > c.price && (
                              <span style={css('margin-left:4px;font-weight:700;color:var(--ag-muted);text-decoration:line-through;')}>{fmt(c.mrp)}</span>
                            )}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  );
                  // The colour already being read is not a link to itself.
                  return on ? (
                    <div key={c.id} aria-current="true">{tile}</div>
                  ) : (
                    <CardLink key={c.id} to={routes.product(c)} label={`${c.title} in ${c.color || 'another colour'}`} className="agx-lift">
                      {tile}
                    </CardLink>
                  );
                })}
              </div>
            </div>
          )}

          <div style={css('display:flex;align-items:flex-start;gap:36px;margin-top:24px;flex-wrap:wrap;')}>
            {/* Ref + flash target: a tap on "Add to Bag" with no size scrolls here
                and briefly rings this block (see `nudgeToSize`). `outline` is used
                over `box-shadow`/padding so the flash never shifts the layout, and
                `scroll-margin-top` keeps it clear of the sticky header. */}
            <div
              ref={sizeRef}
              style={css(`scroll-margin-top:100px;border-radius:14px;outline:2px solid ${sizeNudge ? 'var(--ag-crimson)' : 'transparent'};outline-offset:8px;transition:outline-color .25s ease;`)}
            >
              <div style={css('display:flex;align-items:center;justify-content:space-between;gap:14px;')}>
                <span id="agx-size-label" className="agx-eyebrow" style={css('font-size:10px;color:var(--ag-muted);')}>Size{selectedSize ? ` · ${selectedSize}` : ' · Select a size'}</span>
                {/* 21px tall with no padding was under WCAG 2.5.8's 24px floor,
                    on a control a buyer reaches for precisely when they are
                    unsure of their size. Padded out, with negative margins so
                    the row's spacing is unchanged. */}
                <button type="button" onClick={() => setShowSizeChart(true)} style={css('display:flex;align-items:center;gap:4px;min-height:32px;font-size:11px;font-weight:700;color:var(--ag-crimson);border:none;background:none;padding:0 6px;margin:0 -6px;cursor:pointer;')}>
                  <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:14px;")}>straighten</span>Size guide
                </button>
              </div>
              {/* Real buttons in a radiogroup, not styled spans: the chips were
                  unreachable by keyboard and announced as plain text, so a
                  buyer who can't use a pointer could never choose a size — and
                  a size is required before the piece can be bagged. */}
              <div role="radiogroup" aria-labelledby="agx-size-label" style={css('display:flex;gap:8px;margin-top:9px;flex-wrap:wrap;')}>
                {sizeOptions.map((s) => {
                  const on = selectedSize === s;
                  // Struck through rather than hidden: a buyer looking for their
                  // own size needs to see that the shop cuts it and is out,
                  // not silently conclude the piece was never made in it.
                  const left = sizeLeft(s);
                  const gone = left === 0;
                  return (
                    <button
                      key={s}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      aria-label={gone ? `Size ${s} — sold out` : `Size ${s}`}
                      aria-disabled={gone}
                      disabled={gone}
                      onClick={() => pickSize(s)}
                      style={css(`width:44px;height:44px;padding:0;border-radius:12px;border:1.5px solid ${on ? 'var(--ag-crimson)' : 'var(--ag-border)'};background:${on ? 'var(--ag-surface-2)' : 'transparent'};color:${gone ? 'var(--ag-muted-soft)' : on ? 'var(--ag-crimson)' : 'var(--ag-ink-2)'};display:flex;align-items:center;justify-content:center;font-weight:${on ? 800 : 700};font-size:14px;cursor:${gone ? 'not-allowed' : 'pointer'};font-family:inherit;text-decoration:${gone ? 'line-through' : 'none'};`)}
                    >{s}</button>
                  );
                })}
              </div>
              {/* The piece-wide "Low · 2 left" says nothing about the size in
                  hand once stock is counted per size, and the two can disagree
                  wildly — 40 in stock, one left in L. */}
              {selectedLeft != null && selectedLeft > 0 && selectedLeft <= 5 && (
                <span style={css('display:block;margin-top:8px;font-size:11.5px;font-weight:800;color:var(--ag-gold-text);')}>
                  Only {selectedLeft} left in {selectedSize}
                </span>
              )}
            </div>
            {/* The swatch strip above already names the colour when there is a
                set; this stands in for it when the piece is on its own. */}
            {ap.color && colourSet.length <= 1 && (
              <div>
                <div className="agx-eyebrow" style={css('font-size:10px;color:var(--ag-muted);')}>Colour</div>
                <div style={css('display:flex;align-items:center;height:44px;margin-top:9px;padding:0 16px;border-radius:12px;border:1.5px solid var(--ag-border);background:var(--ag-bg);font-weight:700;font-size:14px;color:var(--ag-ink-2);')}>{ap.color}</div>
              </div>
            )}
          </div>

          <div className="agx-pdp-actions" style={css('display:flex;gap:12px;margin-top:26px;flex-wrap:wrap;')}>
            <button onClick={openChat} style={css('flex:1;min-width:160px;height:56px;border:1.5px solid #D6336C;background:var(--ag-surface);color:var(--ag-crimson);border-radius:16px;font-weight:800;font-size:15px;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px;')}>
              <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:21px;")}>chat</span>Chat
            </button>
            {renderBagControl(56)}
          </div>

          {/* Delivery is priced by distance (0077) and by the live courier rate
              (0120), so the exact charge is a question only the buyer's full
              delivery address can answer. Rather than ask for a pincode here, we
              say plainly that it is added at checkout — the address the parcel
              actually goes to is captured there. */}
          <div style={css('margin-top:14px;padding:12px 14px;border:1px solid var(--ag-surface-3);border-radius:14px;background:var(--ag-surface);display:flex;align-items:center;gap:10px;')}>
            <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:20px;color:var(--ag-crimson);flex:none;")}>local_shipping</span>
            <span style={css('font-size:12.5px;font-weight:700;color:var(--ag-ink-2);line-height:1.5;')}>
              Price will differ at final checkout due to delivery charge.
            </span>
          </div>

          {/* FEATURE BADGES — the seller's own picks (migration 0054), never a
              claim the app invented. A product listed before the seller form
              grew this simply has no grid. */}
          {badges.length > 0 && (
            <div style={css('display:grid;grid-template-columns:repeat(3,1fr);margin-top:24px;border:1px solid var(--ag-surface-3);border-radius:16px;overflow:hidden;background:var(--ag-surface);')}>
              {badges.map((b, i) => (
                <div
                  key={b.id}
                  style={css(`display:flex;flex-direction:column;align-items:center;justify-content:flex-start;gap:8px;text-align:center;padding:18px 8px;border-left:${i % 3 === 0 ? 'none' : '1px solid var(--ag-surface-3)'};border-top:${i < 3 ? 'none' : '1px solid var(--ag-surface-3)'};`)}
                >
                  <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:26px;color:var(--ag-ink);")}>{b.icon}</span>
                  <span style={css('font-size:12.5px;font-weight:700;color:var(--ag-ink-2);line-height:1.3;')}>{b.label}</span>
                </div>
              ))}
            </div>
          )}

          {/* ACCORDION PANELS */}
          <div style={css('display:flex;flex-direction:column;gap:10px;margin-top:24px;')}>
            {/* No invented copy here any more: the description is the seller's
                or the section doesn't appear. It used to print "Handcrafted with
                intricate zari work" over any piece whose seller left it blank —
                a claim the platform had no basis for. New listings must fill it. */}
            {ap.description && renderPanel('description', 'description', 'Description', '', (
              <div style={css('color:var(--ag-ink-2);font-size:14.5px;line-height:1.65;white-space:pre-line;')}>{ap.description}</div>
            ))}

            {offers.length > 0 && renderPanel('offers', 'sell', 'Offers', `${offers.length}`, (
              <div style={css('display:flex;flex-direction:column;gap:9px;')}>
                {offers.map((c) => (
                  <div key={c.id} style={css('display:flex;gap:11px;padding:12px 13px;background:var(--ag-bg);border:1px dashed var(--ag-border);border-radius:13px;')}>
                    <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:19px;color:var(--ag-crimson);flex:none;")}>local_activity</span>
                    <div style={css('min-width:0;')}>
                      <div style={css('font-size:13.5px;font-weight:800;color:var(--ag-ink);')}>
                        {offerLine(c)} <span style={css('color:var(--ag-crimson);')}>· {c.code}</span>
                      </div>
                      {c.description && <div style={css('font-size:12px;color:var(--ag-ink-2);margin-top:3px;line-height:1.5;')}>{c.description}</div>}
                      {c.min_subtotal > 0 && (
                        <div style={css('font-size:11.5px;color:var(--ag-muted);margin-top:3px;font-weight:600;')}>On orders above {fmt(c.min_subtotal)}</div>
                      )}
                    </div>
                  </div>
                ))}
                <div style={css('font-size:11.5px;color:var(--ag-muted);font-weight:600;')}>Apply the code at checkout.</div>
              </div>
            ))}

            {renderPanel('specs', 'checklist', 'Specifications', '', (
              <div style={css('border:1px solid var(--ag-surface-3);border-radius:14px;overflow:hidden;')}>
                {specs.map((s, i) => (
                  <div key={`${s.label}-${i}`} style={css(`display:flex;align-items:center;gap:12px;padding:11px 14px;font-size:13.5px;background:${i % 2 === 0 ? 'var(--ag-bg)' : 'var(--ag-surface)'};`)}>
                    <span style={css('flex:none;width:104px;color:var(--ag-muted);font-weight:600;')}>{s.label}</span>
                    <span style={css('flex:1;color:var(--ag-ink);font-weight:700;')}>{s.value}</span>
                  </div>
                ))}
              </div>
            ))}

            {ap.washCare && renderPanel('wash', 'local_laundry_service', 'Wash Care', '', (
              <div style={css('color:var(--ag-ink-2);font-size:14.5px;line-height:1.65;white-space:pre-line;')}>{ap.washCare}</div>
            ))}

            {ap.feedingFriendly && renderPanel('feeding', 'child_care', 'Feeding Friendly', '', (
              <div style={css('color:var(--ag-ink-2);font-size:14.5px;line-height:1.65;white-space:pre-line;')}>
                {ap.feedingNote?.trim()
                  ? ap.feedingNote
                  : 'This piece is designed with nursing access, so it can be worn comfortably while feeding.'}
              </div>
            ))}

            {/* Every card here is the SELLER's own answer about this parcel.
                The two summary tiles this panel used to lead with — a delivery
                figure and a "Verified boutique" badge — were not: the charge is
                priced by distance and confirmed at checkout (noted under the buy
                actions above), and verification is a fact about the shop, not about
                shipping, and is already shown on the boutique row. What is left
                is what the seller filled in. */}
            {renderPanel('delivery', 'local_shipping', 'Shipping Information', '', (
              <div style={css('display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;')}>
                {/* DISPATCH — when the parcel actually leaves, in the seller's
                    own answer (migration 0078). A single platform "3–7 working
                    days" covered a shop with stock on the shelf and one that
                    cuts to measure; only the transit half of that was ever the
                    platform's to promise, so it stays as the muted second line
                    rather than being read as the arrival date. */}
                <div style={css('padding:13px 14px;background:var(--ag-bg);border:1px solid var(--ag-surface-3);border-radius:14px;')}>
                  <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:20px;color:var(--ag-crimson);")}>schedule</span>
                  <div style={css('font-size:13px;font-weight:800;color:var(--ag-ink);margin-top:6px;line-height:1.35;')}>{dispatchLabel(fulfilment)}</div>
                  <div style={css('font-size:11.5px;color:var(--ag-muted);margin-top:3px;line-height:1.45;')}>
                    {`Then ${POLICY_TERMS.deliveryEstimate} in transit.`}
                  </div>
                </div>

                {/* RETURNS — THIS BOUTIQUE's window (migration 0078). It used to
                    print `POLICY_TERMS.returnWindowDays` — a compile-time 7 —
                    and was the last surface in the app reading that constant
                    instead of the configured value. With returns set to 0, as
                    production had them, the page promised a 7-day window that
                    `request_return()` refused on sight. The shop's own number is
                    now what is shown and what the server enforces. */}
                <div style={css('padding:13px 14px;background:var(--ag-bg);border:1px solid var(--ag-surface-3);border-radius:14px;')}>
                  <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:20px;color:var(--ag-crimson);")}>autorenew</span>
                  <div style={css('font-size:13px;font-weight:800;color:var(--ag-ink);margin-top:6px;line-height:1.35;')}>{returnsLabel(fulfilment)}</div>
                  <div style={css('font-size:11.5px;color:var(--ag-muted);margin-top:3px;line-height:1.45;')}>{returnsDetail(fulfilment)}</div>
                </div>

                {/* The seller's own coverage area, in their words — not every
                    boutique delivers everywhere, and this is the only place
                    that says so before checkout. */}
                {boutique?.deliveryAvailable !== false && boutique?.deliveryAreas && (
                  <div style={css('grid-column:1/-1;padding:13px 14px;background:var(--ag-bg);border:1px solid var(--ag-surface-3);border-radius:14px;')}>
                    <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:20px;color:var(--ag-crimson);")}>near_me</span>
                    <div style={css('font-size:13px;font-weight:800;color:var(--ag-ink);margin-top:6px;line-height:1.35;')}>Delivers to</div>
                    <div style={css('font-size:11.5px;color:var(--ag-muted);margin-top:3px;line-height:1.45;')}>{boutique.deliveryAreas}</div>
                  </div>
                )}

                {/* Anything true of this piece alone — made to order, ships
                    rolled, longer dispatch. Sits under the shop-wide rules
                    rather than replacing them, so the two can't contradict. */}
                {ap.shippingInfo?.trim() && (
                  <div style={css('grid-column:1/-1;padding:13px 14px;background:var(--ag-bg);border:1px solid var(--ag-surface-3);border-radius:14px;')}>
                    <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:20px;color:var(--ag-crimson);")}>info</span>
                    <div style={css('font-size:13px;font-weight:800;color:var(--ag-ink);margin-top:6px;line-height:1.35;')}>About this piece</div>
                    <div style={css('font-size:11.5px;color:var(--ag-muted);margin-top:3px;line-height:1.45;white-space:pre-line;')}>{ap.shippingInfo}</div>
                  </div>
                )}
              </div>
            ))}

            {/* Always shown, seller's wording or the platform's — a buyer judging
                a shade off a photo deserves the caveat on every product, not only
                the ones whose seller thought to write it. */}
            {renderPanel('colour', 'palette', 'Colour Disclaimer', '', (
              <div style={css('color:var(--ag-ink-2);font-size:14.5px;line-height:1.65;white-space:pre-line;')}>
                {ap.colorDisclaimer?.trim() || DEFAULT_COLOR_DISCLAIMER}
              </div>
            ))}

            {/* Ratings and reviews are one thing to the buyer — the score, the
                spread, then the reviews themselves — so they share one panel. */}
            <div ref={reviewsRef}>
              {renderPanel('ratings', 'star', 'Ratings & reviews', showsRating(ap.rating, ap.reviews) ? `${ap.rating} ★ · ${reviewsF(ap.reviews)}` : '', (
                <ProductReviews productId={ap.id} boutiqueId={boutiqueId} />
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* MORE FROM THIS BOUTIQUE */}
      {sameBoutique.length > 0 && (
        <div style={css('max-width:1300px;margin:0 auto;padding:clamp(20px,3vw,36px) clamp(16px,4vw,44px) 0;')}>
          <div style={css('display:flex;align-items:center;gap:12px;flex-wrap:wrap;')}>
            <BoutiqueLogo name={ap.boutique} src={boutique?.logo} size={44} radius={13} />
            <div style={css('flex:1;min-width:0;')}>
              <div className="agx-eyebrow" style={css('font-size:10.5px;color:var(--ag-crimson);')}>From the same shop</div>
              <div style={css("font-family:var(--ag-display);font-weight:700;font-size:clamp(22px,2.6vw,32px);line-height:1.08;margin-top:2px;")}>More from {ap.boutique}</div>
            </div>
            <a href="#" onClick={(e) => { e.preventDefault(); openBoutique(); }} style={css('display:flex;align-items:center;gap:5px;font-size:11px;font-weight:800;color:var(--ag-crimson);border:1.5px solid var(--ag-border);border-radius:999px;padding:9px 15px;')}>
              Visit shop<span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:16px;")}>arrow_forward</span>
            </a>
          </div>
          <div className="agx-pgrid" style={css('gap:clamp(12px,1.8vw,20px);margin-top:20px;')}>
            {sameBoutique.map((p) => renderCard(p))}
          </div>
        </div>
      )}

      {/* YOU MAY ALSO LIKE */}
      <div style={css('max-width:1300px;margin:0 auto;padding:clamp(24px,4vw,44px) clamp(16px,4vw,44px) clamp(28px,4vw,56px);')}>
        <div>
          <div className="agx-eyebrow" style={css('font-size:10.5px;color:var(--ag-crimson);')}>Complete the look</div>
          <div style={css("font-family:var(--ag-display);font-weight:700;font-size:clamp(26px,3vw,38px);line-height:1.06;margin-top:6px;")}>You may also like</div>
          <div style={css('color:var(--ag-muted);font-size:13px;margin-top:6px;')}>
            {youMayLike.length} more {youMayLike.length === 1 ? 'piece' : 'pieces'} to explore — tap the heart to save any for later.
          </div>
        </div>
        <div className="agx-pgrid" style={css('gap:clamp(12px,1.8vw,20px);margin-top:22px;')}>
          {youMayLike.map((p) => renderCard(p))}
        </div>
      </div>

      {/* EXPLORE BOUTIQUES — shop profiles to discover, matching the home page's
          "Best-selling boutiques" card (cover · logo · name · city · styles /
          rating). Each card opens that shop's profile. */}
      {exploreBoutiques.length > 0 && (
        <div style={css('max-width:1300px;margin:0 auto;padding:0 clamp(16px,4vw,44px) clamp(28px,4vw,56px);')}>
          <div>
            <div className="agx-eyebrow" style={css('font-size:10.5px;color:var(--ag-crimson);')}>Shops you may love</div>
            <div style={css("font-family:var(--ag-display);font-weight:700;font-size:clamp(26px,3vw,38px);line-height:1.06;margin-top:6px;")}>Explore boutiques</div>
            <div style={css('color:var(--ag-muted);font-size:13px;margin-top:6px;')}>
              Verified independent boutiques across India — tap any to visit the shop.
            </div>
          </div>
          <div className="agx-pgrid" style={css('gap:clamp(12px,1.8vw,20px);margin-top:22px;')}>
            {exploreBoutiques.map((b) => (
              <div
                key={b.id}
                onClick={() => navigate(routes.boutique(b))}
                className="agx-lift"
                role="link"
                tabIndex={0}
                onKeyDown={(e) => { if (e.key === 'Enter') navigate(routes.boutique(b)); }}
                aria-label={`Visit ${b.name}`}
                style={css('cursor:pointer;background:var(--ag-surface);border:1px solid var(--ag-surface-3);border-radius:18px;overflow:hidden;box-shadow:0 14px 34px -28px rgba(107,20,54,.5);')}
              >
                <div className="agx-thumb-media" style={css(`aspect-ratio:16/9;background:${TONES[b.tone ?? 0]};position:relative;`)}>
                  <ImageSlot src={b.image || b.logo} placeholder={b.name} fallback="brand" sizes="320px" style={css('position:absolute;inset:0;')} />
                </div>
                <div style={css('padding:13px 15px 15px;')}>
                  <div style={css('display:flex;align-items:center;gap:10px;')}>
                    <BoutiqueLogo name={b.name} src={b.logo} size={40} radius={12} />
                    <div style={css('min-width:0;flex:1;')}>
                      <div style={css('display:flex;align-items:center;gap:5px;')}>
                        <span style={css("font-weight:700;font-size:15.5px;line-height:1.1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;")}>{b.name}</span>
                        {b.verified && <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:15px;color:#3A9BE0;flex:none;")}>verified</span>}
                      </div>
                      <div style={css('color:var(--ag-muted);font-size:12px;display:flex;align-items:center;gap:3px;margin-top:2px;')}>
                        <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:14px;")}>location_on</span>{b.city}
                      </div>
                    </div>
                  </div>
                  <div style={css('display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:12px;padding-top:11px;border-top:1px solid var(--ag-border-soft);')}>
                    <div style={css("font-variant-numeric:tabular-nums;font-size:11px;color:var(--ag-muted-soft);letter-spacing:.04em;")}>{b.products} {b.products === 1 ? 'style' : 'styles'}</div>
                    {showsRating(b.rating, b.reviews) && (
                      <div style={css('display:flex;align-items:center;gap:4px;font-size:12.5px;font-weight:700;background:var(--ag-bg);border:1px solid var(--ag-surface-3);border-radius:10px;padding:4px 9px;white-space:nowrap;')}>
                        <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:15px;color:var(--ag-star);")}>star</span>{b.rating} <span style={css('color:var(--ag-muted-soft);font-weight:600;')}>· {b.reviews}</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* STICKY MOBILE ACTION BAR
          Also the page's navigation: on phones this bar REPLACES the five-tab
          dock (see `body:has(.agx-pdp-root) .agx-dock` in index.css). Stacking a
          floating dock on top of a full-width action bar spent ~160px of a phone
          screen on chrome and put two competing bottom bars in the same thumb
          zone. The dock's job here was only ever "get me out of this product",
          which is what Back does — and it does it better, because it returns to
          the grid the buyer was actually browsing instead of a fixed tab. */}
      <div className="agx-pdp-sticky">
        <button
          onClick={goBack}
          aria-label="Go back"
          title="Back"
          className="agx-pdp-backbtn"
          style={css('flex:none;width:52px;height:52px;border:1.5px solid var(--ag-border);background:var(--ag-surface);color:var(--ag-crimson);border-radius:16px;cursor:pointer;display:flex;align-items:center;justify-content:center;')}
        >
          <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:22px;")}>arrow_back</span>
        </button>
        <button onClick={openChat} className="agx-pdp-chat" style={css('flex:none;width:116px;height:52px;border:1.5px solid var(--ag-border);background:var(--ag-surface);color:var(--ag-crimson);border-radius:16px;font-weight:800;font-size:15px;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px;')}>
          <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:20px;")}>chat</span>
          <span className="agx-pdp-chat-label">Chat</span>
        </button>
        {/* Wrapper so the CSS can relax the bag control's 160px floor on narrow
            phones without the inline style winning. */}
        <div className="agx-pdp-bag" style={css('flex:1;min-width:0;display:flex;')}>
          {renderBagControl(52)}
        </div>
      </div>

      {/* FULL-SCREEN PHOTO VIEWER */}
      {zoomOpen && (
        <ImageZoom
          images={gallery}
          index={imgIndex}
          title={ap.title}
          onIndexChange={goToImage}
          onClose={() => setZoomOpen(false)}
        />
      )}

      {/* SIZE CHART MODAL */}
      {showSizeChart && (
        <div onClick={() => setShowSizeChart(false)} style={css('position:fixed;inset:0;z-index:1000;background:rgba(36,16,25,.55);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;padding:20px;')}>
          <div onClick={(e) => e.stopPropagation()} style={css('width:100%;max-width:520px;max-height:88vh;overflow-y:auto;background:var(--ag-surface);border-radius:22px;box-shadow:0 30px 70px -30px rgba(107,20,54,.6);padding:24px clamp(18px,3vw,28px);')}>
            <div style={css('display:flex;align-items:flex-start;justify-content:space-between;gap:14px;')}>
              <div>
                <div className="agx-eyebrow" style={css('font-size:10.5px;color:var(--ag-crimson);')}>Fit guide</div>
                <div style={css("font-family:var(--ag-display);font-weight:700;font-size:24px;line-height:1.1;margin-top:4px;")}>Size chart</div>
                <div style={css('color:var(--ag-muted);font-size:12.5px;margin-top:4px;')}>{isSaree ? 'Blouse measurements in inches' : 'Body measurements in inches'}</div>
              </div>
              <button onClick={() => setShowSizeChart(false)} style={css('width:38px;height:38px;flex:none;border-radius:11px;border:none;background:var(--ag-bg);cursor:pointer;display:flex;align-items:center;justify-content:center;')}>
                <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';color:var(--ag-crimson);")}>close</span>
              </button>
            </div>

            <div style={css('margin-top:18px;border:1px solid var(--ag-surface-3);border-radius:16px;overflow:hidden;')}>
              <table style={css('width:100%;border-collapse:collapse;font-size:13px;')}>
                <thead>
                  <tr style={css('background:var(--ag-bg);')}>
                    {['Size', ...sizeChartHeaders].map((h) => (
                      <th key={h} style={css('text-align:left;padding:11px 12px;font-size:10.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--ag-muted);')}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {sizeChart.map((r) => {
                    const on = r.size === selectedSize;
                    return (
                      <tr key={r.size} onClick={() => { pickSize(r.size); setShowSizeChart(false); }} style={css(`cursor:pointer;border-top:1px solid var(--ag-surface-3);background:${on ? 'var(--ag-surface-2)' : 'var(--ag-surface)'};`)}>
                        <td style={css(`padding:12px;font-weight:800;color:${on ? 'var(--ag-crimson)' : 'var(--ag-ink)'};`)}>{r.size}</td>
                        {sizeChartCols.map((c) => (
                          <td key={c} style={css('padding:12px;color:var(--ag-ink-2);')}>{r.measurements[c]}"</td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div style={css('display:flex;gap:10px;margin-top:16px;padding:14px;background:var(--ag-bg);border:1px solid var(--ag-surface-3);border-radius:14px;')}>
              <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:20px;color:var(--ag-crimson);")}>info</span>
              <div style={css('color:var(--ag-ink-2);font-size:12.5px;line-height:1.5;')}>
                Measure around the fullest part of your bust and natural waistline. If you fall between two sizes, we recommend sizing up. Need a custom fit? <a href="#" onClick={(e) => { e.preventDefault(); setShowSizeChart(false); openChat(); }} style={css('color:var(--ag-crimson);font-weight:700;')}>Chat with the boutique</a>.
              </div>
            </div>

            <button onClick={() => setShowSizeChart(false)} style={css('width:100%;margin-top:16px;height:50px;border:none;border-radius:14px;background:linear-gradient(135deg,#D6336C,#B02454);color:#fff;font-weight:800;font-size:14.5px;cursor:pointer;')}>
              {selectedSize ? `Done · ${selectedSize}` : 'Close'}
            </button>
          </div>
        </div>
      )}

    </div>
  );
}
