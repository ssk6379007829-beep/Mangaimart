/** `staff` is an employee: the admin console minus money, config and user
 *  management. See migration 0086 — the console nav is filtered by
 *  `STAFF_ROUTES` in `src/lib/staffAccess.ts`, but the real boundary is RLS. */
export type Role = 'buyer' | 'seller' | 'admin' | 'staff';
/**
 * Where a boutique sits in the seller lifecycle (migration 0021).
 *
 * `draft`             — created, still working through the 7-step setup wizard.
 * `pending`           — submitted, waiting on an admin.
 * `changes_requested` — admin sent back a correction list (`review_note`).
 * `approved`          — live to buyers.
 * `rejected`          — turned down, with the reason in `review_note`.
 */
export type BoutiqueStatus = 'draft' | 'pending' | 'changes_requested' | 'approved' | 'rejected';
/**
 * Fulfilment state. `rejected` is the seller turning the order down; `cancelled`
 * is the buyer walking away from a COD order before dispatch (migration 0022) —
 * they read differently to both sides and report differently.
 */
export type OrderStatus = 'pending' | 'accepted' | 'shipped' | 'delivered' | 'rejected' | 'cancelled';

/**
 * Settlement state, tracked separately from fulfilment because the two move
 * independently: a prepaid order is `paid` the moment it is written, while a
 * COD order stays `pending` until the seller confirms the cash arrived.
 */
export type PaymentStatus = 'pending' | 'paid' | 'failed' | 'refunded';
export type ProductStatus = 'pending' | 'active' | 'hidden' | 'rejected';
export type AccountStatus = 'active' | 'blocked';
export type SubPlan = 'boutique' | 'featured';
export type SubStatus = 'active' | 'due' | 'expired';
export type AdStatus =
  | 'pending_payment'
  | 'pending_review'
  | 'changes_requested'
  | 'scheduled'
  | 'live'
  | 'paused'
  | 'rejected'
  | 'refunded'
  | 'expired';
export type AdPlacementCode = 'sponsored_card' | 'home_hero' | 'boutique_promo';
export type AdSubjectType = 'product' | 'boutique';

