import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { isUpdateAvailable } from '@/lib/appUpdate';
import { canRefreshNow, onRevalidate } from '@/lib/liveRefresh';

/** Don't ask the server about deploys more than this often. */
const CHECK_EVERY_MS = 10 * 60_000;

/**
 * Silently moves a long-lived tab onto a new deploy at the user's next page
 * change — no banner, no surprise reload mid-screen.
 *
 * Replaces the old `UpdateNotice` pill. The reasoning: a fresh visit always gets
 * the latest build from the server; the only stale tab is one left open. Rather
 * than nag that tab to refresh, we wait for the moment it is already changing
 * pages — a full navigation the user is expecting anyway — and serve the new
 * bundle then. The swap is invisible: they tapped a link and a page loaded, which
 * is exactly what they asked for.
 *
 * It never acts while the user is mid-task: the check only runs at
 * `canRefreshNow` moments (tab visible, nothing focused, not inside checkout or
 * onboarding — `pauseLiveRefresh`), and the reload is gated on it a second time
 * at the instant of navigation. A tab that never changes route simply updates on
 * the user's next manual reload, or self-heals via the stale-chunk recovery in
 * `appUpdate` if it ever taps a chunk the deploy deleted.
 *
 * Renders nothing.
 */
export function FreshDeployReloader() {
  const location = useLocation();
  // A newer build has been seen live. A ref, not state: nothing renders from it,
  // and we only want to read it at the next navigation.
  const updatePending = useRef(false);
  const lastCheck = useRef(0);
  // The path we were on when we last rendered — so we reload only when the path
  // actually changes, not on a query-string or hash tweak, and not on first mount.
  const lastPath = useRef<string | null>(null);

  // Poll for a new deploy on the shared revalidation schedule, so this rides the
  // same "tab is visible, user isn't typing, no checkout in progress" gate as
  // every other background refresh.
  useEffect(() => {
    const controller = new AbortController();

    const check = () => {
      if (updatePending.current) return;
      if (Date.now() - lastCheck.current < CHECK_EVERY_MS) return;
      lastCheck.current = Date.now();
      void isUpdateAvailable(controller.signal).then((available) => {
        if (available && !controller.signal.aborted) updatePending.current = true;
      });
    };

    // One check shortly after boot catches a tab opened from the background that
    // had been sitting there since before the deploy.
    const initial = setTimeout(check, 15_000);
    const unsubscribe = onRevalidate(check);

    return () => {
      clearTimeout(initial);
      unsubscribe();
      controller.abort();
    };
  }, []);

  // On a real path change, if a newer build is waiting and the moment is safe,
  // let this navigation be a full page load onto the new bundle. React Router has
  // already put the new URL in the bar, so a reload lands on the page the user
  // was navigating to — just served fresh.
  useEffect(() => {
    const prev = lastPath.current;
    lastPath.current = location.pathname;
    if (prev === null) return;                 // first mount — not a navigation
    if (prev === location.pathname) return;    // query/hash only — not a page change
    if (updatePending.current && canRefreshNow()) {
      window.location.reload();
    }
  }, [location.pathname]);

  return null;
}
