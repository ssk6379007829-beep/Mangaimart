import { useEffect, useRef, useState } from 'react';
import { css } from '@/lib/css';
import { Icon } from '@/components/ui/Icon';
import { CONTROL } from './type';

/**
 * The hero's "See how it works" control, on `/sell`.
 *
 * It used to be a GhostCta link to /sell/how-it-works (a text page). Now it opens
 * a video lightbox in place: the seller watches the walkthrough and closes it
 * without leaving the landing page — the pattern a "See how it works" button
 * normally implies.
 *
 * The video is a self-hosted file in /public, served at VIDEO_SRC. Drop the real
 * file there (same convention as /sell-hero.webp) and nothing else changes. The
 * <video> only mounts while the modal is open, so the file is never fetched until
 * someone actually clicks — the landing page's weight is unaffected.
 */

// Self-hosted walkthrough. Put the file at public/sell-how-it-works.mp4.
const VIDEO_SRC = '/sell-how-it-works.mp4';

export function HowItWorksVideo({ onDeep }: { onDeep?: boolean }) {
  const [open, setOpen] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  // Escape closes, and the body does not scroll behind the overlay.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  const close = () => {
    // Stop playback (and its audio) as the modal goes, not a frame later.
    videoRef.current?.pause();
    setOpen(false);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`agx-sell-btn ghost${onDeep ? ' on-ink' : ''}`}
        style={css(CONTROL)}
      >
        <Icon name="play_circle" style={css("font-size:20px;font-variation-settings:'wght' 200;")} />
        See how it works
      </button>

      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="How selling on MangaiMart works"
          onClick={close}
          style={css('position:fixed;inset:0;z-index:1000;background:rgba(14,8,10,.82);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:20px;')}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={css('position:relative;width:100%;max-width:960px;')}
          >
            <button
              type="button"
              onClick={close}
              aria-label="Close video"
              style={css('position:absolute;top:-46px;right:0;width:40px;height:40px;border:none;border-radius:11px;background:rgba(255,255,255,.12);color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;')}
            >
              <Icon name="close" style={css('font-size:22px;')} />
            </button>

            <video
              ref={videoRef}
              src={VIDEO_SRC}
              controls
              autoPlay
              playsInline
              preload="metadata"
              style={css('display:block;width:100%;max-height:82vh;border-radius:16px;background:#000;box-shadow:0 40px 90px -30px rgba(0,0,0,.8);')}
            />
          </div>
        </div>
      )}
    </>
  );
}