export interface Database {
  public: {
    Tables: {
      /**
       * Pincode → district / state / localities (migration 0077).
       *
       * Public reference data, filled in lazily as buyers and sellers use
       * pincodes. It exists so the browser and the server resolve a delivery
       * zone from the SAME row — two independent lookups of one pincode can
       * disagree, and the disagreement would reject a legitimate checkout.
       * Written only through `upsert_pincode()`.
       */
      pincodes: {
        Row: {
          pincode: string;
          district: string;
          state: string;
          places: string[];
          fetched_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      /**
       * One row per browser tab session (migration 0107) — the durable half of
       * "who is on our site". Realtime presence answers "right now" and keeps
       * nothing; this is what survives the tab closing.
       *
       * Insert/Update are `never` on purpose: both tables are RLS-enabled with
       * no write policy at all, and every write goes through `track_visit()`.
       */
      site_visits: {
        Row: {
          id: string;
          visitor_id: string;
          user_id: string | null;
          role: string;
          name: string | null;
          location: string | null;
          device: string | null;
          referrer: string | null;
          entry_path: string | null;
          last_path: string | null;
          page_count: number;
          started_at: string;
          last_seen_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      /** One row per page within a visit, with its dwell time (migration 0107). */
      site_visit_pages: {
        Row: {
          id: number;
          visit_id: string;
          path: string;
          label: string | null;
          section: string | null;
          entered_at: string;
          left_at: string;
          seconds: number;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      profiles: {
        Row: {
          id: string;
          role: Role;
          full_name: string;
          phone: string | null;
          email: string | null;
          city: string | null;
          address: string | null;
          pincode: string | null;
          status: AccountStatus;
          deleted_at: string | null;
          updated_at: string | null;
          created_at: string;
          /**
           * Marketing consent (migration 0089). True = no announcements, new
           * arrivals or festival greetings. It never gates transactional mail —
           * orders, payouts, access changes and service updates go out either
           * way, which is why the sender keys off the TEMPLATE, not the flag.
           */
          marketing_opt_out: boolean;
          marketing_opt_out_at: string | null;
          /**
           * Bearer credential for the one-click unsubscribe link (0089). Only the
           * two SECURITY DEFINER RPCs should ever read it; never select it into a
           * list the browser renders.
           */
          unsubscribe_token: string;
        };
        Insert: Partial<Database['public']['Tables']['profiles']['Row']> & { id: string };
        Update: Partial<Database['public']['Tables']['profiles']['Row']>;
        Relationships: [];
      };
      boutiques: {
        Row: {
          id: string;
          owner_id: string;
          name: string;
          slug: string | null;
          city: string;
          area: string;
          description: string;
          tone: number;
          cover_url: string | null;
          logo_url: string | null;
          phone: string | null;
          instagram: string | null;
          established_year: number | null;
          verified: boolean;
          status: BoutiqueStatus;
          featured: boolean;
          rating: number;
          reviews_count: number;
          followers_count: number;
          positive_rating: number;
          created_at: string;
          // ── Seller setup wizard (migration 0021) ──────────────────────────
          owner_name: string;
          whatsapp: string | null;
          email: string | null;
          address_line: string;
          district: string;
          state: string;
          pincode: string;
          map_url: string | null;
          /** The shop's map pin (migration 0076). Null when the seller gave only
           *  a shortened Maps share link, which carries no coordinates. */
          latitude: number | null;
          longitude: number | null;
          category: string;
          years_in_business: number | null;
          open_time: string;
          close_time: string;
          working_days: string[];
          delivery_available: boolean;
          delivery_areas: string;
          /** What this shop charges the buyer to deliver, and the terms around
           *  it (migration 0076) — the platform charges nothing of its own.
           *  `free_delivery_over` 0 = never waived; `cod_max_order` 0 = no cap. */
          delivery_charge: number;
          /**
           * Delivery priced by distance (migration 0077). `delivery_charge` is
           * the shop's own town; these three are the rest of its district, the
           * rest of its state and the rest of India. NULL means the shop does
           * not deliver that far, which is not the same as delivering free —
           * see src/lib/deliveryZone.ts.
           */
          delivery_charge_district: number | null;
          delivery_charge_state: number | null;
          delivery_charge_national: number | null;
          /**
           * What this shop promises about fulfilment (migration 0078): working
           * days to dispatch, and its own goodwill return window (0 = none).
           * Both were platform constants printed as facts about the shop.
           */
          dispatch_days_min: number;
          dispatch_days_max: number;
          return_window_days: number;
          free_delivery_over: number;
          cod_enabled: boolean;
          cod_fee: number;
          cod_max_order: number;
          online_payment_enabled: boolean;
          onboarding_step: number;
          onboarding_complete: boolean;
          submitted_at: string | null;
          reviewed_at: string | null;
          notify_orders: boolean;
          notify_messages: boolean;
          notify_promotions: boolean;
          /** Parcel defaults (migration 0065) — the fallback weight for a
           *  product with none of its own, and the box this shop packs in.
           *  Granted in 0065; read via fetchParcelDefaults, NOT BOUTIQUE_COLUMNS. */
          default_weight_grams: number;
          package_length_cm: number;
          package_breadth_cm: number;
          package_height_cm: number;
          /** Shiprocket (migration 0067). The pickup-location nickname registered
           *  under the platform account; NULL means this shop cannot book. */
          shiprocket_pickup_location: string | null;
          shiprocket_enabled: boolean;
          /** Migration 0068. Set when the pickup address was created through
           *  the Shiprocket API; NULL with a location set means an admin pasted
           *  it in by hand. `_error` holds the last refusal, verbatim. */
          shiprocket_pickup_registered_at: string | null;
          shiprocket_pickup_error: string | null;
          /** Shadowfax (migration 0110). No pickup nickname to register — the
           *  booking sends this shop's own address and map pin every time. */
          shadowfax_enabled: boolean;
          /** DTDC (migration 0114). The contracted primary carrier; same
           *  inline-address model as Shadowfax, nothing to register. */
          dtdc_enabled: boolean;
          /**
           * Withheld from anon/authenticated by 0021's column-level SELECT
           * grants: writable by the owner, but only readable through the
           * `boutique_private` function. Never add these to BOUTIQUE_COLUMNS.
           */
          gst_number: string | null;
          business_reg_number: string | null;
          bank_account_name: string | null;
          bank_account_number: string | null;
          bank_ifsc: string | null;
          upi_id: string | null;
          review_note: string | null;
        };
        Insert: Partial<Database['public']['Tables']['boutiques']['Row']> & { owner_id: string; name: string };
        Update: Partial<Database['public']['Tables']['boutiques']['Row']>;
        Relationships: [];
      };
      products: {
        Row: {
          id: string;
          boutique_id: string;
          title: string;
          category: string;
          price: number;
          stock: number;
          fabric: string | null;
          color: string | null;
          /** Primary occasion — kept equal to occasions[0] by trigger (0131). */
          occasion: string | null;
          /** Every occasion this piece suits (migration 0131); source of truth
           *  for buyer discovery. The trigger keeps it and `occasion` in step. */
          occasions: string[];
          image_url: string | null;
          tone: number;
          featured: boolean;
          rating: number;
          reviews_count: number;
          status: ProductStatus;
          deleted_at: string | null;
          /** Hidden because its boutique was rejected, not by the seller
           *  (migration 0038) — re-approval clears it and the listing returns. */
          auto_hidden: boolean;
          /** Why moderation refused this listing (migration 0092). Shown to the
           *  seller and quoted in the seller_product_rejected WhatsApp message;
           *  cleared when the listing is approved. Mirrors boutiques.review_note. */
          review_note: string | null;
          /** SEO slug, `title-slug-idprefix` (migration 0057). */
          slug: string | null;
          description: string;
          mrp: number | null;
          /** Packed weight of one unit in grams (migration 0065). NULL falls
           *  back to boutiques.default_weight_grams when a parcel is booked. */
          weight_grams: number | null;
          sizes: string[];
          /** Pieces per size, e.g. `{ S: 3, M: 5 }` (migration 0103). NULL means
           *  the sizes share the pooled `stock` above, as they did before —
           *  nothing was backfilled. When set, the database derives `stock`
           *  from it by trigger, so the two can never disagree. */
          size_stock: Record<string, number> | null;
          /** Ties this piece to its other colours (migration 0103). Every row
           *  sharing the id is the same piece in a different colour, each with
           *  its own photos, price, stock and product page. */
          variant_group_id: string | null;
          wash_care: string;
          images: string[];
          /** Buyer-facing detail sections (migration 0054). */
          badges: string[];
          feeding_friendly: boolean;
          feeding_note: string;
          shipping_info: string;
          color_disclaimer: string;
          specs: { label: string; value: string }[];
          /** Public hearts on the Inspire feed card (migration 0020). */
          likes_count: number;
          /** Buyer-side engagement counters (migration 0031) — RPC/trigger
           *  maintained, never app-writable. */
          views_count: number;
          shares_count: number;
          wishlist_count: number;
          last_viewed_at: string | null;
          created_at: string;
        };
        Insert: Partial<Database['public']['Tables']['products']['Row']> & { boutique_id: string; title: string };
        Update: Partial<Database['public']['Tables']['products']['Row']>;
        Relationships: [];
      };
      wishlist: {
        Row: { buyer_id: string; product_id: string; created_at: string };
        Insert: { buyer_id: string; product_id: string };
        Update: Partial<{ buyer_id: string; product_id: string }>;
        Relationships: [];
      };
      cart_items: {
        Row: { buyer_id: string; product_id: string; qty: number; size: string; updated_at: string };
        Insert: { buyer_id: string; product_id: string; qty?: number; size?: string; updated_at?: string };
        Update: Partial<{ qty: number; size: string; updated_at: string }>;
        Relationships: [];
      };
      boutique_followers: {
        Row: { buyer_id: string; boutique_id: string; created_at: string };
        Insert: { buyer_id: string; boutique_id: string };
        Update: Partial<{ buyer_id: string; boutique_id: string }>;
        Relationships: [];
      };
      // ── Inspire feed (migration 0020) ──────────────────────────────────
      // The feed is the catalogue, so the only new table is the public like.
      // Saving a piece is the wishlist above.
      product_likes: {
        Row: { product_id: string; buyer_id: string; created_at: string };
        Insert: { product_id: string; buyer_id: string };
        Update: Partial<{ product_id: string; buyer_id: string }>;
        Relationships: [];
      };
      /**
       * The catalogue vocabulary (migration 0024) — the categories, occasions,
       * fabrics, colours and sizes sellers pick from and buyers browse by.
       * `name_key` is the case- and space-normalised identity, written by
       * trigger; supplying it on insert only satisfies NOT NULL.
       */
      taxonomy: {
        Row: {
          id: string;
          kind: 'category' | 'occasion' | 'fabric' | 'color' | 'size';
          name: string;
          name_key: string;
          status: 'pending' | 'approved' | 'rejected';
          hex: string | null;
          icon: string | null;
          image_url: string | null;
          sort_order: number;
          requested_by: string | null;
          boutique_id: string | null;
          note: string | null;
          review_note: string | null;
          reviewed_at: string | null;
          reviewed_by: string | null;
          created_at: string;
        };
        Insert: Partial<Database['public']['Tables']['taxonomy']['Row']> & {
          kind: 'category' | 'occasion' | 'fabric' | 'color' | 'size';
          name: string;
          name_key: string;
        };
        Update: Partial<Database['public']['Tables']['taxonomy']['Row']>;
        Relationships: [];
      };
      reviews: {
        Row: {
          id: string;
          product_id: string;
          boutique_id: string;
          buyer_id: string;
          rating: number;
          body: string;
          author_name: string | null;
          verified_purchase: boolean;
          created_at: string;
          updated_at: string;
          /** Buyer-uploaded photos of the piece as delivered (migration 0041). */
          images: string[];
          /** The boutique's public reply and when it was posted (migration 0045). */
          seller_reply: string | null;
          seller_reply_at: string | null;
          /** Admin moderation flag — buyer/seller reads skip it (migration 0048). */
          hidden: boolean;
        };
        Insert: Partial<Database['public']['Tables']['reviews']['Row']> & {
          product_id: string;
          boutique_id: string;
          buyer_id: string;
          rating: number;
        };
        Update: Partial<Database['public']['Tables']['reviews']['Row']>;
        Relationships: [];
      };
      orders: {
        Row: {
          id: string;
          order_number: string;
          buyer_id: string;
          boutique_id: string;
          status: OrderStatus;
          total: number;
          refunded: boolean;
          refunded_at: string | null;
          /** The gateway's side of the refund (migration 0097). `refunded` is
           *  the platform's position; these three are what Razorpay actually
           *  did. A refunded row with a null `refund_id` was flagged by hand
           *  before real refunds existed. */
          refund_id: string | null;
          refund_amount: number | null;
          refund_status: 'pending' | 'processed' | 'failed' | null;
          refund_reason: string | null;
          created_at: string;
          // ── Per-milestone timestamps (migration 0042) ────────────────────
          accepted_at: string | null;
          shipped_at: string | null;
          delivered_at: string | null;
          /** Discount code this order was placed with, if any (migration 0049). */
          coupon_code: string | null;
          // ── Cash on Delivery (migration 0022) ────────────────────────────
          payment_status: PaymentStatus;
          paid_at: string | null;
          /** Handling fee charged on this delivery; 0 on prepaid orders. */
          cod_fee: number;
          /**
           * Delivery fee on this order. A cart-level charge, so on a
           * multi-boutique checkout it sits on the first order only —
           * total + shipping_fee + cod_fee summed across the batch is what the
           * buyer was quoted.
           */
          shipping_fee: number;
          /** Seller-coupon discount netted off this boutique's order (migration
           *  0036); 0 unless a seller coupon applied. `total` is already net of
           *  it, so payouts settle unchanged. */
          discount: number;
          /** Platform-coupon discount carried by this order (migration 0053).
           *  The platform funds it, so it is NOT taken off `total` — but it IS
           *  off the buyer's bill: they pay
           *  total + shipping_fee + cod_fee − platform_discount. */
          platform_discount: number;
          cancelled_at: string | null;
          cancel_reason: string | null;
          payment_method: string | null;
          payment_id: string | null;
          channel: 'online' | 'offline';
          guest_name: string | null;
          guest_phone: string | null;
          guest_city: string | null;
          guest_address: string | null;
          guest_pincode: string | null;
          // ── Courier tracking (migration 0063) ────────────────────────────
          /** Filled by the seller's optional "Mark packed" step. */
          packed_at: string | null;
          /** Only a courier scan can honestly set this, and no webhook exists
           *  yet — so the buyer's "Out for delivery" stage stays blank rather
           *  than being invented from a timer. */
          out_for_delivery_at: string | null;
          /** The buyer reported the order never arrived. Excludes it from both
           *  the automatic and manual payout sweeps until an admin resolves it;
           *  a seller cannot clear it (0063's guard trigger reverts them). */
          delivery_disputed: boolean;
          delivery_disputed_at: string | null;
          delivery_dispute_note: string | null;
          delivery_resolved_at: string | null;
          /** "Don't ask me to review this one" (migration 0071). One flag, read
           *  by all four prompt surfaces so answering silences every one. */
          review_dismissed_at: string | null;
          /** Which payout settled this order (migration 0025). Null = still
           *  outstanding, which is what makes double-paying impossible: the
           *  balance is simply the settleable orders with no stamp. */
          payout_id: string | null;
        };
        Insert: Partial<Database['public']['Tables']['orders']['Row']> & { order_number: string; buyer_id: string; boutique_id: string };
        Update: Partial<Database['public']['Tables']['orders']['Row']>;
        Relationships: [];
      };
      order_items: {
        Row: { id: string; order_id: string; product_id: string | null; title: string; price: number; qty: number; size: string | null; color: string | null };
        Insert: Partial<Database['public']['Tables']['order_items']['Row']> & { order_id: string; title: string };
        Update: Partial<Database['public']['Tables']['order_items']['Row']>;
        Relationships: [];
      };
      // Buyer discount codes (migration 0036). boutique_id null = platform coupon
      // (admin, whole cart, platform-funded); set = seller coupon (that boutique's
      // items only, seller-funded).
      coupons: {
        Row: {
          id: string;
          code: string;
          boutique_id: string | null;
          type: 'pct' | 'flat' | 'ship';
          off: number;
          min_subtotal: number;
          max_discount: number | null;
          /** Total redemptions allowed; null = unlimited (migration 0049). */
          usage_limit: number | null;
          /** Redemptions taken, maintained by redeem_coupon() (migration 0049). */
          used_count: number;
          description: string;
          expires_at: string;
          active: boolean;
          /** Secret coupon — kept off the public list, redeemable only by exact
           *  code via resolve_coupon_code() (migration 0130). */
          hidden: boolean;
          created_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: Partial<Database['public']['Tables']['coupons']['Row']> & { code: string; type: 'pct' | 'flat' | 'ship'; expires_at: string };
        Update: Partial<Database['public']['Tables']['coupons']['Row']>;
        Relationships: [];
      };
      conversations: {
        Row: {
          id: string;
          buyer_id: string;
          boutique_id: string;
          created_at: string;
          /** Read-receipt timestamps, one per side (migration 0043). */
          buyer_last_read_at: string | null;
          boutique_last_read_at: string | null;
        };
        Insert: { buyer_id: string; boutique_id: string };
        Update: Partial<{ buyer_id: string; boutique_id: string; buyer_last_read_at: string; boutique_last_read_at: string }>;
        Relationships: [];
      };
      messages: {
        Row: { id: string; conversation_id: string; sender_id: string; body: string; created_at: string; hidden_at: string | null; hidden_by: string | null };
        Insert: { conversation_id: string; sender_id: string; body: string };
        Update: Partial<{ body: string; hidden_at: string | null; hidden_by: string | null }>;
        Relationships: [];
      };
      notifications: {
        Row: {
          id: string;
          profile_id: string;
          type: string;
          title: string;
          body: string;
          read: boolean;
          /** In-app path this row opens, when it is not about an order
           *  (migration 0077). Preferred over `order_id` by the inbox. */
          link: string | null;
          created_at: string;
        };
        Insert: Partial<Database['public']['Tables']['notifications']['Row']> & { profile_id: string; title: string };
        Update: Partial<Database['public']['Tables']['notifications']['Row']>;
        Relationships: [];
      };
      /**
       * One row per admin email blast (migration 0089) — the inbox counterpart
       * of a `notifications` fan-out.
       *
       * Read-only from the app: every write comes from the `broadcast-email`
       * Edge Function under the service role, so Insert/Update are `never`. An
       * email cannot be recalled, which is exactly why the record of it must not
       * be editable by the console that sent it.
       */
      email_broadcasts: {
        Row: {
          id: string;
          created_at: string;
          actor_id: string | null;
          actor_name: string | null;
          audience: 'all' | 'buyer' | 'seller' | 'selected';
          template: 'announcement' | 'arrivals' | 'festival' | 'feature' | 'service';
          subject: string;
          preheader: string | null;
          heading: string | null;
          body: string;
          cta_label: string | null;
          cta_url: string | null;
          product_ids: string[];
          recipient_ids: string[];
          recipients: number;
          sent: number;
          failed: number;
          skipped_opt_out: number;
          also_notified: boolean;
          status: 'sending' | 'sent' | 'partial' | 'failed';
          error: string | null;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      subscriptions: {
        Row: { id: string; boutique_id: string; plan: SubPlan; status: SubStatus; price: number; renewal_date: string | null; created_at: string };
        Insert: Partial<Database['public']['Tables']['subscriptions']['Row']> & { boutique_id: string };
        Update: Partial<Database['public']['Tables']['subscriptions']['Row']>;
        Relationships: [];
      };
      admin_activity_log: {
        Row: {
          id: string;
          actor_id: string | null;
          actor_name: string;
          action: string;
          entity_type: string;
          entity_id: string | null;
          meta: Record<string, unknown>;
          created_at: string;
        };
        Insert: Partial<Database['public']['Tables']['admin_activity_log']['Row']>;
        Update: never;
        Relationships: [];
      };
      ad_placements: {
        Row: {
          code: AdPlacementCode;
          name: string;
          description: string;
          daily_rate: number;
          max_active: number;
          active: boolean;
          sort: number;
          updated_at: string;
        };
        Insert: Partial<Database['public']['Tables']['ad_placements']['Row']> & { code: AdPlacementCode; name: string };
        Update: Partial<Database['public']['Tables']['ad_placements']['Row']>;
        Relationships: [];
      };
      ad_campaigns: {
        Row: {
          id: string;
          boutique_id: string;
          placement_code: AdPlacementCode;
          subject_type: AdSubjectType;
          product_id: string | null;
          headline: string;
          subtext: string;
          image_url: string;
          cta_label: string;
          tag: string;
          status: AdStatus;
          start_date: string | null;
          end_date: string | null;
          /** The real serving window (migration 0037): N days = N × 24h from go-live. */
          start_at: string | null;
          end_at: string | null;
          days: number;
          daily_rate_snapshot: number;
          amount: number;
          payment_order_id: string | null;
          payment_id: string | null;
          paid_at: string | null;
          reviewed_by: string | null;
          reviewed_at: string | null;
          reject_reason: string | null;
          /** Published by an admin with no payment (migration 0070). `amount`
           *  stays 0 and it is left out of ad revenue. */
          house_ad: boolean;
          impressions: number;
          clicks: number;
          created_at: string;
          updated_at: string;
        };
        Insert: Partial<Database['public']['Tables']['ad_campaigns']['Row']> & {
          boutique_id: string;
          placement_code: AdPlacementCode;
        };
        Update: Partial<Database['public']['Tables']['ad_campaigns']['Row']>;
        Relationships: [];
      };
      /** Singleton (id is forced to 1) store of admin-editable commercial knobs
       *  — commission, fees, hold window, maintenance mode (migration 0048). */
      platform_settings: {
        Row: {
          id: number;
          commission_pct: number;
          /**
           * DEAD since migration 0076 — nothing reads these four. Delivery and
           * cash-on-delivery are each boutique's own now (`boutiques`
           * .delivery_charge / free_delivery_over / cod_fee / cod_max_order),
           * priced per boutique by src/lib/pricing.ts and api/_pricing.js. The
           * columns are left in place rather than dropped; editing them changes
           * nothing. Do not wire them back up.
           */
          cod_fee: number;
          cod_max_order: number;
          free_delivery_over: number;
          standard_shipping: number;
          return_window_days: number;
          payout_hold_days: number;
          /** Hours after delivery within which a payout is promised
           *  (migration 0078). A published commitment and an overdue clock, not
           *  a settlement lock. */
          payout_sla_hours: number;
          maintenance_mode: boolean;
          /** Coming-soon mode (migration 0096). True makes middleware.js serve
           *  the launching-soon page with HTTP 503 for every public path; the
           *  admin console is exempt so the switch stays reachable. Stronger
           *  than `maintenance_mode`, which only adds a banner. */
          coming_soon: boolean;
          /** How many reviews a product or boutique needs before the storefront
           *  prints its star rating (migration 0111). Below it the badge is
           *  omitted entirely, so a brand-new shop is never shown as "★ 0".
           *  Mirrored by src/lib/ratingDisplay.ts, src/lib/schema.ts and
           *  middleware.js, which must agree or Google sees a rating the page
           *  does not show. CHECK-constrained to 1…9999. */
          min_reviews_to_show: number;
          support_email: string;
          /** Which Razorpay merchant account collects money (migration 0064).
           *  Names an env-var slot, never a key. */
          razorpay_account: 'primary' | 'backup';
          /** Master COD switch (migration 0066). False makes api/place-order.js
           *  refuse every cash order regardless of the per-boutique flag. */
          cod_enabled: boolean;
          /** Master Shiprocket switch (migration 0067). Off by default — an
           *  admin turns it on once credentials are set. */
          shiprocket_enabled: boolean;
          /** Master Shadowfax switch (migration 0110). Off by default. Booking
           *  needs this AND the shop's own flag. */
          shadowfax_enabled: boolean;
          /** Master DTDC switch (migration 0114). Off by default. The first
           *  rung of the booking chain when on. */
          dtdc_enabled: boolean;
          /** Master WhatsApp switch (migration 0090). Off by default. False
           *  makes wa_claim_batch return nothing, so the triggers keep queueing
           *  and the wa-drain Edge Function sends none of it. */
          whatsapp_enabled: boolean;
          /** Platform buffer on the live courier rate charged to the buyer
           *  (migration 0120): rate*(1 + delivery_markup_pct/100) +
           *  delivery_markup_flat. Read only by the delivery-quote Edge Function;
           *  the per-seller delivery charge on the boutique row is separate. */
          delivery_markup_flat: number;
          delivery_markup_pct: number;
          /** Platform markup baked into each unit's buyer-facing price
           *  (migration 0127): round(base*(1 + product_markup_pct/100) +
           *  product_markup_flat). Pure platform margin; seller unaffected. */
          product_markup_flat: number;
          product_markup_pct: number;
          updated_at: string;
          updated_by: string | null;
        };
        Insert: Partial<Database['public']['Tables']['platform_settings']['Row']>;
        Update: Partial<Database['public']['Tables']['platform_settings']['Row']>;
        Relationships: [];
      };
      /** Platform spend, admin-only, with receipts in the private
       *  `expense-proofs` bucket (migration 0056). */
      // Private post-delivery feedback about the platform itself (0071).
      // Deliberately separate from `reviews`: those are public and feed
      // `boutiques.rating`; this is confidential and affects no boutique.
      platform_feedback: {
        Row: {
          id: string;
          buyer_id: string;
          /** Which order prompted it. Null once an order is deleted, or if
           *  feedback is ever collected outside an order. */
          order_id: string | null;
          rating: number;
          body: string;
          created_at: string;
          /** The buyer ticked "you may quote this publicly" (0084). Theirs to
           *  set; withdrawing it unpublishes via trigger. */
          publish_consent: boolean;
          /** An admin approved it for the Home page (0084). Admin-only — a
           *  trigger silently reverts this column for anyone else. */
          published: boolean;
          published_at: string | null;
          /** Display name snapshotted at consent time, so renaming an account
           *  later cannot re-attribute a published quote (0084). */
          author_name: string | null;
        };
        Insert: Partial<Database['public']['Tables']['platform_feedback']['Row']> & { buyer_id: string; rating: number };
        Update: Partial<Database['public']['Tables']['platform_feedback']['Row']>;
        Relationships: [];
      };
      // What a seller says about the platform (0128). The seller-side mirror of
      // platform_feedback — private, admin-only, never published, keyed to a
      // boutique rather than a buyer/order.
      seller_feedback: {
        Row: {
          id: string;
          boutique_id: string;
          /** The submitting owner, snapshotted. Null once a profile is deleted. */
          seller_id: string | null;
          rating: number;
          /** Triage bucket — see SELLER_FEEDBACK_CATEGORIES in src/data/sellerFeedback.ts. */
          category: string;
          body: string;
          created_at: string;
        };
        Insert: Partial<Database['public']['Tables']['seller_feedback']['Row']> & { boutique_id: string; seller_id: string; rating: number };
        Update: Partial<Database['public']['Tables']['seller_feedback']['Row']>;
        Relationships: [];
      };
      // buyer_addresses — a buyer's saved delivery address book (migration 0134).
      // Owner-only via RLS; mirrored to localStorage for guests.
      buyer_addresses: {
        Row: {
          id: string;
          user_id: string;
          /** 'Home' | 'Work' | 'Other'. */
          label: string;
          recipient_name: string;
          phone: string;
          /** The one joined address line (door, street, landmark). */
          address: string;
          city: string;
          pincode: string;
          is_default: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: Partial<Database['public']['Tables']['buyer_addresses']['Row']> & {
          id: string;
          user_id: string;
          recipient_name: string;
          phone: string;
          address: string;
          city: string;
          pincode: string;
        };
        Update: Partial<Database['public']['Tables']['buyer_addresses']['Row']>;
        Relationships: [];
      };
      expenses: {
        Row: {
          id: string;
          spent_on: string;
          category: string;
          title: string;
          vendor: string;
          amount: number;
          payment_method: string;
          reference: string;
          notes: string;
          /** Storage paths inside `expense-proofs`, never public URLs. */
          proofs: string[];
          created_by: string | null;
          created_by_name: string;
          created_at: string;
          updated_at: string;
        };
        Insert: Partial<Database['public']['Tables']['expenses']['Row']>;
        Update: Partial<Database['public']['Tables']['expenses']['Row']>;
        Relationships: [];
      };
      // ── Offline-bill short links (migration 0118) ────────────────────────
      // Maps a short code to a bill PDF's signed URL; middleware resolves
      // /r/<code> and 302s to `signed_url`.
      bill_links: {
        Row: {
          code: string;
          bucket: string;
          path: string;
          signed_url: string;
          order_id: string | null;
          boutique_id: string | null;
          created_by: string | null;
          expires_at: string;
          created_at: string;
        };
        Insert: Partial<Database['public']['Tables']['bill_links']['Row']> & {
          code: string;
          bucket: string;
          path: string;
          signed_url: string;
          expires_at: string;
        };
        Update: Partial<Database['public']['Tables']['bill_links']['Row']>;
        Relationships: [];
      };
      // ── Courier tracking (migration 0063) ────────────────────────────────
      // The list sellers pick from when shipping. Admin-managed, same pattern
      // as the catalogue vocabulary.
      couriers: {
        Row: {
          id: string;
          name: string;
          /** '{awb}' is substituted at render time. Null is normal: most Indian
           *  courier tracking pages are form-POST and take no AWB in the URL. */
          tracking_url_template: string | null;
          active: boolean;
          sort_order: number;
          created_at: string;
          updated_at: string;
        };
        Insert: Partial<Database['public']['Tables']['couriers']['Row']> & { name: string };
        Update: Partial<Database['public']['Tables']['couriers']['Row']>;
        Relationships: [];
      };
      // One parcel per order. Its existence is what gates the seller's payout —
      // an AWB does not prove delivery, but it proves a parcel left the shop.
      shipments: {
        Row: {
          id: string;
          order_id: string;
          boutique_id: string;
          courier_id: string | null;
          /** Denormalised so renaming or hiding a courier never rewrites the
           *  history of parcels already sent; also holds the free-text name
           *  when the seller picked "Other". */
          courier_name: string;
          awb: string;
          tracking_url: string | null;
          shipped_at: string;
          created_by: string | null;
          created_at: string;
          updated_at: string;
          // ── Aggregator booking (migration 0067) ───────────────────────────
          /** 'manual' = the seller typed the docket. Anything else = we booked
           *  it, so a courier scan drives the timeline instead of the seller. */
          provider: 'manual' | 'shiprocket' | 'shadowfax' | 'dtdc';
          // ── DTDC (migration 0114) ─────────────────────────────────────────
          /** The carrier Shipsy allocated — "DTDC" normally, a partner on
           *  some lanes. */
          dtdc_courier_partner: string | null;
          /** Path in the private shipping-labels bucket, <boutique>/<awb>.pdf.
           *  Signed on demand by the seller console. */
          label_path: string | null;
          sr_order_id: string | null;
          sr_shipment_id: string | null;
          sr_courier_name: string | null;
          label_url: string | null;
          manifest_url: string | null;
          /** What the aggregator charged US for this parcel. */
          freight_charge: number | null;
          declared_weight_kg: number | null;
          /** Latest normalised scan, denormalised off shipment_events so an
           *  order list needs no join per row. */
          last_status: string | null;
          last_status_at: string | null;
          /** Shadowfax (migration 0110). 'hyperlocal' is an intracity run
           *  measured in hours, 'surface' the multi-day parcel. NULL on manual
           *  and Shiprocket parcels, which have no such split. */
          service_level: 'hyperlocal' | 'surface' | null;
          sfx_order_id: string | null;
          sfx_shipment_id: string | null;
          /** Assigned after booking on a hyperlocal run, so it arrives by
           *  webhook rather than in the booking response. */
          sfx_rider_name: string | null;
          sfx_rider_phone: string | null;
          /** What a return-to-origin cost us, and who an admin decided bears
           *  it. NULL bearer = undecided, where every RTO starts. */
          rto_freight_charge: number | null;
          rto_bearer: 'seller' | 'platform' | null;
          rto_decided_at: string | null;
          rto_decided_by: string | null;
        };
        Insert: Partial<Database['public']['Tables']['shipments']['Row']> & {
          order_id: string; boutique_id: string; courier_name: string; awb: string;
        };
        Update: Partial<Database['public']['Tables']['shipments']['Row']>;
        Relationships: [];
      };
      /** Courier scans, append-only (migration 0067). Written only by the
       *  webhook Edge Function through the service role; readable by the buyer,
       *  the seller and an admin. */
      shipment_events: {
        Row: {
          id: string;
          shipment_id: string;
          order_id: string;
          awb: string | null;
          /** The courier's own wording, kept verbatim for support. */
          raw_status: string;
          stage: 'picked_up' | 'in_transit' | 'out_for_delivery' | 'delivered' | 'rto' | 'failed';
          location: string | null;
          occurred_at: string | null;
          payload: unknown;
          created_at: string;
        };
        Insert: Partial<Database['public']['Tables']['shipment_events']['Row']>;
        Update: Partial<Database['public']['Tables']['shipment_events']['Row']>;
        Relationships: [];
      };

      // ── "Ask my people" shortlist boards (migration 0077) ───────────────
      // Only SELECT is ever reachable from the browser: 0077 gives these tables
      // no insert or update policy at all, and every write goes through one of
      // the SECURITY DEFINER functions below. `Insert`/`Update` are typed as
      // `never` to say so at compile time rather than at the 403.
      shortlist_boards: {
        Row: {
          id: string;
          buyer_id: string;
          title: string;
          note: string;
          /** The share credential. Never leaves the owner's own read. */
          token: string;
          status: 'open' | 'closed';
          decided_product_id: string | null;
          created_at: string;
          expires_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      shortlist_items: {
        Row: {
          id: string;
          board_id: string;
          product_id: string;
          position: number;
          created_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      shortlist_votes: {
        Row: {
          id: string;
          board_id: string;
          item_id: string;
          /** A uuid from the voter's localStorage. Not authentication. */
          voter_key: string;
          voter_name: string;
          verdict: 'love' | 'no';
          note: string;
          created_at: string;
          updated_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      shortlist_comments: {
        Row: {
          id: string;
          board_id: string;
          voter_key: string;
          voter_name: string;
          /** Set only when the signed-in owner posts — earns the "you" badge. */
          profile_id: string | null;
          body: string;
          created_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: {
      toggle_boutique_follow: {
        Args: { bid: string; do_follow: boolean };
        Returns: number;
      };
      /**
       * Record what India Post said about a pincode (migration 0077). The
       * `pincodes` table takes no direct writes, so the browser fills the shared
       * directory through here — and cannot rewrite an existing entry to move
       * its own address into a cheaper delivery zone.
       */
      upsert_pincode: {
        Args: { p_pincode: string; p_district: string; p_state: string; p_places: string[] };
        Returns: void;
      };
      /** Admin fans a single notification out to a whole audience (migration 0048). */
      broadcast_notification: {
        Args: { p_audience: string; p_title: string; p_body: string; p_link?: string | null };
        Returns: number;
      };
      /**
       * The notification bell for a hand-picked list (migration 0109).
       *
       * The sibling of `broadcast_notification`, which fans out by role and
       * raises on any audience it does not recognise. This one names people, and
       * is the only one of the two that may reach an admin or staff account —
       * 0050 restricts blasts, not named recipients. Capped at 50 to match the
       * hand-picked email path.
       */
      notify_users: {
        Args: { p_user_ids: string[]; p_title: string; p_body: string; p_link?: string | null };
        Returns: number;
      };
      /**
       * One-click unsubscribe from marketing email (migration 0089).
       *
       * Callable by `anon` on purpose — the reader is in a mail client with no
       * session. The token IS the credential, so it returns only a masked address
       * rather than confirming which real one it matched.
       */
      unsubscribe_by_token: {
        Args: { p_token: string };
        Returns: { ok: boolean; masked_email: string | null }[];
      };
      /** The undo, for "unsubscribed by mistake" (migration 0089). */
      resubscribe_by_token: {
        Args: { p_token: string };
        Returns: { ok: boolean; masked_email: string | null }[];
      };
      /**
       * WhatsApp outbox read-out for the admin console (migration 0090).
       *
       * `whatsapp_outbox` has RLS on with no policies, so it is unreadable by
       * anything but the service role — these two SECURITY DEFINER functions are
       * the console's only window onto it, both gated on `is_admin()` inside.
       * Granted `to authenticated`, never PUBLIC.
       */
      wa_outbox_stats: {
        Args: Record<string, never>;
        Returns: { bucket: string; total: number; newest: string | null }[];
      };
      /** Recent give-ups, with the recipient masked — enough to recognise a
       *  number you know, not enough to harvest one you do not. */
      wa_outbox_failures: {
        Args: { p_limit?: number };
        Returns: {
          id: string; template: string; audience: string; recipient_masked: string;
          attempts: number; last_error: string | null; created_at: string;
        }[];
      };
      /**
       * Threaded WhatsApp message log for the admin console (migration 0091).
       *
       * `wa_threads` returns numbers ALREADY masked plus a hash key; the real
       * number is never in that payload. `wa_reveal_msisdn` is the only path by
       * which a full customer number reaches the browser — one at a time, and
       * the console writes an audit entry each time. Returning full numbers and
       * hiding them in CSS would be the appearance of masking, not masking.
       * All three are admin-gated internally and granted `to authenticated`.
       */
      wa_threads: {
        Args: { p_limit?: number };
        Returns: {
          thread_key: string; masked: string; profile_name: string | null;
          last_at: string; last_body: string; last_dir: string;
          in_count: number; out_count: number; opted_out: boolean;
        }[];
      };
      wa_thread_messages: {
        Args: { p_key: string; p_limit?: number };
        Returns: {
          at: string; dir: string; body: string | null; msg_type: string | null;
          status: string | null; delivery: string | null; err: string | null;
        }[];
      };
      wa_reveal_msisdn: {
        Args: { p_key: string };
        Returns: string | null;
      };
      /**
       * Queue one WhatsApp template message (migration 0090). Normalises the
       * phone, drops opted-out recipients, sanitises every parameter and
       * de-duplicates on the key — so a caller cannot get any of that wrong.
       * Called by the DB triggers and by api/place-order.js; never from the
       * browser, which has no business sending on our number.
       */
      wa_enqueue: {
        Args: {
          p_recipient: string; p_template: string; p_params: string[];
          p_dedupe_key: string; p_audience?: string;
          p_order_id?: string | null; p_boutique_id?: string | null; p_profile_id?: string | null;
        };
        Returns: string | null;
      };
      toggle_product_like: {
        Args: { pid: string; do_like: boolean };
        Returns: number;
      };
      /**
       * The coupon columns migration 0058 withheld from `authenticated`, for
       * every coupon the caller may manage (migration 0059). An admin gets all
       * of them, a seller their own boutiques', a buyer none.
       */
      coupon_private_all: {
        Args: Record<string, never>;
        Returns: { id: string; created_by: string | null; usage_limit: number | null; used_count: number }[];
      };
      /** Resolve one secret (hidden) coupon by its exact code (migration 0130). */
      resolve_coupon_code: {
        Args: { p_code: string };
        Returns: unknown;
      };
      /** Post/edit/clear the boutique's public reply to a review (migration 0045). */
      reply_to_review: {
        Args: { p_review_id: string; p_reply: string };
        Returns: Database['public']['Tables']['reviews']['Row'];
      };
      /** Stamp a participant's read-receipt on a conversation (migration 0043). */
      mark_conversation_read: {
        Args: { p_conversation_id: string; p_role: string };
        Returns: undefined;
      };
      /** Record a buyer view / share of a product (migration 0031). */
      record_product_view: {
        Args: { pid: string };
        Returns: undefined;
      };
      record_product_share: {
        Args: { pid: string };
        Returns: undefined;
      };
      /** Record a buyer impression / click of a live ad campaign (migration 0032). */
      record_ad_impression: {
        Args: { p_id: string };
        Returns: undefined;
      };
      record_ad_click: {
        Args: { p_id: string };
        Returns: undefined;
      };
      /** Admin approve / pause an ad campaign (migration 0032). */
      admin_approve_ad: {
        Args: { p_id: string };
        Returns: Database['public']['Tables']['ad_campaigns']['Row'];
      };
      admin_pause_ad: {
        Args: { p_id: string };
        Returns: Database['public']['Tables']['ad_campaigns']['Row'];
      };
      /** Admin sends a paid ad back for rework with a note (migration 0033). */
      admin_request_ad_changes: {
        Args: { p_id: string; p_reason?: string | null };
        Returns: Database['public']['Tables']['ad_campaigns']['Row'];
      };
      /** Admin edits an ad's creative in place, status unchanged (migration 0046). */
      admin_edit_ad_creative: {
        Args: {
          p_id: string;
          p_subject_type: string;
          p_product_id: string | null;
          p_headline: string;
          p_subtext: string;
          p_image_url: string;
          p_tag: string;
          p_cta_label: string;
        };
        Returns: Database['public']['Tables']['ad_campaigns']['Row'];
      };
      /** Admin publishes an ad itself — no payment, no review (migration 0070). */
      admin_create_ad_campaign: {
        Args: {
          p_boutique_id: string;
          p_placement_code: AdPlacementCode;
          p_subject_type: AdSubjectType;
          p_product_id: string | null;
          p_headline: string;
          p_subtext: string;
          p_image_url: string;
          p_tag: string;
          p_cta_label: string;
          p_days: number;
          /** ISO yyyy-mm-dd; null means today. */
          p_start: string | null;
          p_go_live: boolean;
        };
        Returns: Database['public']['Tables']['ad_campaigns']['Row'];
      };
      /** Seller edits a paid ad's creative → back to review (migration 0033). */
      seller_edit_ad_creative: {
        Args: {
          p_id: string;
          p_subject_type: string;
          p_product_id: string | null;
          p_headline: string;
          p_subtext: string;
          p_image_url: string;
          p_tag: string;
          p_cta_label: string;
        };
        Returns: Database['public']['Tables']['ad_campaigns']['Row'];
      };
      create_offline_sale: {
        Args: {
          p_boutique_id: string;
          p_buyer_name: string;
          p_buyer_phone: string;
          p_items: { product_id: string | null; title: string; price: number; qty: number }[];
          p_discount?: number;
          p_payment_method?: string;
        };
        Returns: { id: string; order_number: string; total: number; created_at: string }[];
      };
      /**
       * Buyer-initiated cancellation of an un-dispatched, uncollected COD
       * order (migration 0022). Authorises on order number + the phone captured
       * at checkout, so a guest with no account can still cancel; releases the
       * reserved stock in the same transaction.
       */
      cancel_cod_order: {
        Args: { p_order_number: string; p_phone: string; p_reason?: string | null };
        Returns: { id: string; status: string }[];
      };
      /**
       * The boutique columns 0021 withholds from the public API. SECURITY
       * DEFINER, and answers only for the boutique's owner or an admin — so it
       * returns an empty set rather than erroring for anyone else.
       */
      boutique_private: {
        Args: { bid: string };
        Returns: {
          gst_number: string | null;
          business_reg_number: string | null;
          bank_account_name: string | null;
          bank_account_number: string | null;
          bank_ifsc: string | null;
          upi_id: string | null;
          review_note: string | null;
        }[];
      };
      /**
       * Other boutiques sharing this one's phone, email, bank account or UPI
       * (migration 0106). Those columns are off the public grant precisely so
       * they cannot be compared client-side, so the comparison happens in the
       * database and only the verdict is returned — never the colliding value.
       * Admin-only: anyone else gets an empty set.
       */
      boutique_duplicate_signals: {
        Args: { bid: string };
        Returns: {
          other_id: string;
          other_name: string;
          other_status: string;
          other_city: string | null;
          other_submitted_at: string | null;
          matched_fields: string[];
        }[];
      };
      /**
       * Settle a boutique's outstanding balance (migration 0025). SECURITY
       * DEFINER; recomputes the amount from the boutique's unsettled orders,
       * stamps them, and returns the inserted `payouts` row.
       */
      /**
       * The buyer's "it never arrived" report (migration 0063).
       *
       * An RPC rather than an UPDATE because `orders` has no buyer update
       * policy and must not get one — a broad grant would let a buyer edit
       * status or total. This verifies ownership and writes only the dispute
       * columns.
       */
      report_delivery_issue: {
        Args: { p_order_id: string; p_note?: string | null };
        Returns: void;
      };
      /**
       * "Stop asking me to review this order" (migration 0071). An RPC for the
       * same reason as above — `orders` has no buyer update policy, and giving
       * it one to set a single flag would also expose status and total.
       */
      dismiss_order_review: {
        Args: { p_order_id: string };
        Returns: void;
      };
      /**
       * The Home page's "what shoppers say about MangaiMart" quotes (migration
       * 0084). SECURITY DEFINER rather than a public select policy on
       * `platform_feedback`: a policy grants the whole row, which would hand an
       * anonymous visitor `buyer_id` and `order_id`. Returns only consented,
       * admin-approved rows that actually have words in them.
       */
      public_platform_reviews: {
        Args: { p_limit?: number };
        Returns: {
          id: string;
          rating: number;
          body: string;
          author_name: string;
          city: string | null;
          /** Derived: the feedback is tied to a real delivered order. */
          verified: boolean;
          created_at: string;
        }[];
      };
      /**
       * Raise a return on a delivered order (migration 0074). SECURITY DEFINER:
       * it re-derives the boutique from the order, checks the caller owns it,
       * and applies the return window server-side — a fault reason bypasses the
       * window, a goodwill reason does not. Returns the new request's id, or
       * raises with a message written to be shown to the buyer verbatim.
       */
      request_return: {
        Args: { p_order_id: string; p_reason: string; p_note?: string; p_photos?: string[] };
        Returns: string;
      };
      /** Seller/admin answer to a return request (migration 0074). */
      resolve_return_request: {
        Args: { p_request_id: string; p_status: string; p_note?: string | null };
        Returns: void;
      };
      /**
       * Cancel an order (migration 0119). SECURITY DEFINER: buyer or seller may
       * cancel a pending/accepted order, seller/admin a shipped one; it restocks
       * and leaves the order a refund candidate. Raises with a buyer-facing
       * message on a stage or ownership it refuses.
       */
      cancel_order: {
        Args: { p_order_id: string; p_reason?: string | null };
        Returns: void;
      };
      /** A buyer asks to cancel a SHIPPED order; the boutique then answers it
       *  (migration 0119). */
      request_cancellation: {
        Args: { p_order_id: string; p_note?: string | null };
        Returns: void;
      };
      /** Seller/admin approve or decline a shipped-order cancellation request
       *  (migration 0119). Approve cancels and restocks. */
      resolve_cancellation: {
        Args: { p_order_id: string; p_approve: boolean; p_note?: string | null };
        Returns: void;
      };
      settle_boutique_payout: {
        Args: { p_boutique_id: string; p_note?: string | null };
        Returns: {
          id: string;
          boutique_id: string;
          amount: number;
          orders_count: number;
          gross: number;
          commission: number;
          fees: number;
          cod_adjustment: number;
          note: string | null;
          created_by: string | null;
          created_by_name: string;
          created_at: string;
          status: string;
          provider: string;
          method: string | null;
          utr: string | null;
          failure_reason: string | null;
        };
      };

      // ── "Ask my people" (migration 0077) ────────────────────────────────
      // The first three are the ONLY things an anonymous visitor can call, and
      // each takes the board's token as its first argument: RLS cannot see a
      // URL, so the token is what stands in for a credential. The rest are
      // owner-only and re-check `auth.uid()` inside the function.

      /** Create a board and return `{ id, token }` so the share sheet can open
       *  on the same tap. */
      create_shortlist_board: {
        Args: { p_title: string; p_note?: string; p_product_ids?: string[] };
        Returns: { id: string; token: string };
      };
      update_shortlist_board: {
        Args: {
          p_board_id: string;
          p_title?: string | null;
          p_note?: string | null;
          p_status?: 'open' | 'closed' | null;
        };
        Returns: void;
      };
      /** Returns how many were actually added — hidden or duplicate pieces are
       *  skipped rather than raising. */
      add_shortlist_items: {
        Args: { p_board_id: string; p_product_ids: string[] };
        Returns: number;
      };
      remove_shortlist_item: {
        Args: { p_item_id: string };
        Returns: void;
      };
      /** Record the winner and close voting, so everyone who helped sees it. */
      decide_shortlist: {
        Args: { p_board_id: string; p_product_id: string };
        Returns: void;
      };
      /** The anonymous read. Returns the board, its pieces, the votes and the
       *  comment thread in one round trip — and never the owner's id, email or
       *  phone, only a first name. */
      get_shared_board: {
        Args: { p_token: string };
        Returns: unknown;
      };
      cast_board_vote: {
        Args: {
          p_token: string;
          p_item_id: string;
          p_voter_key: string;
          p_voter_name: string;
          p_verdict: 'love' | 'no';
          p_note?: string;
        };
        Returns: void;
      };
      post_board_comment: {
        Args: { p_token: string; p_voter_key: string; p_voter_name: string; p_body: string };
        Returns: string;
      };
      /*
       * Staff console (migration 0086). Staff hold no RLS policy on `orders` or
       * `profiles` — a policy cannot withhold one column, and `guest_phone` is
       * the buyer's mobile number — so these are their only way in. Each is
       * SECURITY DEFINER with `is_staff()` as the access check, and each masks
       * contact details on the way out.
       */
      staff_orders_feed: {
        Args: Record<string, never>;
        /** The `SELECT` shape from `src/data/orders.ts`, phone masked. */
        Returns: unknown;
      };
      staff_customer_rows: {
        Args: Record<string, never>;
        /** `CUSTOMER_SELECT`, with `guest_phone` hashed to keep it a grouping key. */
        Returns: unknown;
      };
      staff_customer_orders: {
        /** One registered buyer's order history; `is_staff()`-guarded (0124). */
        Args: { p_buyer: string };
        Returns: unknown;
      };
      admin_set_message_hidden: {
        /** Hide/restore a chat message; `is_admin()`-guarded (0125). */
        Args: { p_message: string; p_hidden: boolean };
        Returns: unknown;
      };
      staff_set_order_status: {
        Args: { p_id: string; p_status: string };
        Returns: unknown;
      };
      /**
       * Issue ten single-use 2FA backup codes, replacing any earlier set
       * (migration 0099). Requires an aal2 session — you can only mint bypass
       * codes for a factor you have just proved you hold.
       *
       * The clear-text codes are returned exactly once and stored only as
       * sha256 hashes, so there is nowhere to read them back from.
       */
      mfa_backup_codes_generate: {
        Args: Record<string, never>;
        Returns: string[];
      };
      /** How many unused backup codes the caller has left (migration 0099). */
      mfa_backup_codes_remaining: {
        Args: Record<string, never>;
        Returns: number;
      };
      /**
       * Which accounts have a verified second factor (migration 0099,
       * widened by 0102).
       *
       * `auth.mfa_factors` is not readable from the browser; this is the narrow
       * view of it the admin Users page needs to show who is enrolled. Since
       * 0102 it unions in the email method, so an email-only admin is not
       * reported as unprotected.
       */
      mfa_enrollment_status: {
        Args: Record<string, never>;
        Returns: { user_id: string; verified_at: string }[];
      };
      /**
       * The caller's own email second factor (migration 0102).
       *
       * At most one row. `session_verified` is the one the screens actually
       * turn on: an email-verified session stays `aal1` in the JWT forever, so
       * this RPC is the only way the client can tell a verified session from an
       * unverified one. The tables behind it are revoked from `authenticated`
       * outright — see 0102 for why a readable challenge table would be an
       * oracle for other people's codes.
       */
      mfa_email_status: {
        Args: Record<string, never>;
        Returns: { email: string; verified: boolean; session_verified: boolean }[];
      };
      /**
       * The only way anything is written to `site_visits` (migration 0107).
       * Called by every tab on navigation and on a heartbeat; the server works
       * out whether that means a new visit, a new page, or more seconds on the
       * current one. `user_id` is stamped from the JWT, never passed in.
       */
      track_visit: {
        Args: {
          p_visit_id: string;
          p_visitor_id: string;
          p_role: string;
          p_name: string;
          p_location: string;
          p_path: string;
          p_label: string;
          p_section: string;
          p_device?: string;
          p_referrer?: string;
        };
        Returns: void;
      };
      /** Visit totals over a window, counted in Postgres. Admin-only (0107). */
      visit_stats: {
        Args: { p_since: string };
        Returns: {
          visits: number;
          visitors: number;
          signed_in: number;
          guests: number;
          page_views: number;
          avg_seconds: number;
          avg_pages: number;
        }[];
      };
      /** Retention for the visit tables — run by hand, admin-only (0107). */
      purge_old_visits: {
        Args: { p_days?: number };
        Returns: number;
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
}
