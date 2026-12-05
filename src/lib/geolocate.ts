/**
 * Resolve a human-readable location label for the current visitor, best-first:
 *
 *   1. Browser GPS (navigator.geolocation) → reverse-geocoded to the actual
 *      *area* (locality/neighbourhood), e.g. "T. Nagar, Chennai, Tamil Nadu, IN".
 *      This is the only source accurate to where the user really is. It asks the
 *      visitor for permission; if they allow it we get a real area.
 *   2. IP fallback (/api/geo) — region-level and often the wrong city, used only
 *      when GPS is unavailable, denied, or times out.
 *
 * Everything is best-effort; a total failure resolves to '' (location unknown).
 */

const GPS_TIMEOUT_MS = 9000;
const GEOCODE_TIMEOUT_MS = 4000;

/** Promisified getCurrentPosition — resolves null instead of throwing. */
function currentPosition(): Promise<GeolocationPosition | null> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) return Promise.resolve(null);
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve(pos),
      () => resolve(null), // denied / unavailable / timeout
      { enableHighAccuracy: false, timeout: GPS_TIMEOUT_MS, maximumAge: 10 * 60_000 },
    );
  });
}

function dedupeLabel(parts: (string | undefined | null)[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of parts) {
    const v = (raw ?? '').trim();
    if (!v) continue;
    const key = v.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  return out.join(', ');
}

/** Where a set of coordinates actually is, as the geocoder describes it. */
export type PlaceAtCoords = {
  /** The road / street line, when the geocoder resolves one, e.g.
   *  "Gandhi Street, Gandhipuram". Empty when it only knows the area. */
  street: string;
  /** Neighbourhood / area, e.g. "Gandhipuram". */
  locality: string;
  /** Town or city, e.g. "Coimbatore". */
  city: string;
  /** State, e.g. "Tamil Nadu". */
  state: string;
  /** Pincode at that point, when the geocoder knows one. */
  postcode: string;
  /** ISO country code, e.g. "IN". */
  countryCode: string;
};

/**
 * Reverse-geocode coordinates via BigDataCloud's free client endpoint (no key,
 * HTTPS, generous client-side use). Null on any failure — callers must treat
 * "we could not check" as different from "the check failed".
 *
 * NOTE: BigDataCloud's free client endpoint has no road name and routinely
 * returns an EMPTY postcode for Indian locations — so the buyer address form uses
 * `describeCoordsForAddress` below, which tries OpenStreetMap first (road + PIN)
 * and only falls back to this. This one still powers the coarse location banner.
 */
export async function describeCoords(lat: number, lon: number): Promise<PlaceAtCoords | null> {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), GEOCODE_TIMEOUT_MS);
  try {
    const url =
      `https://api.bigdatacloud.net/data/reverse-geocode-client` +
      `?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}&localityLanguage=en`;
    const res = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const d = await res.json();
    return {
      street: '',
      locality: String(d?.locality ?? '').trim(),
      city: String(d?.city ?? '').trim(),
      state: String(d?.principalSubdivision ?? '').trim(),
      postcode: String(d?.postcode ?? '').trim(),
      countryCode: String(d?.countryCode ?? '').trim().toUpperCase(),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/**
 * Reverse-geocode via OpenStreetMap's Nominatim, which — unlike BigDataCloud's
 * free client endpoint — resolves an Indian road name AND a pincode, the two
 * fields the buyer address form most needs. No key; CORS-open; the browser sends
 * a Referer that satisfies Nominatim's light-use policy. Null on any failure, so
 * the caller can fall back. Only coordinates are sent — never any buyer identity.
 */
async function describeCoordsOSM(lat: number, lon: number): Promise<PlaceAtCoords | null> {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), GEOCODE_TIMEOUT_MS);
  try {
    const url =
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&zoom=18` +
      `&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}&accept-language=en`;
    const res = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const d = await res.json();
    const a = d?.address;
    if (!a || typeof a !== 'object') return null;
    const s = (v: unknown) => String(v ?? '').trim();
    const city = s(a.city) || s(a.town) || s(a.village) || s(a.municipality) || s(a.county) || s(a.state_district);
    // A FULL area line, not a single word: the road plus the real area levels OSM
    // knows (neighbourhood, suburb, quarter, residential), deduped — with the city
    // dropped (it has its own field) and administrative bodies ("… City
    // Corporation", a taluk) filtered out. So "Kogilu" becomes "Yelahanka Lake
    // Trail, Venkatala" — enough for a courier, the buyer adds the door number.
    const isAdmin = (p: string) => /\b(corporation|municipal|municipality|taluk|taluka|tehsil|district|zone|ward no)\b/i.test(p);
    const street = dedupeLabel(
      [s(a.road), s(a.neighbourhood), s(a.suburb), s(a.quarter), s(a.residential)]
        .filter((p) => p && p.toLowerCase() !== city.toLowerCase() && !isAdmin(p)),
    );
    return {
      street,
      locality: s(a.neighbourhood) || s(a.suburb) || s(a.quarter) || s(a.residential) || s(a.village),
      city,
      state: s(a.state),
      postcode: s(a.postcode),
      countryCode: s(a.country_code).toUpperCase(),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/**
 * The reverse-geocode the buyer ADDRESS form uses: OpenStreetMap first (road +
 * PIN), BigDataCloud as a fallback, and the two merged so a field one source
 * leaves blank is filled from the other. Null only when both fail.
 */
export async function describeCoordsForAddress(lat: number, lon: number): Promise<PlaceAtCoords | null> {
  const osm = await describeCoordsOSM(lat, lon);
  // If OSM gave us the hard-to-get fields (a PIN and a street), that's enough.
  if (osm && osm.postcode && osm.street) return osm;
  const bdc = await describeCoords(lat, lon);
  if (!osm && !bdc) return null;
  // Merge: prefer OSM's value for each field, fall back to BigDataCloud's.
  return {
    street: osm?.street || bdc?.street || '',
    locality: osm?.locality || bdc?.locality || '',
    city: osm?.city || bdc?.city || '',
    state: osm?.state || bdc?.state || '',
    postcode: osm?.postcode || bdc?.postcode || '',
    countryCode: osm?.countryCode || bdc?.countryCode || '',
  };
}

/**
 * Why a "use my current location" attempt did not produce an address. Each maps
 * to a different, actionable message — "turn on permission" is useless advice when
 * the real problem was a flaky geocoder, and vice versa.
 */
export type LocateFailure =
  | 'unsupported' // the browser has no geolocation API at all
  | 'insecure'    // not a secure context (http on a non-localhost origin)
  | 'denied'      // the buyer (or a browser/OS policy) blocked location
  | 'unavailable' // the device could not get a fix
  | 'timeout'     // the fix did not arrive in time
  | 'geocode';    // got coordinates, but reverse-geocoding them failed

export type LocateResult =
  | { ok: true; place: PlaceAtCoords }
  | { ok: false; reason: LocateFailure };

/**
 * "Use my current location" for the buyer address form: ask the browser for GPS,
 * then describe where that is as structured fields the form can pre-fill (area,
 * city, state, pincode). Never throws — it returns a tagged result so the caller
 * can tell the buyer the ONE thing that will actually help (allow permission vs.
 * just type it in). Unlike the seller shop-pin this is right to offer here: the
 * buyer confirms and edits every field before saving, so a coarse Wi-Fi fix that
 * lands a street off is corrected, not silently stored.
 */
export async function locateBuyerAddress(): Promise<LocateResult> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) return { ok: false, reason: 'unsupported' };
  // Browsers expose geolocation only on a secure context; plain http on a LAN IP
  // fails without ever prompting. localhost counts as secure, so dev still works.
  if (typeof window !== 'undefined' && window.isSecureContext === false) return { ok: false, reason: 'insecure' };

  const outcome = await new Promise<GeolocationPosition | GeolocationPositionError>((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (p) => resolve(p),
      (err) => resolve(err),
      // High accuracy for a street-level fix on a phone; a generous timeout so a
      // cold GPS start isn't cut off, and a short cache so a repeat tap is instant.
      { enableHighAccuracy: true, timeout: GPS_TIMEOUT_MS, maximumAge: 5 * 60_000 },
    );
  });

  if (!('coords' in outcome)) {
    // GeolocationPositionError codes: 1 PERMISSION_DENIED, 2 POSITION_UNAVAILABLE, 3 TIMEOUT.
    const code = outcome.code;
    return { ok: false, reason: code === 1 ? 'denied' : code === 3 ? 'timeout' : 'unavailable' };
  }

  const place = await describeCoordsForAddress(outcome.coords.latitude, outcome.coords.longitude);
  return place ? { ok: true, place } : { ok: false, reason: 'geocode' };
}

/** The same thing as a display label, for the visitor-location banner. */
async function reverseGeocode(lat: number, lon: number): Promise<string> {
  const p = await describeCoords(lat, lon);
  return p ? dedupeLabel([p.locality, p.city, p.state, p.countryCode]) : '';
}

/** IP-based fallback via our own serverless endpoint. */
async function ipLocation(): Promise<string> {
  try {
    const res = await fetch('/api/geo');
    if (!res.ok) return '';
    const d = await res.json();
    return typeof d?.label === 'string' ? d.label : '';
  } catch {
    return '';
  }
}

/**
 * Best available location label. Tries GPS first (real area), then IP.
 * Never rejects — returns '' when nothing could be resolved.
 */
export async function resolveLocation(): Promise<string> {
  const pos = await currentPosition();
  if (pos) {
    const area = await reverseGeocode(pos.coords.latitude, pos.coords.longitude);
    if (area) return area;
  }
  return ipLocation();
}

/* ───────────────────────────────────────────────────────────────────────────
 * Pinning a shop on the map
 *
 * The seller wizard asks for the boutique's exact location as a pasted Google
 * Maps link (Maps → Share → Copy link) — the one form of it a shop owner can
 * reliably produce. These helpers read coordinates back out of such a link when
 * it happens to carry them, and say whether it is a Maps link at all.
 *
 * There is deliberately no "use my current location" here any more. Reading the
 * device position looked like the strongest option and was the weakest: a laptop
 * answers from Wi-Fi, accurate to kilometres, and the result is indistinguishable
 * from a GPS fix — which is how a shop in Oddanchatram came to be pinned in
 * Chennai and saved without complaint. A link the seller chose in Maps, looking
 * at their own shopfront, is a deliberate act rather than a guess.
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Whether this looks like a Google Maps link the app can hand to a buyer.
 *
 * Deliberately permissive about the path — Maps hands out at least five shapes
 * (`maps.app.goo.gl/…`, `goo.gl/maps/…`, `google.com/maps/place/…`, `?q=`,
 * `@lat,lng,17z`) and a validator that only accepted one of them would reject
 * the link most sellers actually have. The host is what is checked.
 */
export function isMapsLink(raw: string): boolean {
  const v = (raw ?? '').trim();
  if (!v) return false;
  try {
    const u = new URL(v.startsWith('http') ? v : `https://${v}`);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    return (
      host === 'goo.gl' ||
      host === 'maps.app.goo.gl' ||
      host === 'maps.google.com' ||
      host.endsWith('google.com') ||
      host.endsWith('google.co.in')
    );
  } catch {
    return false;
  }
}

