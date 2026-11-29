import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { css } from '@/lib/css';
import { focusFirstInvalid } from '@/lib/focusInvalid';
import { useAuth } from '@/auth/AuthContext';
import { FullscreenLoader } from '@/auth/RequireRole';
import { Field, TextArea, ChipPicker, SectionCard, Row } from '@/components/seller/FormKit';
import { resolveDisplayName } from '@/lib/displayName';
import { KNOWN_CITIES } from '@/lib/cities';
import { usePincodeLookup } from '@/hooks/usePincodeLookup';
import { isLocationInput } from '@/lib/geolocate';
import { GST_RE } from '@/lib/gst';
import { adminPath } from '@/lib/adminPath';
import { ShopLocationPicker } from '@/components/seller/ShopLocationPicker';
import { zoneRatesToForm, zoneRatesToPatch, type ZoneRateForm } from '@/components/seller/DeliveryRateCard';
import { FulfilmentCard, fulfilmentToForm, fulfilmentToPatch, validateFulfilment, type FulfilmentForm } from '@/components/seller/FulfilmentCard';
import { dispatchLabel, shopFulfilment } from '@/lib/fulfilment';
import { POLICY_TERMS } from '@/data/company';
import { registerShiprocketPickup } from '@/data/shipments';
import { joinAddressParts, pickupAddressIssue } from '@/lib/shiprocketAddress';
import { CROP, useImageCropper } from '@/components/ui/ImageCropper';
import { signInWithGoogle, friendlyAuthError, resendSignupConfirmation } from '@/lib/authMethods';
import { ConsentCheckbox, ConsentNotice, PolicyLinks, CONSENT_REQUIRED } from '@/components/legal/Consent';
import { GoogleIcon } from '@/components/ui/GoogleIcon';
import { MfaStepUp } from '@/components/auth/MfaStepUp';
import { useIfscLookup, type IfscStatus } from '@/hooks/useIfscLookup';
import {
  fetchMyBoutique,
  fetchBoutiquePrivate,
  createMyBoutique,
  updateBoutique,
  submitBoutiqueForReview,
  uploadBoutiqueImage,
  type BoutiquePatch,
} from '@/data/boutiques';
import { WORKING_DAYS, type BoutiqueRow } from '@/data/types';
import { useShop } from '@/state/ShopContext';

/**
 * Boutique registration — creating the seller's login and the six steps a
 * boutique completes before it can be submitted for admin verification, in one
 * continuous flow. (Store settings and payout, once two steps, are now one.)
 *
 * Registration used to start on the shared /auth/signup/seller card, which asked
 * for the boutique name, owner name and city and then handed over to this wizard
 * — which asked for all three again. Account creation is step 0 here instead, so
 * every detail is entered exactly once.
 *
 * From step 1 on, every step saves to the boutique row as the seller advances
 * rather than buffering the whole form to the end, so an abandoned signup
 * resumes exactly where it stopped: `onboarding_step` records the furthest
 * completed step. The review step flips the boutique from `draft` to `pending`
 * for the admin queue.
 *
 * GST, business registration and the payout fields are withheld from the public
 * API by migration 0021's column grants, so they are read back through
 * `fetchBoutiquePrivate` rather than off the boutique row itself.
 */

const STEPS = [
  { n: 1, title: 'Boutique information', sub: 'How your shop appears to buyers', icon: 'storefront' },
  { n: 2, title: 'Contact information', sub: 'How customers reach you', icon: 'call' },
  { n: 3, title: 'Shop address', sub: 'Where your boutique is located', icon: 'location_on' },
  { n: 4, title: 'Business information', sub: 'Category and registration details', icon: 'business_center' },
  // Store settings and payout were two steps; they are one now — timings,
  // dispatch & returns, and the bank/UPI account earnings are paid into.
  { n: 5, title: 'Store settings & payout', sub: 'Timings, dispatch, returns and where you’re paid', icon: 'account_balance' },
  { n: 6, title: 'Review & submit', sub: 'Check everything, then send for verification', icon: 'task_alt' },
] as const;

/**
 * Step 0 — the MangaiMart login itself. It is numbered 0 so the DB's
 * `onboarding_step` (1–7, the boutique steps) keeps its existing meaning; only
 * the labels count from one.
 */
const ACCOUNT_STEP = { n: 0, title: 'Your account', sub: 'The login you will manage your boutique with', icon: 'person_add' } as const;
const ALL_STEPS = [ACCOUNT_STEP, ...STEPS];

const CATEGORIES = [
  'Sarees', 'Kurtis & Salwar', 'Bridal Wear', 'Lehengas & Gowns',
  'Kids Wear', 'Menswear', 'Accessories', 'Tailoring & Custom',
] as const;

/**
 * Every state and union territory, offered as suggestions rather than as the
 * twelve chips this used to be. The pincode lookup fills this field in on its
 * own, and it can legitimately answer with any of the 36 — a shop in Assam was
 * previously unable to say so.
 */
const INDIAN_STATES = [
  'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa',
  'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala',
  'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland',
  'Odisha', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura',
  'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
  'Andaman and Nicobar Islands', 'Chandigarh',
  'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Jammu and Kashmir',
  'Ladakh', 'Lakshadweep', 'Puducherry',
] as const;

const PIN_RE = /^[1-9][0-9]{5}$/;
const PHONE_RE = /^[6-9][0-9]{9}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
// A UPI VPA: handle@bank, e.g. lakshmi@oksbi or 9876543210@ybl. Optional here —
// a shop is paid by bank transfer; UPI is a convenience fallback.
const UPI_RE = /^[a-zA-Z0-9.\-_]{2,}@[a-zA-Z]{2,}$/;

type Form = {
  name: string; ownerName: string; description: string; logoUrl: string; coverUrl: string;
  phone: string; whatsapp: string; email: string; instagram: string;
  doorNo: string; addressLine: string; area: string; city: string; district: string; state: string; pincode: string; mapUrl: string;
  /** The map pin, when we could get one — see the note on step 3's location block. */
  lat: string; lng: string;
  categories: string[]; gstNumber: string; businessReg: string; yearsInBusiness: string;
  openTime: string; closeTime: string; workingDays: string[];
  deliveryAvailable: boolean; deliveryAreas: string; rates: ZoneRateForm; freeDeliveryOver: string;
  fulfilment: FulfilmentForm;
  bankAccountName: string; bankAccountNumber: string; bankAccountNumberConfirm: string; bankIfsc: string; upiId: string;
};

const EMPTY: Form = {
  name: '', ownerName: '', description: '', logoUrl: '', coverUrl: '',
  phone: '', whatsapp: '', email: '', instagram: '',
  doorNo: '', addressLine: '', area: '', city: '', district: '', state: '', pincode: '', mapUrl: '',
  lat: '', lng: '',
  categories: [], gstNumber: '', businessReg: '', yearsInBusiness: '',
  openTime: '10:00', closeTime: '20:00', workingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  deliveryAvailable: true, deliveryAreas: '', rates: { local: '0', district: '', state: '', national: '' }, freeDeliveryOver: '0',
  fulfilment: { dispatchMin: '1', dispatchMax: '2', returnWindowDays: '7' },
  bankAccountName: '', bankAccountNumber: '', bankAccountNumberConfirm: '', bankIfsc: '', upiId: '',
};

type Errors = Partial<Record<keyof Form, string>>;

/** Step 0's own little form — it creates the auth user, not the boutique row. */
type Account = { fullName: string; email: string; password: string };
type AccountErrors = Partial<Record<keyof Account, string>>;

function validateAccount(a: Account): AccountErrors {
  const e: AccountErrors = {};
  if (a.fullName.trim().length < 2) e.fullName = 'Enter your full name';
  if (!EMAIL_RE.test(a.email.trim())) e.email = 'Enter a valid email address';
  if (a.password.length < 6) e.password = 'Use at least 6 characters';
  return e;
}