/**
 * Coordinates out of a Maps URL, when it carries them (`?q=`, `@lat,lng`,
 * `!3dlat!4dlng`), or a bare "lat, lng" pair the seller pasted on its own.
 * A shortened `maps.app.goo.gl` link or a Plus Code does not carry readable
 * coordinates, and returns null — which is why the coordinates are stored
 * alongside the link rather than derived from it.
 */
export function parseMapCoords(raw: string): { lat: number; lng: number } | null {
  const v = (raw ?? '').trim();
  if (!v) return null;
  const pair =
    v.match(/[?&]q=(-?\d+\.\d+),\s*(-?\d+\.\d+)/) ??
    v.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/) ??
    v.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/) ??
    // A plain pair on its own — "11.0168, 76.9558" — pasted straight from the
    // Maps long-press readout. Anchored so it can't pull two numbers out of the
    // middle of an unrelated URL.
    v.match(/^(-?\d{1,3}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)$/);
  if (!pair) return null;
  const lat = Number(pair[1]);
  const lng = Number(pair[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

/**
 * An Open Location Code ("Plus Code"), the short shareable form Google Maps
 * offers for places without a street address — e.g. `7JWV+8R` or
 * `7JWV+8R Coimbatore`. We accept it as a location value and store it as typed;
 * Google resolves it when opened. The full code is 8 characters + '+' + at least
 * one; the short form drops the area prefix and is paired with a place name.
 */
export function isPlusCode(raw: string): boolean {
  const v = (raw ?? '').trim();
  if (!v) return false;
  // The code itself: 2–8 of the base-20 alphabet, a '+', then 0–3 more. A short
  // code may be followed by a locality ("7JWV+8R Coimbatore").
  return /^[23456789CFGHJMPQRVWX]{2,8}\+[23456789CFGHJMPQRVWX]{0,3}(\s+.+)?$/i.test(v);
}

/**
 * Whether a pasted value is an acceptable shop location — broader than a Google
 * Maps link alone. The field now takes any of:
 *   • a Maps / maps-provider share link (Google, Apple, OSM, Bing …),
 *   • a bare `lat, lng` coordinate pair,
 *   • a Plus Code.
 * Anything that is a usable location is let through; only empty or plainly-
 * wrong text (a shop name, a phone number) is rejected.
 */
export function isLocationInput(raw: string): boolean {
  const v = (raw ?? '').trim();
  if (!v) return false;
  if (parseMapCoords(v)) return true;
  if (isPlusCode(v)) return true;
  if (isMapsLink(v)) return true;
  // Any other http(s) link to a mapping service — be permissive about the host
  // rather than maintaining a closed list the seller's provider might miss.
  try {
    const u = new URL(v.startsWith('http') ? v : `https://${v}`);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    return /(^|\.)(map|maps|osm|openstreetmap|geo|here|tomtom|mapbox|bing|apple|ozmaps|waze)/.test(host)
      || host.endsWith('goo.gl') || host.endsWith('onelink.me') || host.includes('map');
  } catch {
    return false;
  }
}

/**
 * The best openable URL for a stored location value. A link opens as-is; a bare
 * coordinate pair or a Plus Code is wrapped in a Google Maps search so the seller
 * (and later a buyer) can still tap through to it.
 */
export function mapsOpenUrl(raw: string): string | null {
  const v = (raw ?? '').trim();
  if (!v) return null;
  if (isMapsLink(v)) return v.startsWith('http') ? v : `https://${v}`;
  try {
    const u = new URL(v.startsWith('http') ? v : `https://${v}`);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.toString();
  } catch { /* not a URL — fall through to a search */ }
  if (parseMapCoords(v) || isPlusCode(v)) {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(v)}`;
  }
  return null;
}