/** Per-step validation. Returns the fields that are wrong; empty means the step is good. */
function validateStep(step: number, f: Form, ifscKnownBad = false): Errors {
  const e: Errors = {};
  if (step === 1) {
    if (f.name.trim().length < 2) e.name = 'Enter your boutique name';
    if (f.ownerName.trim().length < 2) e.ownerName = 'Enter the owner name';
    if (!f.logoUrl) e.logoUrl = 'Add a boutique logo';
  }
  if (step === 2) {
    if (!PHONE_RE.test(f.phone.trim())) e.phone = 'Enter a 10-digit mobile number';
    // WhatsApp is now required — buyers and the shop reach each other here.
    if (!f.whatsapp.trim()) e.whatsapp = 'Enter your WhatsApp number';
    else if (!PHONE_RE.test(f.whatsapp.trim())) e.whatsapp = 'Enter a 10-digit WhatsApp number';
    if (!EMAIL_RE.test(f.email.trim())) e.email = 'Enter a valid email address';
  }
  if (step === 3) {
    if (joinAddressParts([f.doorNo, f.addressLine]).length < 5) e.addressLine = 'Enter your shop address';
    if (!f.city.trim()) e.city = 'Enter your city or town';
    if (!f.district.trim()) e.district = 'Enter your district';
    if (!f.state.trim()) e.state = 'Enter your state';
    if (!PIN_RE.test(f.pincode.trim())) e.pincode = 'Enter a valid 6-digit pincode';
    // The map pin is required, not optional as it was.
    //
    // An address line alone is not a location: "12/4, Cross Cut Road" exists in
    // several towns, and a courier pickup, a buyer driving over and the "Shop
    // Location" button on the boutique page all need the actual point. The
    // wizard offers three ways to produce one — stand in the shop and tap "Use
    // my current location", paste a Maps share link, or drop a pin from the
    // address already typed — so requiring it does not corner anyone.
    if (!f.mapUrl.trim()) e.mapUrl = 'Set your exact shop location on the map';
    else if (!isLocationInput(f.mapUrl)) e.mapUrl = 'Paste a Maps link, a Plus Code (e.g. 7JWV+8R) or coordinates (e.g. 11.0168, 76.9558)';
  }
  if (step === 4) {
    if (f.categories.length === 0) e.categories = 'Pick at least one category';
    if (f.gstNumber.trim() && !GST_RE.test(f.gstNumber.trim().toUpperCase())) e.gstNumber = 'Enter a valid 15-character GSTIN';
    if (f.yearsInBusiness.trim() && Number(f.yearsInBusiness) > 100) e.yearsInBusiness = 'Enter a number between 0 and 100';
  }
  if (step === 5) {
    // Timings and fulfilment.
    if (!f.openTime) e.openTime = 'Set an opening time';
    if (!f.closeTime) e.closeTime = 'Set a closing time';
    if (f.workingDays.length === 0) e.workingDays = 'Pick at least one working day';
    const badFulfilment = validateFulfilment(f.fulfilment);
    if (badFulfilment) e.fulfilment = badFulfilment;

    // Payout details — merged into this step. Bank transfer is the payout
    // destination an admin reads to settle, so all three bank fields are
    // required; UPI is an optional convenience and is only format-checked when
    // the seller fills it in.
    if (f.bankAccountName.trim().length < 3) {
      e.bankAccountName = 'Enter the account holder name as printed on the passbook';
    } else if (!/^[A-Za-z][A-Za-z.\s'-]{2,}$/.test(f.bankAccountName.trim())) {
      // Bank names carry initials, apostrophes and hyphens, but never digits —
      // a number here is nearly always the account number typed into the wrong box.
      e.bankAccountName = 'Account holder name should not contain numbers';
    }
    if (!/^[0-9]{9,18}$/.test(f.bankAccountNumber.trim())) {
      e.bankAccountNumber = 'Enter a valid account number (9–18 digits)';
    } else if (f.bankAccountNumberConfirm.trim() !== f.bankAccountNumber.trim()) {
      // Re-entry catches the one mistake nothing downstream can: a typo in a
      // number no human recognises by sight.
      e.bankAccountNumberConfirm = 'Account numbers do not match';
    }
    if (!IFSC_RE.test(f.bankIfsc.trim().toUpperCase())) {
      e.bankIfsc = 'Enter a valid IFSC code (e.g. HDFC0001234)';
    } else if (ifscKnownBad) {
      // Only a confirmed 404 from the branch directory blocks. A lookup that
      // could not run (offline, outage) never stops the seller finishing setup.
      e.bankIfsc = 'No bank branch found for this IFSC — please check it';
    }
    if (f.upiId.trim() && !UPI_RE.test(f.upiId.trim())) {
      e.upiId = 'Enter a valid UPI ID (e.g. name@oksbi)';
    }
  }
  return e;
}

const orNull = (s: string) => s.trim() || null;

/**
 * `boutiques.category` is a single text column (migration 0021), but a boutique
 * that sells sarees usually sells blouses and lehengas too — so the wizard lets
 * the seller tick several and stores them comma-separated. Everywhere the value
 * is only ever displayed ("Sarees, Bridal Wear" under the shop name), so the
 * joined string reads correctly without a schema change.
 */
const joinCategories = (list: string[]) => list.join(', ');
const splitCategories = (raw: string | null | undefined) =>
  (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** The wizard form mapped onto the columns the boutique row actually stores. */
function toPatch(f: Form): BoutiquePatch {
  return {
    name: f.name.trim(),
    owner_name: f.ownerName.trim(),
    description: f.description.trim(),
    logo_url: orNull(f.logoUrl),
    cover_url: orNull(f.coverUrl),
    phone: orNull(f.phone),
    // WhatsApp is a required field now; the fallback to the mobile number is kept
    // only to cover an older draft row that never captured one.
    whatsapp: orNull(f.whatsapp) ?? orNull(f.phone),
    email: orNull(f.email),
    instagram: orNull(f.instagram.replace(/^@/, '')),
    // The door number and street line are entered separately to guide a
    // courier-findable address; they are stored as the one `address_line`.
    address_line: joinAddressParts([f.doorNo, f.addressLine]),
    area: f.area.trim(),
    city: f.city.trim(),
    district: f.district.trim(),
    state: f.state.trim(),
    pincode: f.pincode.trim(),
    map_url: orNull(f.mapUrl),
    // Kept beside the link, not derived from it: a shortened maps.app.goo.gl
    // link carries no coordinates, so the pin would be lost on every reload.
    latitude: f.lat.trim() ? Number(f.lat) : null,
    longitude: f.lng.trim() ? Number(f.lng) : null,
    category: joinCategories(f.categories),
    gst_number: orNull(f.gstNumber.toUpperCase()),
    business_reg_number: orNull(f.businessReg),
    years_in_business: f.yearsInBusiness.trim() ? Number(f.yearsInBusiness) : null,
    open_time: f.openTime,
    close_time: f.closeTime,
    working_days: f.workingDays,
    delivery_available: f.deliveryAvailable,
    delivery_areas: f.deliveryAreas.trim(),
    ...zoneRatesToPatch(f.rates),
    ...fulfilmentToPatch(f.fulfilment),
    free_delivery_over: Number(f.freeDeliveryOver || 0),
    // Prepaid-only platform: every shop takes online payment, and there is no
    // COD switch to set. `cod_enabled` is deliberately NOT written here — a
    // trigger in migration 0085 pins it false on every insert and update, so the
    // database owns it and no client can turn it back on.
    online_payment_enabled: true,
    bank_account_name: orNull(f.bankAccountName),
    bank_account_number: orNull(f.bankAccountNumber),
    bank_ifsc: orNull(f.bankIfsc.toUpperCase()),
    // UPI is collected again as an optional convenience alongside the bank
    // account. It is pre-filled from `fetchBoutiquePrivate` on load, so writing
    // it back here preserves an existing value rather than wiping it — the ~9
    // legacy boutiques that onboarded with UPI and no bank details keep theirs.
    upi_id: orNull(f.upiId),
  };
}

export function SellerOnboarding() {
  const navigate = useNavigate();
  const { session, profile, loading: authLoading, signUpWithPassword, signOut, claimRole } = useAuth();
  const { showToast } = useShop();

  // A buyer who has ever opened a chat carries an anonymous Supabase session
  // (see ensureBuyerIdentity), so a session alone does not mean a real login —
  // without this check the wizard would happily create a boutique owned by an
  // anonymous buyer.
  const authed = !!session && !session.user.is_anonymous;

  const [boutique, setBoutique] = useState<BoutiqueRow | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [errors, setErrors] = useState<Errors>({});
  const [account, setAccount] = useState<Account>({ fullName: '', email: '', password: '' });
  const [accountErrors, setAccountErrors] = useState<AccountErrors>({});
  // Legal acceptance: the account step (Terms + Privacy) and the final shop
  // submission (Seller Agreement + commission) each need explicit opt-in.
  const [accountConsent, setAccountConsent] = useState(false);
  const [sellerConsent, setSellerConsent] = useState(false);
  // Bumped when the user tries to continue/submit with the consent box unticked,
  // so the checkbox shakes and scrolls into view rather than only firing a toast.
  const [accountConsentNudge, setAccountConsentNudge] = useState(0);
  const [sellerConsentNudge, setSellerConsentNudge] = useState(0);
  // After account creation we confirm the email with a mailed LINK, still on
  // step 0. `otpEmail` is the address the confirmation link was sent to; `null`
  // means we are still on the account form. Opening the link lands on
  // /auth/callback, which opens a session and routes the seller back here, where
  // the loader advances to step 1 on its own.
  const [otpEmail, setOtpEmail] = useState<string | null>(null);
  const [step, setStep] = useState(1);
  // True once this boutique has a payout account saved. It gates the second
  // factor on step 6: there is nothing to steal until there is an account on
  // file, and asking for one before then would put a QR code in the middle of
  // first-time registration.
  const [bankOnFile, setBankOnFile] = useState(false);
  // A boutique that has already been submitted re-opens the wizard from the
  // profile hub to edit its details rather than to register — no consent
  // re-acceptance, no re-submission for review, just save-in-place.
  const [editMode, setEditMode] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState<'logo' | 'cover' | null>(null);
  const logoInput = useRef<HTMLInputElement>(null);
  const coverInput = useRef<HTMLInputElement>(null);
  const { cropImage, cropper } = useImageCropper();
  const topRef = useRef<HTMLDivElement>(null);

  const set = <K extends keyof Form>(key: K, value: Form[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((e) => (e[key] ? { ...e, [key]: undefined } : e));
  };

  const setAcct = <K extends keyof Account>(key: K, value: Account[K]) => {
    setAccount((a) => ({ ...a, [key]: value }));
    setAccountErrors((e) => (e[key] ? { ...e, [key]: undefined } : e));
  };

  // Load (or create) the seller's boutique, then hydrate the form from it so a
  // half-finished wizard — or a "needs changes" resubmission — resumes in place.
  useEffect(() => {
    if (authLoading) return;
    if (!session || !authed) {
      // No real login yet: open on the account step rather than bouncing out to
      // a separate signup page. Creating the account re-runs this effect with a
      // session, which then creates the draft boutique and moves to step 1.
      setStep(0);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        // An admin has no boutique to register — and the admin role is never
        // self-changeable, so send them back to their own console.
        if (profile?.role === 'admin') {
          navigate(adminPath('overview'), { replace: true });
          return;
        }
        // A shopper already signed in on the buyer app who picked "Create
        // Boutique" is promoted here — the same sanctioned buyer→seller upgrade
        // the Google sign-in path uses. Without it they would fill in the whole
        // wizard and then be bounced out of the seller console by RequireRole.
        if (profile?.role === 'buyer') await claimRole('seller');
        if (cancelled) return;

        let row = await fetchMyBoutique(session.user.id);
        if (!row) {
          const fallbackName = resolveDisplayName(profile, session);
          row = await createMyBoutique(session.user.id, {
            name: fallbackName ? `${fallbackName}'s Boutique` : 'My Boutique',
            city: profile?.city ?? '',
            owner_name: fallbackName,
          });
        }
        if (cancelled) return;

        // A finished boutique can still return here to manage its details.
        // Approved and under-review sellers open the wizard in edit mode; only a
        // rejected boutique — which has no editable path forward — is sent to
        // its status screen for the reason and support contact.
        if (row.onboarding_complete && row.status !== 'changes_requested') {
          if (row.status === 'approved' || row.status === 'pending') {
            setEditMode(true);
          } else {
            navigate('/seller/verification', { replace: true });
            return;
          }
        }

        const priv = await fetchBoutiquePrivate(row.id).catch(() => null);
        if (cancelled) return;

        setBoutique(row);
        // The draft was auto-named "<owner>'s Boutique" (or "My Boutique") just
        // so lists have something to show before the shop is named — see
        // createMyBoutique above. We must NOT pre-fill that placeholder into the
        // name field: a field that already looks filled is one the seller leaves
        // alone, which is exactly how generic "X's Boutique" names become
        // permanent. While the shop is still being set up, blank it so they have
        // to type their own name (validateStep requires ≥2 chars). A shop that
        // has already finished onboarding keeps whatever name it saved.
        const autoName = row.owner_name ? `${row.owner_name}'s Boutique` : 'My Boutique';
        const looksAutoNamed = !row.name || row.name === autoName || row.name === 'My Boutique';
        const prefillName = !row.onboarding_complete && looksAutoNamed ? '' : (row.name ?? '');
        setForm({
          name: prefillName,
          ownerName: row.owner_name || resolveDisplayName(profile, session),
          description: row.description ?? '',
          logoUrl: row.logo_url ?? '',
          coverUrl: row.cover_url ?? '',
          phone: row.phone ?? profile?.phone ?? '',
          whatsapp: row.whatsapp ?? '',
          email: row.email ?? session.user.email ?? '',
          instagram: row.instagram ?? '',
          // The stored address is one line; it seeds the street field, with the
          // door-number field left empty (a returning seller's full address is
          // preserved, and re-saving just recombines it).
          doorNo: '',
          addressLine: row.address_line ?? '',
          area: row.area ?? '',
          city: row.city ?? '',
          district: row.district ?? '',
          state: row.state ?? '',
          pincode: row.pincode ?? '',
          mapUrl: row.map_url ?? '',
          lat: row.latitude != null ? String(row.latitude) : '',
          lng: row.longitude != null ? String(row.longitude) : '',
          categories: splitCategories(row.category),
          gstNumber: priv?.gst_number ?? '',
          businessReg: priv?.business_reg_number ?? '',
          yearsInBusiness: row.years_in_business != null ? String(row.years_in_business) : '',
          openTime: row.open_time || EMPTY.openTime,
          closeTime: row.close_time || EMPTY.closeTime,
          workingDays: row.working_days?.length ? row.working_days : EMPTY.workingDays,
          deliveryAvailable: row.delivery_available ?? true,
          deliveryAreas: row.delivery_areas ?? '',
          rates: zoneRatesToForm(row),
          fulfilment: fulfilmentToForm(row),
          freeDeliveryOver: row.free_delivery_over != null ? String(row.free_delivery_over) : '0',
          bankAccountName: priv?.bank_account_name ?? '',
          bankAccountNumber: priv?.bank_account_number ?? '',
          bankIfsc: priv?.bank_ifsc ?? '',
          upiId: priv?.upi_id ?? '',
          // Pre-filled so an existing seller editing their profile isn't forced
          // to retype a number they already confirmed once.
          bankAccountNumberConfirm: priv?.bank_account_number ?? '',
        });
        // Whether there is an established payout destination to protect — see
        // the note on the step 6 block below.
        setBankOnFile(!!priv?.bank_account_number);
        // Resume on the step after the last completed one, capped at review
        // (now step 6, since store settings and payout were merged into one).
        setStep(Math.min(6, Math.max(1, (row.onboarding_step ?? 0) + 1)));
      } catch (e) {
        if (!cancelled) showToast(e instanceof Error ? e.message : 'Could not load your boutique', 'error');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => { cancelled = true; };
    // One-shot load per signed-in seller: re-running when `profile` or `toast`
    // changes identity would overwrite whatever the seller is mid-way typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.user?.id, authed, authLoading]);

  const pickImage = async (kind: 'logo' | 'cover', picked: File | undefined) => {
    if (!boutique) return;
    // Same frames the buyer app renders these in — a square badge and a wide
    // banner — so the seller sees the crop before it goes live.
    const file = await cropImage(picked, kind === 'logo' ? CROP.logo : CROP.cover);
    if (!file) return;
    setUploading(kind);
    try {
      const url = await uploadBoutiqueImage(boutique.id, kind, file, boutique.name);
      set(kind === 'logo' ? 'logoUrl' : 'coverUrl', url);
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Image upload failed', 'error');
    } finally {
      setUploading(null);
    }
  };

  /* ── Where the shop actually is ──────────────────────────────────────────
     The pincode is the one part of an address a shop owner cannot really get
     wrong, so it drives the rest: India Post knows which district and state it
     belongs to, and every locality inside it, which is what the city field
     offers instead of a blank box. See src/lib/pincode.ts. */
  const pinStatus = usePincodeLookup(form.pincode);
  const pinArea = pinStatus.kind === 'found' ? pinStatus.area : null;

  // District and state are filled in from the pincode when the seller has not
  // typed them — never over the top of what they did type, since a shop on a
  // district boundary may legitimately disagree with the post office.
  useEffect(() => {
    if (!pinArea) return;
    setForm((f) => {
      if (f.pincode.trim() !== pinArea.pincode) return f;
      const next = { ...f };
      let changed = false;
      if (!f.district.trim() && pinArea.district) { next.district = pinArea.district; changed = true; }
      if (!f.state.trim() && pinArea.state) { next.state = pinArea.state; changed = true; }
      // Only when the pincode covers exactly one place is the city unambiguous;
      // otherwise the seller picks from the suggestion list.
      if (!f.city.trim() && pinArea.places.length === 1) { next.city = pinArea.places[0]; changed = true; }
      return changed ? next : f;
    });
  }, [pinArea]);

  const clearError = (key: keyof Form) => setErrors((e) => (e[key] ? { ...e, [key]: undefined } : e));

  // Resolves the typed IFSC to a real bank + branch so the seller can recognise
  // (or fail to recognise) their own. Only a confirmed "no such branch" blocks
  // submission — see useIfscLookup for why an outage must not.
  const ifscStatus = useIfscLookup(form.bankIfsc);
  const ifscKnownBad = ifscStatus.kind === 'invalid';

  // Steps the seller has not satisfied yet — drives the review checklist and
  // stops a half-filled boutique from reaching the admin queue. The IFSC lookup
  // is deliberately not consulted here: the checklist reflects what the seller
  // still has to fill in, not whether a third-party directory answered.
  const incomplete = useMemo(
    () => STEPS.slice(0, 5).filter((s) => Object.keys(validateStep(s.n, form)).length > 0),
    [form],
  );

  const goTo = (next: number) => {
    setStep(next);
    topRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  /**
   * Step 0's action. Only the auth user is created here — the boutique row is
   * left to the loader above, so the Google route below (which never passes
   * through this function) ends up with exactly the same draft.
   */
  const createAccount = async () => {
    const bad = validateAccount(account);
    if (Object.keys(bad).length) {
      setAccountErrors(bad);
      showToast('Please fix the highlighted fields', 'warning');
      focusFirstInvalid();
      return;
    }
    if (!accountConsent) {
      setAccountConsentNudge((n) => n + 1);
      showToast(CONSENT_REQUIRED);
      return;
    }
    setBusy(true);
    try {
      // Drop a lingering anonymous chat session first: signing up on top of one
      // would reuse that user id, whose profile row is already a buyer, and the
      // new seller would land back in the buyer app.
      if (session?.user?.is_anonymous) await signOut();
      const { confirmationRequired } = await signUpWithPassword(account.email.trim(), account.password, {
        full_name: account.fullName.trim(),
        role: 'seller',
      });
      if (confirmationRequired) {
        // Confirm via a mailed link. Supabase's default "Confirm signup" template
        // is a link, so this needs no `{{ .Token }}` template edit; the link lands
        // on /auth/callback, which routes the seller back into onboarding.
        setOtpEmail(account.email.trim());
        showToast('We’ve emailed a confirmation link — open it to continue', 'info');
      }
      // Otherwise email confirmation is off and there is a session now; the
      // loader takes over.
    } catch (e) {
      showToast(e instanceof Error ? friendlyAuthError(e.message) : 'Could not create your account', 'error');
    } finally {
      setBusy(false);
    }
  };

  /**
   * Step 0's resend action — email the signup confirmation LINK again. When the
   * seller opens it, /auth/callback opens a session, the auth listener fires, and
   * the loader effect creates the draft boutique and moves to step 1.
   */
  const resendAccountOtp = async () => {
    if (!otpEmail) return;
    try {
      await resendSignupConfirmation(otpEmail);
      showToast('A new confirmation link is on its way', 'info');
    } catch (e) {
      showToast(e instanceof Error ? friendlyAuthError(e.message) : 'Could not resend the link', 'error');
    }
  };

  const continueWithGoogle = async () => {
    try {
      if (session?.user?.is_anonymous) await signOut();
      await signInWithGoogle('seller');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Google sign-in failed', 'error');
    }
  };

  const saveAndNext = async () => {
    const stepErrors = validateStep(step, form, ifscKnownBad);
    if (Object.keys(stepErrors).length) {
      setErrors(stepErrors);
      showToast('Please fix the highlighted fields', 'warning');
      focusFirstInvalid();
      return;
    }
    if (!boutique) return;

    const reached = Math.max(boutique.onboarding_step ?? 0, step);
    setBusy(true);
    try {
      await updateBoutique(boutique.id, { ...toPatch(form), onboarding_step: reached });
      setBoutique({ ...boutique, onboarding_step: reached });
      goTo(step + 1);
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Could not save this step', 'error');
    } finally {
      setBusy(false);
    }
  };

  // Edit-mode "Save changes": persist the whole form and return to the profile
  // hub. It never touches the boutique's status, so an approved shop stays
  // approved and a pending one stays in the queue.
  const saveEdits = async () => {
    if (!boutique) return;
    if (incomplete.length) {
      showToast(`Finish ${incomplete[0].title} first`, 'warning');
      goTo(incomplete[0].n);
      return;
    }
    setBusy(true);
    try {
      await updateBoutique(boutique.id, toPatch(form));
      showToast('Business details updated');
      navigate('/seller/profile');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Could not save your changes', 'error');
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (!boutique) return;
    if (incomplete.length) {
      showToast(`Finish step ${incomplete[0].n} first`, 'warning');
      goTo(incomplete[0].n);
      return;
    }
    if (!sellerConsent) {
      setSellerConsentNudge((n) => n + 1);
      showToast(CONSENT_REQUIRED);
      return;
    }
    setBusy(true);
    try {
      await submitBoutiqueForReview(boutique.id, toPatch(form));
      // Register the Shiprocket pickup now, so the shop can book a courier the
      // moment it is approved — no admin step (2026-11-25). Fire-and-forget and
      // never allowed to throw: a courier account being unreachable, or an
      // address Shiprocket rejects, must not make submission look like it failed.
      // A bad address simply leaves Shiprocket off; the book-time safety net and
      // the fallback carriers cover it.
      void registerShiprocketPickup(boutique.id).catch(() => {});
      navigate('/seller/verification', { replace: true });
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Could not submit your application', 'error');
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <FullscreenLoader />;

  const active = step === 0 ? ACCOUNT_STEP : STEPS[step - 1];
  const completedCount = boutique?.onboarding_step ?? 0;
  const isResubmission = boutique?.status === 'changes_requested';

  return (
    <div ref={topRef} style={css('min-height:100vh;background:var(--ag-bg);padding-bottom:40px;')}>
      {cropper}
      {/* Header ------------------------------------------------------------ */}
      <div style={css('background:linear-gradient(135deg,#8E1C44 0%,#B02454 52%,#D6336C 100%);color:#fff;position:relative;overflow:hidden;')}>
        <div style={css('position:absolute;top:-90px;right:-50px;width:320px;height:320px;border-radius:50%;background:radial-gradient(circle,rgba(244,217,166,.22),transparent 70%);pointer-events:none;')} />
        <div style={css('max-width:900px;margin:0 auto;padding:clamp(22px,3.5vw,38px) clamp(18px,4vw,32px);position:relative;')}>
          <div className="agx-eyebrow" style={css('font-size:11px;color:#F4D9A6;')}>
            {editMode ? 'Manage boutique' : isResubmission ? 'Update & resubmit' : step === 0 ? 'Create your boutique' : 'Seller setup'}
          </div>
          <h1 style={css("font-family:var(--ag-display);font-weight:700;font-size:clamp(24px,3.2vw,34px);margin:6px 0 0;line-height:1.15;")}>
            {editMode ? 'Edit your business details' : isResubmission ? 'Fix the details and resubmit' : step === 0 ? 'Open your boutique on MangaiMart' : 'Set up your boutique'}
          </h1>
          <div style={css('opacity:.88;font-size:13.5px;margin-top:6px;max-width:520px;')}>
            {editMode
              ? 'Update any section — bank & payout, GST, pickup address, timings and more. Changes save as you go and never need re-approval.'
              : 'Create your login, then six quick steps to your boutique. Everything after the first step is saved as you go, so you can stop and come back any time.'}
          </div>

          <div style={css('display:flex;align-items:center;gap:6px;margin-top:22px;overflow-x:auto;padding-bottom:4px;')}>
            {ALL_STEPS.map((s, i) => {
              // The account step is "done" the moment there is a session, and it
              // can never be revisited — the login already exists by then.
              const done = s.n === 0 ? authed : completedCount >= s.n;
              const on = step === s.n;
              // Only completed steps and the next one are clickable — jumping
              // ahead would skip the validation each step performs on save.
              const reachable = s.n !== 0 && authed && (s.n <= completedCount + 1 || on);
              return (
                <div key={s.n} style={css('display:flex;align-items:center;gap:6px;flex:none;')}>
                  <button
                    type="button"
                    title={s.title}
                    onClick={() => reachable && goTo(s.n)}
                    style={css(`width:30px;height:30px;flex:none;border-radius:50%;border:1.5px solid ${on ? '#fff' : 'rgba(255,255,255,.4)'};background:${on ? '#fff' : done ? 'rgba(255,255,255,.28)' : 'rgba(255,255,255,.1)'};color:${on ? '#B02454' : '#fff'};font-weight:800;font-size:12.5px;display:flex;align-items:center;justify-content:center;cursor:${reachable ? 'pointer' : 'default'};opacity:${reachable ? 1 : 0.55};font-family:inherit;`)}
                  >
                    {done && !on ? <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:17px;")}>check</span> : i + 1}
                  </button>
                  {i < ALL_STEPS.length - 1 && <span style={css(`width:18px;height:2px;border-radius:2px;background:${done ? 'rgba(255,255,255,.55)' : 'rgba(255,255,255,.2)'};`)} />}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Step body --------------------------------------------------------- */}
      <div style={css('max-width:900px;margin:0 auto;padding:22px clamp(16px,4vw,32px) 0;')}>
        {isResubmission && step === 1 && (
          <div style={css('background:var(--ag-gold-bg);border:1px solid var(--ag-gold-border);border-radius:16px;padding:14px 16px;margin-bottom:16px;display:flex;gap:11px;')}>
            <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';color:var(--ag-gold-text);")}>edit_note</span>
            <div style={css('font-size:13px;color:var(--ag-gold-text);font-weight:600;line-height:1.5;')}>
              Our team asked for a few changes. Update the details below and submit again — everything you already entered is filled in.
            </div>
          </div>
        )}

        <div style={css('display:flex;align-items:center;gap:12px;margin-bottom:16px;')}>
          <span style={css('width:44px;height:44px;flex:none;border-radius:14px;background:var(--ag-surface-2);display:flex;align-items:center;justify-content:center;')}>
            <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';color:var(--ag-crimson);font-size:23px;")}>{active.icon}</span>
          </span>
          <div>
            <div className="agx-eyebrow" style={css('font-size:11px;color:var(--ag-crimson);')}>Step {active.n + 1} of {ALL_STEPS.length}</div>
            <div style={css("font-family:var(--ag-display);font-weight:700;font-size:22px;line-height:1.2;margin-top:2px;")}>{active.title}</div>
            <div style={css('font-size:12.5px;color:var(--ag-muted);font-weight:600;')}>{active.sub}</div>
          </div>
        </div>

        {step === 0 && otpEmail && (
          <SectionCard subtitle={`Open the confirmation link we emailed to ${otpEmail} to confirm your account. This page continues on its own once you do.`}>
            <div style={css('text-align:center;font-size:13px;color:var(--ag-muted);font-weight:600;line-height:1.6;')}>
              Didn’t get it? Check your spam folder, or use{' '}
              <button
                type="button"
                onClick={resendAccountOtp}
                style={css('border:none;background:none;color:var(--ag-crimson);font-weight:800;font-size:13px;cursor:pointer;padding:0;font-family:inherit;')}
              >
                Resend link
              </button>.
            </div>
          </SectionCard>
        )}

        {step === 0 && !otpEmail && (
          <SectionCard subtitle="This is how you sign back in. Your boutique details come next — you only enter them once.">
            {/* Google first, matching the sign-in screen (SignIn.tsx): the
                one-tap option sits above the name/email/password form, then an
                "OR" divider. */}
            <button
              type="button"
              onClick={continueWithGoogle}
              style={css('height:50px;border:1.5px solid var(--ag-border);background:var(--ag-surface);border-radius:14px;font-weight:700;font-size:14px;cursor:pointer;color:var(--ag-ink);display:flex;align-items:center;justify-content:center;gap:8px;font-family:inherit;')}
            >
              <GoogleIcon size={19} />Continue with Google
            </button>
            <div style={css('display:flex;align-items:center;gap:10px;')}>
              <span style={css('flex:1;height:1px;background:var(--ag-surface-3);')} />
              <span style={css('font-size:12px;font-weight:700;color:var(--ag-muted-soft);')}>OR</span>
              <span style={css('flex:1;height:1px;background:var(--ag-surface-3);')} />
            </div>

            <Field label="Your full name *" value={account.fullName} onChange={(v) => setAcct('fullName', v)} placeholder="Lakshmi Priya" error={accountErrors.fullName} />
            <Field label="Email address *" value={account.email} onChange={(v) => setAcct('email', v)} placeholder="you@boutique.com" inputMode="email" error={accountErrors.email} />
            <Field
              label="Password *"
              value={account.password}
              onChange={(v) => setAcct('password', v)}
              type="password"
              placeholder="••••••••"
              error={accountErrors.password}
              hint="At least 6 characters."
            />

            <ConsentCheckbox checked={accountConsent} onChange={setAccountConsent} attention={accountConsentNudge} />

            <ConsentNotice />

            <div style={css('text-align:center;font-size:13px;color:var(--ag-muted);font-weight:600;')}>
              Already have a boutique account?{' '}
              <button
                type="button"
                onClick={() => navigate('/auth/signin/seller')}
                style={css('border:none;background:none;color:var(--ag-crimson);font-weight:800;font-size:13px;cursor:pointer;padding:0;font-family:inherit;')}
              >
                Sign in
              </button>
            </div>
          </SectionCard>
        )}

        {step === 1 && (
          <SectionCard>
            <div>
              <div style={css('font-size:13px;font-weight:700;color:var(--ag-label);')}>Boutique logo & cover *</div>
              <div style={css('display:flex;gap:12px;margin-top:8px;align-items:stretch;')}>
                <div
                  onClick={() => logoInput.current?.click()}
                  style={css(`width:104px;height:104px;flex:none;border-radius:18px;border:2px dashed ${errors.logoUrl ? '#E7A7B4' : '#E6BCCF'};background:var(--ag-surface);position:relative;overflow:hidden;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;cursor:pointer;`)}
                >
                  {form.logoUrl ? (
                    <img src={form.logoUrl} alt="Boutique logo" style={css('position:absolute;inset:0;width:100%;height:100%;object-fit:cover;')} />
                  ) : (
                    <>
                      <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';color:var(--ag-crimson);font-size:24px;")}>{uploading === 'logo' ? 'progress_activity' : 'add_a_photo'}</span>
                      <span style={css('font-size:11px;color:var(--ag-muted-soft);font-weight:700;')}>Logo *</span>
                    </>
                  )}
                  <input ref={logoInput} type="file" accept="image/*" style={css('display:none;')} onChange={(e) => { void pickImage('logo', e.target.files?.[0]); e.target.value = ''; }} />
                </div>
                <div
                  onClick={() => coverInput.current?.click()}
                  style={css('flex:1;min-width:0;height:104px;border-radius:18px;border:2px dashed #E6BCCF;background:var(--ag-surface);position:relative;overflow:hidden;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;cursor:pointer;')}
                >
                  {form.coverUrl ? (
                    <img src={form.coverUrl} alt="Boutique cover" style={css('position:absolute;inset:0;width:100%;height:100%;object-fit:cover;')} />
                  ) : (
                    <>
                      <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';color:var(--ag-crimson);font-size:24px;")}>{uploading === 'cover' ? 'progress_activity' : 'wallpaper'}</span>
                      <span style={css('font-size:11px;color:var(--ag-muted-soft);font-weight:700;')}>Cover image</span>
                    </>
                  )}
                  <input ref={coverInput} type="file" accept="image/*" style={css('display:none;')} onChange={(e) => { void pickImage('cover', e.target.files?.[0]); e.target.value = ''; }} />
                </div>
              </div>
              {errors.logoUrl && <span style={css('display:block;margin-top:4px;font-size:12px;font-weight:700;color:var(--ag-danger-text);')}>{errors.logoUrl}</span>}
            </div>

            <Field label="Boutique name *" value={form.name} onChange={(v) => set('name', v)} placeholder="MangaiMart Boutique" error={errors.name} />
            <Field label="Owner name *" value={form.ownerName} onChange={(v) => set('ownerName', v)} placeholder="Lakshmi Priya" error={errors.ownerName} />
            <TextArea
              label="Boutique bio"
              value={form.description}
              onChange={(v) => set('description', v)}
              placeholder="Handpicked Kanchipuram silks and bridal wear, crafted in Coimbatore since 2012."
              maxLength={400}
              hint={`${form.description.length}/400 — the first thing buyers read on your profile.`}
            />
          </SectionCard>
        )}

        {step === 2 && (
          <SectionCard>
            <Field label="Mobile number *" value={form.phone} onChange={(v) => set('phone', v.replace(/\D/g, '').slice(0, 10))} placeholder="9876543210" inputMode="tel" error={errors.phone} />
            <Field
              label="WhatsApp number"
              value={form.whatsapp}
              onChange={(v) => set('whatsapp', v.replace(/\D/g, '').slice(0, 10))}
              placeholder="9876543210"
              inputMode="tel"
              error={errors.whatsapp}
              hint="Leave blank to reuse your mobile number. Offline bills are sent to buyers here."
            />
            <Field label="Email address *" value={form.email} onChange={(v) => set('email', v)} placeholder="you@boutique.com" inputMode="email" error={errors.email} />
            <Field label="Instagram username" value={form.instagram} onChange={(v) => set('instagram', v)} placeholder="mangaimart.boutique" hint="Without the @ — shown as a shortcut on your buyer-facing profile." />
          </SectionCard>
        )}

        {step === 3 && (
          <SectionCard>
            {/* Door number and street are entered separately so a courier-
                findable pickup address is the default, not an afterthought. They
                are stored as the one `address_line` (see toPatch). */}
            <Field label="Door / House no. *" value={form.doorNo} onChange={(v) => set('doorNo', v)} placeholder="e.g. No.12 or 12/4" />
            <TextArea label="Street, road & area *" value={form.addressLine} onChange={(v) => set('addressLine', v)} placeholder="Cross Cut Road, Gandhipuram, near Bus Stand" error={errors.addressLine} />
            {/* A soft nudge, not a blocker: the courier's pickup system wants a
                door number and enough detail. Said here so the seller fixes it
                now rather than finding out at their first parcel. */}
            {!errors.addressLine && pickupAddressIssue(joinAddressParts([form.doorNo, form.addressLine])) && (
              <div style={css('display:flex;gap:8px;align-items:flex-start;margin-top:-6px;margin-bottom:4px;padding:9px 11px;background:var(--ag-warn-bg);border-radius:10px;')}>
                <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:16px;color:var(--ag-warn-text);flex:none;")}>local_shipping</span>
                <div style={css('font-size:11.5px;color:var(--ag-warn-text);font-weight:700;line-height:1.5;')}>
                  For courier pickups, add the door/house number and a bit more detail — together at least 10 characters, e.g. “No.12, Cross Cut Road, Gandhipuram”.
                </div>
              </div>
            )}

            {/* Pincode leads the block, because everything under it is derived
                from it. It used to sit last, next to the district, and a seller
                filled in three fields by hand that six digits can answer. */}
            <Field
              label="Pincode *"
              value={form.pincode}
              onChange={(v) => set('pincode', v.replace(/\D/g, '').slice(0, 6))}
              placeholder="641002"
              inputMode="numeric"
              error={errors.pincode}
              hint={errors.pincode ? undefined : 'Six digits — we fill in the district, state and nearby localities from it.'}
            />
            {pinStatus.kind === 'checking' && (
              <span style={css('font-size:12px;font-weight:700;color:var(--ag-muted);margin-top:-6px;')}>Looking up this pincode…</span>
            )}
            {pinArea && (
              <span style={css('font-size:12px;font-weight:700;color:var(--ag-good);margin-top:-6px;')}>
                {pinArea.district ? `${pinArea.district} district` : 'Found'}{pinArea.state ? `, ${pinArea.state}` : ''}
                {pinArea.places.length > 1 ? ` · ${pinArea.places.length} localities to pick from` : ''}
              </span>
            )}
            {pinStatus.kind === 'unknown' && (
              <span style={css('font-size:12px;font-weight:700;color:var(--ag-muted);margin-top:-6px;')}>
                We could not look that pincode up — fill in the city, district and state yourself.
              </span>
            )}

            <Row>
              {/* City and district are separate answers to separate questions —
                  a city sits inside a district, and filing "Coimbatore" as both
                  is only right for the district town. The city is what files the
                  shop into the buyer directory and its own /boutiques/<city>
                  page, so a short form like "Cbe" splits one city in two;
                  whatever is typed is canonicalised on save (src/lib/cities.ts).
                  The suggestions are the actual localities under the pincode,
                  falling back to the known-city list before one is entered. */}
              <Field
                label="City / town *"
                value={form.city}
                onChange={(v) => set('city', v)}
                placeholder="Coimbatore"
                error={errors.city}
                suggestions={pinArea?.places.length ? pinArea.places : KNOWN_CITIES}
                hint={pinArea?.places.length ? 'Pick the locality your shop is in.' : 'Full name, not a short form — buyers browse boutiques by city.'}
              />
              <Field
                label="District *"
                value={form.district}
                onChange={(v) => set('district', v)}
                placeholder="Coimbatore"
                error={errors.district}
                suggestions={pinArea?.district ? [pinArea.district] : undefined}
                hint={pinArea?.district ? 'From your pincode — change it if your shop sits on a district boundary.' : undefined}
              />
            </Row>
            <Row>
              <Field label="Area / locality" value={form.area} onChange={(v) => set('area', v)} placeholder="RS Puram" suggestions={pinArea?.places} />
              <Field
                label="State *"
                value={form.state}
                onChange={(v) => set('state', v)}
                placeholder="Tamil Nadu"
                error={errors.state}
                suggestions={INDIAN_STATES}
              />
            </Row>

            {/* ── The map pin ──────────────────────────────────────────────
                Required, and checked against the address above — see
                ShopLocationPicker for what it does about a fix taken 400km from
                the shop. The "find from my address" shortcut that used to sit
                beside the button is gone: it produced a Maps *search* for text
                the seller had already typed, which is not a location, and
                offering it next to a real GPS pin implied the two were
                equivalent. */}
            <ShopLocationPicker
              mapUrl={form.mapUrl}
              lat={form.lat}
              lng={form.lng}
              onChange={(next) => { setForm((f) => ({ ...f, ...next })); clearError('mapUrl'); }}
              error={errors.mapUrl}
              expected={{ pincode: form.pincode, city: form.city, district: form.district, state: form.state }}
            />
          </SectionCard>
        )}

        {step === 4 && (
          <SectionCard>
            <ChipPicker label="Boutique categories *" options={CATEGORIES} value={form.categories} onChange={(next) => set('categories', next)} multiple error={errors.categories} hint="Pick every kind of wear you sell — buyers see all of them on your shop." />
            <Field label="GST number" value={form.gstNumber} onChange={(v) => set('gstNumber', v.toUpperCase().slice(0, 15))} placeholder="33ABCDE1234F1Z5" error={errors.gstNumber} hint="Optional. Kept private — never shown to buyers." />
            <Field label="Business registration number" value={form.businessReg} onChange={(v) => set('businessReg', v)} placeholder="Udyam / shop licence number" hint="Optional. Speeds up verification. Kept private." />
            <Field label="Years in business" value={form.yearsInBusiness} onChange={(v) => set('yearsInBusiness', v.replace(/\D/g, '').slice(0, 3))} placeholder="12" inputMode="numeric" error={errors.yearsInBusiness} />
          </SectionCard>
        )}

        {step === 5 && (
          <div style={css('display:flex;flex-direction:column;gap:16px;')}>
            <SectionCard title="Store timing">
              <Row>
                <Field label="Opening time *" value={form.openTime} onChange={(v) => set('openTime', v)} type="time" error={errors.openTime} />
                <Field label="Closing time *" value={form.closeTime} onChange={(v) => set('closeTime', v)} type="time" error={errors.closeTime} />
              </Row>
              <ChipPicker label="Working days *" options={WORKING_DAYS} value={form.workingDays} onChange={(next) => set('workingDays', next)} multiple error={errors.workingDays} />
            </SectionCard>

            <SectionCard title="Dispatch & returns" subtitle="What buyers are promised on every product you list.">
              <FulfilmentCard value={form.fulfilment} onChange={(next) => set('fulfilment', next)} error={errors.fulfilment} />
            </SectionCard>

            {/* Not a choice any more: MangaiMart is prepaid-only, so there is no
                toggle to get wrong. Said out loud rather than left silent —
                "how do I turn on cash on delivery" is the question this
                answers. */}
            <SectionCard title="Payments accepted">
              <div style={css('display:flex;gap:12px;align-items:flex-start;padding:14px;border-radius:14px;background:var(--ag-surface-2);border:1px solid var(--ag-border);')}>
                <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';color:var(--ag-good);")}>verified_user</span>
                <div style={css('font-size:13px;line-height:1.55;color:var(--ag-ink-2);')}>
                  <div style={css('font-weight:800;color:var(--ag-ink);')}>Online payment only</div>
                  Every order is paid in full through Razorpay — card, UPI or netbanking — before it reaches you.
                  MangaiMart does not offer cash on delivery, so you never send stock that has not been paid for.
                </div>
              </div>
            </SectionCard>

            {/* Payout — merged in from the old separate step. MangaiMart settles
                your earnings to this bank account (UPI optional). These details
                stay private: buyers and other sellers can never see them. */}
            <SectionCard title="Payout details" subtitle="Where your earnings are paid. Private — never shown to buyers or other sellers.">
              {/*
                The second factor is asked for here and nowhere else in the seller
                console, and only once there is an account already saved.

                The fraud worth stopping is a stolen password quietly repointing an
                established seller's settlements at somebody else's bank — it is
                silent, and by the time it shows up the money has moved. A seller
                typing their details in for the first time has nothing to redirect
                yet, so gating that would buy no security and would drop an
                authenticator-app QR code into the middle of registration, which is
                exactly how sellers get lost.
              */}
              <MfaStepUp
                reason="You’re changing where your earnings are paid. Verify with your authenticator app or an emailed code before editing these details."
                disabled={!bankOnFile}
              >
              <Field
                label="Account holder name"
                value={form.bankAccountName}
                onChange={(v) => set('bankAccountName', v)}
                placeholder="Lakshmi Priya"
                error={errors.bankAccountName}
                hint="Exactly as printed on your passbook or cheque book."
              />
              <Field
                label="Bank account number"
                value={form.bankAccountNumber}
                onChange={(v) => set('bankAccountNumber', v.replace(/\D/g, '').slice(0, 18))}
                placeholder="123456789012"
                inputMode="numeric"
                error={errors.bankAccountNumber}
                hint="9–18 digits, exactly as printed in your passbook."
              />
              <Field
                label="Re-enter account number"
                value={form.bankAccountNumberConfirm}
                onChange={(v) => set('bankAccountNumberConfirm', v.replace(/\D/g, '').slice(0, 18))}
                placeholder="123456789012"
                inputMode="numeric"
                error={errors.bankAccountNumberConfirm}
                hint="A typo here is the one mistake we cannot catch for you."
              />
              <Field
                label="IFSC code"
                value={form.bankIfsc}
                onChange={(v) => set('bankIfsc', v.toUpperCase().slice(0, 11))}
                placeholder="HDFC0001234"
                error={errors.bankIfsc}
              />
              <IfscStatusLine status={ifscStatus} />
              <Field
                label="UPI ID"
                value={form.upiId}
                onChange={(v) => set('upiId', v.trim().slice(0, 64))}
                placeholder="name@oksbi"
                error={errors.upiId}
                hint="Optional — a UPI ID we can pay to as well as your bank account."
              />
              </MfaStepUp>
            </SectionCard>
          </div>
        )}

        {step === 6 && <ReviewStep form={form} incomplete={incomplete} onEdit={goTo} editMode={editMode} />}

        {step === 6 && !editMode && (
          <div style={css('margin-top:16px;background:var(--ag-surface);border:1px solid var(--ag-surface-3);border-radius:16px;padding:16px 18px;box-shadow:0 16px 38px -30px rgba(107,20,54,.6);')}>
            <ConsentCheckbox checked={sellerConsent} onChange={setSellerConsent} attention={sellerConsentNudge}>
              I have read and agree to the Seller Agreement, <PolicyLinks />, including the {POLICY_TERMS.commissionPct}% platform commission and payout terms.
            </ConsentCheckbox>
          </div>
        )}

        {/* Footer nav ------------------------------------------------------ */}
        <div style={css('display:flex;gap:12px;margin-top:20px;')}>
          {(step === 0 || step > 1 || editMode) && (
            <button
              type="button"
              // Step 1 has no Back during first-time setup: the account above it
              // already exists and cannot be re-entered. On the "confirm your
              // email" screen, Back returns to the account form. In edit mode the
              // button instead leaves the wizard back to the profile hub.
              onClick={() => (step === 0 ? (otpEmail ? setOtpEmail(null) : navigate('/')) : step === 1 ? navigate('/seller/profile') : goTo(step - 1))}
              disabled={busy}
              style={css('height:54px;padding:0 22px;border:1.5px solid var(--ag-border);background:var(--ag-surface);color:var(--ag-crimson);border-radius:15px;font-weight:800;font-size:15px;cursor:pointer;font-family:inherit;')}
            >
              {editMode && step === 1 ? 'Cancel' : 'Back'}
            </button>
          )}
          <button className="agx-con-btn"
            type="button"
            onClick={step === 0 ? (otpEmail ? resendAccountOtp : createAccount) : step === 6 ? (editMode ? saveEdits : submit) : saveAndNext}
            disabled={busy || uploading != null}
            style={css(`flex:1;height:54px;border:none;border-radius:15px;color:#fff;font-weight:800;font-size:16px;cursor:${busy ? 'default' : 'pointer'};opacity:${busy || uploading ? 0.7 : 1};box-shadow:0 14px 30px -14px rgba(214,51,108,.8);display:flex;align-items:center;justify-content:center;gap:8px;font-family:inherit;`)}
          >
            {uploading
              ? 'Uploading image…'
              : busy
                ? step === 0 ? (otpEmail ? 'Sending…' : 'Creating account…') : 'Saving…'
                : step === 0 ? (otpEmail ? 'Resend link' : 'Create account & continue') : step === 6 ? (editMode ? 'Save changes' : 'Submit for verification') : 'Save & continue'}
            {!busy && !uploading && <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:20px;")}>{step === 6 ? (editMode ? 'check' : 'send') : (step === 0 && otpEmail ? 'mail' : 'arrow_forward')}</span>}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Step 7 — a read-only summary with an Edit shortcut per section. */
/**
 * The resolved bank/branch for the IFSC currently typed.
 *
 * Shows a seller the human-readable consequence of the code they entered, which
 * is the only way a wrong-but-well-formed IFSC gets caught before an admin
 * transfers real money to it. Silent while the code is still being typed.
 */
function IfscStatusLine({ status }: { status: IfscStatus }) {
  if (status.kind === 'idle' || status.kind === 'typing') return null;

  const base = 'display:flex;align-items:flex-start;gap:8px;margin-top:-4px;font-size:12px;font-weight:700;line-height:1.45;';

  if (status.kind === 'checking') {
    return <span style={css(`${base}color:var(--ag-muted);`)}>Checking this IFSC…</span>;
  }
  if (status.kind === 'invalid') {
    return (
      <span style={css(`${base}color:var(--ag-danger-text);`)}>
        <span className="material-symbols-rounded" style={css('font-size:15px;')}>error</span>
        No bank branch is registered against this IFSC. Please check it against your passbook.
      </span>
    );
  }
  if (status.kind === 'unavailable') {
    return (
      <span style={css(`${base}color:var(--ag-muted);`)}>
        We couldn’t reach the IFSC directory just now — you can continue. Please check the code against your passbook yourself.
      </span>
    );
  }
  // Says what was matched, not just that something was. The tick sits below all
  // three bank fields, so an unlabelled "verified" reads as "your account is
  // verified" — which it is not: nothing here ever touches the account number.
  return (
    <span style={css(`${base}color:var(--ag-good);`)}>
      <span className="material-symbols-rounded" style={css('font-size:15px;')}>verified</span>
      <span>
        IFSC matched — {status.bank}
        {status.branch ? <><br /><span style={css('font-weight:600;color:var(--ag-muted);')}>{status.branch}{status.city ? `, ${status.city}` : ''}</span></> : null}
        <br />
        <span style={css('font-weight:600;color:var(--ag-muted);')}>
          This confirms the branch only — your account number is not checked here.
        </span>
      </span>
    </span>
  );
}

function ReviewStep({
  form, incomplete, onEdit, editMode,
}: {
  form: Form;
  incomplete: readonly { n: number; title: string }[];
  onEdit: (step: number) => void;
  editMode: boolean;
}) {
  // The account number is echoed back masked: the seller only needs to confirm
  // they typed the right one, and a shoulder-surfed review screen shouldn't
  // hand over a full account number.
  const maskAccount = (n: string) => (n.length > 4 ? `•••• ${n.slice(-4)}` : n);
  const dash = (s: string) => s.trim() || '—';

  const groups: { step: number; title: string; rows: [string, string][] }[] = [
    {
      step: 1, title: 'Boutique information',
      rows: [['Boutique name', dash(form.name)], ['Owner name', dash(form.ownerName)], ['Bio', dash(form.description)]],
    },
    {
      step: 2, title: 'Contact',
      rows: [['Mobile', dash(form.phone)], ['WhatsApp', form.whatsapp.trim() || form.phone || '—'], ['Email', dash(form.email)], ['Instagram', form.instagram.trim() ? `@${form.instagram.replace(/^@/, '')}` : '—']],
    },
    {
      step: 3, title: 'Shop address',
      rows: [['Address', dash(joinAddressParts([form.doorNo, form.addressLine]))], ['Area', dash(form.area)], ['City / district', `${dash(form.city)} · ${dash(form.district)}`], ['State / pincode', `${dash(form.state)} · ${dash(form.pincode)}`], ['Map location', form.mapUrl.trim() ? (form.lat && form.lng ? 'Pinned' : 'Link added') : '—']],
    },
    {
      step: 4, title: 'Business',
      rows: [['Categories', dash(joinCategories(form.categories))], ['GST number', dash(form.gstNumber)], ['Registration', dash(form.businessReg)], ['Years in business', dash(form.yearsInBusiness)]],
    },
    {
      step: 5, title: 'Store settings & payout',
      rows: [
        ['Timing', form.openTime && form.closeTime ? `${form.openTime} – ${form.closeTime}` : '—'],
        ['Working days', form.workingDays.length ? form.workingDays.join(', ') : '—'],
        ['Dispatch', dispatchLabel(shopFulfilment({ dispatchMin: Number(form.fulfilment.dispatchMin), dispatchMax: Number(form.fulfilment.dispatchMax) }))],
        ['Returns', Number(form.fulfilment.returnWindowDays) > 0 ? `${form.fulfilment.returnWindowDays} days` : 'Faults only'],
        ['Payments', 'Online only — paid in full before the order reaches you'],
        ['Account holder', dash(form.bankAccountName)],
        ['Account number', form.bankAccountNumber ? maskAccount(form.bankAccountNumber) : '—'],
        ['IFSC', dash(form.bankIfsc)],
        ['UPI ID', dash(form.upiId)],
      ],
    },
  ];

  return (
    <div style={css('display:flex;flex-direction:column;gap:14px;')}>
      {incomplete.length > 0 && (
        <div style={css('background:var(--ag-surface-2);border:1px solid var(--ag-danger-text);border-radius:16px;padding:14px 16px;display:flex;gap:11px;')}>
          <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';color:var(--ag-danger-text);")}>error</span>
          <div style={css('font-size:13px;color:var(--ag-danger-text);font-weight:600;line-height:1.5;')}>
            {incomplete.length} step{incomplete.length > 1 ? 's are' : ' is'} still incomplete:{' '}
            {incomplete.map((s) => s.title).join(', ')}. Fix {incomplete.length > 1 ? 'them' : 'it'} before submitting.
          </div>
        </div>
      )}

      {groups.map((g) => (
        <div key={g.step} style={css('background:var(--ag-surface);border:1px solid var(--ag-surface-3);border-radius:20px;padding:16px 18px;box-shadow:0 16px 38px -30px rgba(107,20,54,.6);')}>
          <div style={css('display:flex;align-items:center;justify-content:space-between;gap:10px;')}>
            <div style={css("font-weight:700;font-size:17px;")}>{g.title}</div>
            <button
              type="button"
              onClick={() => onEdit(g.step)}
              style={css('border:none;background:none;color:var(--ag-crimson);font-weight:800;font-size:12.5px;cursor:pointer;display:flex;align-items:center;gap:4px;font-family:inherit;')}
            >
              <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:16px;")}>edit</span>Edit
            </button>
          </div>
          <div style={css('margin-top:10px;display:flex;flex-direction:column;gap:8px;')}>
            {g.rows.map(([k, v]) => (
              <div key={k} style={css('display:flex;gap:12px;align-items:baseline;')}>
                <span style={css('flex:none;width:130px;font-size:12px;font-weight:700;color:var(--ag-muted);')}>{k}</span>
                <span style={css('flex:1;min-width:0;font-size:13.5px;font-weight:600;color:var(--ag-ink);word-break:break-word;')}>{v}</span>
              </div>
            ))}
          </div>
        </div>
      ))}

      <div style={css('background:var(--ag-good-bg);border:1px solid #CFE6D9;border-radius:16px;padding:14px 16px;display:flex;gap:11px;')}>
        <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';color:var(--ag-good);")}>verified_user</span>
        <div style={css('font-size:13px;color:var(--ag-good-text);font-weight:600;line-height:1.5;')}>
          {editMode
            ? 'Edit any section above, then Save changes. Your boutique stays live and your listings are unaffected — no re-approval needed.'
            : 'Our team reviews your boutique — usually within 24 hours. You can keep adding products while you wait; they go live to buyers the moment you are approved.'}
        </div>
      </div>
    </div>
  );
}
