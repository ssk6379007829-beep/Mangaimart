import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { css } from '@/lib/css';
import { imageUrl, QUALITY_DETAIL } from '@/lib/imageUrl';
import { timeAgo } from '@/lib/timeAgo';
import { useAuth } from '@/auth/AuthContext';
import { useAsync } from '@/hooks/useAsync';
import { canReviewProduct, fetchReviews, submitReview, uploadReviewImage, type ReviewRow } from '@/data/reviews';

/**
 * Customer reviews for a product. Reads the real `reviews` table (public via
 * RLS, so anonymous buyers see them) and lets a signed-in buyer write one.
 * Replaces the previous hard-coded review list on the product page.
 */

const TONE_BG = ['#F4D6E2', '#E7D9F0', '#D6E4F0', 'var(--ag-gold-border)', '#D9F0E4', '#F0D9D9'];
const starsFor = (n: number) => '★'.repeat(n) + '☆'.repeat(5 - n);

export function ProductReviews({ productId, boutiqueId }: { productId: string; boutiqueId: string }) {
  const navigate = useNavigate();
  const { session, profile } = useAuth();
  const { data, loading, reload } = useAsync(() => fetchReviews(productId), [productId]);
  const reviews = useMemo<ReviewRow[]>(() => data ?? [], [data]);

  // Has this buyer had this piece delivered? Re-asked when they sign in, so the
  // form appears without a reload.
  const buyerIdForCheck = session?.user?.id ?? null;
  const { data: purchased } = useAsync(
    () => canReviewProduct(buyerIdForCheck, productId),
    [buyerIdForCheck, productId],
  );
  const canReview = purchased === true;

  const [formOpen, setFormOpen] = useState(false);
  const [rating, setRating] = useState(5);
  const [body, setBody] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [images, setImages] = useState<string[]>([]);
  const [uploadingCount, setUploadingCount] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const MAX_REVIEW_IMAGES = 4;

  // Full-screen photo viewer. Tapping a review thumbnail used to open the raw
  // upload (3072×4096) in a new browser tab — on a phone that lands you on a
  // giant image zoomed in with no app chrome. Instead we show it fit-to-screen
  // in an in-app lightbox, with swipe/next between a review's photos.
  const [lightbox, setLightbox] = useState<{ images: string[]; index: number } | null>(null);
  const closeLightbox = () => setLightbox(null);
  const stepLightbox = (dir: number) =>
    setLightbox((lb) => (lb ? { ...lb, index: (lb.index + dir + lb.images.length) % lb.images.length } : lb));

  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeLightbox();
      else if (e.key === 'ArrowRight') stepLightbox(1);
      else if (e.key === 'ArrowLeft') stepLightbox(-1);
    };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [lightbox]);

  const signedIn = !!session;
  const buyerId = session?.user?.id ?? '';
  const myReview = reviews.find((r) => r.buyer_id === buyerId);

  // Real rating summary — the average, count and per-star spread are all derived
  // from the reviews actually on file, so an unreviewed product reads 0/0% rather
  // than a hard-coded distribution.
  const summary = useMemo(() => {
    const count = reviews.length;
    const avg = count ? reviews.reduce((s, r) => s + r.rating, 0) / count : 0;
    const bars = [5, 4, 3, 2, 1].map((stars) => {
      const n = reviews.filter((r) => r.rating === stars).length;
      return { stars, pct: count ? Math.round((n / count) * 100) : 0 };
    });
    return { count, avg, bars };
  }, [reviews]);

  const onWriteClick = () => {
    if (!signedIn) {
      navigate('/auth/signin/buyer');
      return;
    }
    // Pre-fill the form when editing an existing review.
    if (myReview) {
      setRating(myReview.rating);
      setBody(myReview.body);
      setImages(myReview.images ?? []);
    }
    setError(null);
    setFormOpen((v) => !v);
  };

  const onPickImages = async (files: FileList | null) => {
    if (!files || !files.length || !buyerId) return;
    const room = MAX_REVIEW_IMAGES - images.length;
    const picked = [...files].slice(0, room);
    setUploadingCount(picked.length);
    setError(null);
    try {
      const urls = await Promise.all(picked.map((f) => uploadReviewImage(buyerId, f)));
      setImages((prev) => [...prev, ...urls]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not upload photo');
    } finally {
      setUploadingCount(0);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const onSubmit = async () => {
    setSubmitting(true);
    setError(null);
    const result = await submitReview({
      productId,
      boutiqueId,
      buyerId,
      rating,
      body,
      authorName: profile?.full_name ?? null,
      images,
    });
    setSubmitting(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setFormOpen(false);
    setBody('');
    setImages([]);
    reload();
  };

  return (
    <div style={css('display:flex;flex-direction:column;gap:12px;')}>
      {/* Rating summary — real average + spread over the reviews on file. */}
      <div style={css('background:var(--ag-bg);border:1px solid var(--ag-surface-3);border-radius:16px;padding:18px;')}>
        <div style={css('display:flex;align-items:center;gap:18px;')}>
          <div style={css('text-align:center;')}>
            <div style={css("font-family:var(--ag-display);font-weight:700;font-size:44px;line-height:1;color:var(--ag-crimson);")}>
              {summary.count ? summary.avg.toFixed(1) : '—'}
            </div>
            <div style={css('color:var(--ag-star);font-size:15px;letter-spacing:2px;margin-top:4px;')}>
              {summary.count ? starsFor(Math.round(summary.avg)) : '☆☆☆☆☆'}
            </div>
            <div style={css('color:var(--ag-muted);font-size:12px;margin-top:6px;')}>
              {summary.count} review{summary.count === 1 ? '' : 's'}
            </div>
          </div>
          <div style={css('flex:1;display:flex;flex-direction:column;gap:7px;')}>
            {summary.bars.map((r) => (
              <div key={r.stars} style={css('display:flex;align-items:center;gap:9px;')}>
                <span style={css('font-size:11px;font-weight:700;color:var(--ag-muted);width:10px;')}>{r.stars}</span>
                <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:13px;color:var(--ag-star);")}>star</span>
                <span style={css('flex:1;height:7px;border-radius:4px;background:var(--ag-border-soft);overflow:hidden;')}>
                  <span style={css(`display:block;height:100%;width:${r.pct}%;background:linear-gradient(90deg,#D6336C,#B02454);border-radius:4px;`)} />
                </span>
                <span style={css("font-variant-numeric:tabular-nums;font-size:10px;color:var(--ag-muted);width:30px;text-align:right;")}>{r.pct}%</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/*
        Only a buyer who has had this piece delivered can review it — the rule
        is enforced by RLS (migration 0083) and asked here so the page can say
        why rather than offering a form that fails on submit.

        A buyer who already has a review keeps the edit button regardless: the
        check can only be slow or offline, and hiding the way back into their
        own words would be worse than a refusal they will never see.
      */}
      {signedIn && !canReview && !myReview ? (
        <div style={css('display:flex;align-items:flex-start;gap:10px;padding:14px 16px;background:var(--ag-surface-2);border:1px solid var(--ag-border-soft);border-radius:13px;')}>
          <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:19px;color:var(--ag-crimson);flex:none;")}>verified</span>
          <span style={css('font-size:13px;color:var(--ag-ink-2);line-height:1.55;')}>
            Reviews come from buyers who have received the piece. Once your order for it is delivered, you can write one here.
          </span>
        </div>
      ) : (
        <button
          onClick={onWriteClick}
          style={css('height:44px;border:1.5px solid #D6336C;background:var(--ag-surface);color:var(--ag-crimson);border-radius:13px;font-weight:800;font-size:13.5px;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:7px;')}
        >
          <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:19px;")}>rate_review</span>
          {myReview ? 'Edit your review' : signedIn ? 'Write a review' : 'Sign in to write a review'}
        </button>
      )}

      {formOpen && (
        <div style={css('background:var(--ag-bg);border:1px solid var(--ag-surface-3);border-radius:16px;padding:16px 18px;display:flex;flex-direction:column;gap:12px;')}>
          <div style={css('display:flex;align-items:center;gap:8px;')}>
            <span style={css('font-weight:800;font-size:13px;color:var(--ag-ink-2);')}>Your rating</span>
            <div style={css('display:flex;gap:2px;')}>
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  onClick={() => setRating(n)}
                  aria-label={`${n} star${n === 1 ? '' : 's'}`}
                  style={css(`background:none;border:none;cursor:pointer;font-size:22px;line-height:1;padding:0 1px;color:${n <= rating ? 'var(--ag-star)' : '#E0CBD3'};`)}
                >
                  ★
                </button>
              ))}
            </div>
          </div>
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="Share what you loved — fit, fabric, delivery…"
            rows={3}
            style={css("width:100%;box-sizing:border-box;resize:vertical;border:1px solid var(--ag-border);border-radius:12px;padding:10px 12px;font-family:inherit;font-size:13.5px;color:#3A2A30;background:var(--ag-surface);")}
          />
          <div>
            <div style={css('display:flex;flex-wrap:wrap;gap:8px;')}>
              {images.map((src, i) => (
                <div key={src} style={css('position:relative;width:56px;height:56px;border-radius:10px;overflow:hidden;flex:none;')}>
                  <img src={src} alt={`Photo ${i + 1} you attached to this review`} style={css('width:100%;height:100%;object-fit:cover;display:block;')} />
                  <button
                    onClick={() => setImages((prev) => prev.filter((_, j) => j !== i))}
                    aria-label="Remove photo"
                    style={css('position:absolute;top:2px;right:2px;width:18px;height:18px;border:none;border-radius:50%;background:rgba(36,16,25,.72);color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0;')}
                  >
                    <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:13px;")}>close</span>
                  </button>
                </div>
              ))}
              {images.length < MAX_REVIEW_IMAGES && (
                <button
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploadingCount > 0}
                  style={css(`width:56px;height:56px;flex:none;border:1.5px dashed var(--ag-border);border-radius:10px;background:var(--ag-surface);color:var(--ag-muted);cursor:${uploadingCount > 0 ? 'wait' : 'pointer'};display:flex;align-items:center;justify-content:center;`)}
                >
                  <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:22px;")}>{uploadingCount > 0 ? 'hourglass_top' : 'add_a_photo'}</span>
                </button>
              )}
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => onPickImages(e.target.files)}
            />
            <div style={css('color:var(--ag-muted);font-size:11px;margin-top:6px;')}>Add up to {MAX_REVIEW_IMAGES} photos of the piece as delivered.</div>
          </div>
          {error && (
            <div role="alert" style={css('display:flex;align-items:center;gap:6px;color:var(--ag-danger-text);font-size:12.5px;font-weight:700;')}>
              <span aria-hidden="true" translate="no" style={css("font-family:'Material Symbols Outlined';font-size:16px;flex:none;")}>error</span>
              {error}
            </div>
          )}
          <div style={css('display:flex;gap:9px;')}>
            <button
              onClick={onSubmit}
              disabled={submitting || body.trim().length === 0}
              style={css(`flex:1;height:42px;border:none;border-radius:12px;background:linear-gradient(135deg,#D6336C,#B02454);color:#fff;font-weight:800;font-size:13.5px;cursor:${submitting || body.trim().length === 0 ? 'not-allowed' : 'pointer'};opacity:${submitting || body.trim().length === 0 ? '.6' : '1'};`)}
            >
              {submitting ? 'Saving…' : myReview ? 'Update review' : 'Post review'}
            </button>
            <button
              onClick={() => { setFormOpen(false); setImages(myReview?.images ?? []); setError(null); }}
              style={css('height:42px;padding:0 16px;border:1.5px solid var(--ag-border);background:var(--ag-surface);color:var(--ag-muted);border-radius:12px;font-weight:800;font-size:13px;cursor:pointer;')}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {loading && reviews.length === 0 ? (
        <div style={css('color:var(--ag-muted);font-size:13px;padding:8px 2px;')}>Loading reviews…</div>
      ) : reviews.length === 0 ? (
        <div style={css('background:var(--ag-surface);border:1px dashed var(--ag-border);border-radius:16px;padding:22px;text-align:center;color:var(--ag-muted);font-size:13.5px;')}>
          No reviews yet. Be the first to share your experience.
        </div>
      ) : (
        reviews.map((rv) => {
          const name = rv.author_name?.trim() || 'MangaiMart buyer';
          const tone = TONE_BG[Math.abs(name.charCodeAt(0)) % TONE_BG.length];
          return (
            <div key={rv.id} style={css('background:var(--ag-surface);border:1px solid var(--ag-surface-3);border-radius:16px;padding:16px 18px;')}>
              <div style={css('display:flex;align-items:center;gap:12px;')}>
                <div style={css(`width:42px;height:42px;flex:none;border-radius:13px;background:${tone};display:flex;align-items:center;justify-content:center;font-weight:700;font-size:18px;color:rgba(42,26,32,.55);`)}>{name[0].toUpperCase()}</div>
                <div style={css('flex:1;min-width:0;')}>
                  <div style={css('display:flex;align-items:center;gap:7px;flex-wrap:wrap;')}>
                    <span style={css('font-weight:700;font-size:14px;')}>{name}</span>
                    {rv.verified_purchase && (
                      <span style={css('display:inline-flex;align-items:center;gap:3px;background:var(--ag-good-bg);color:var(--ag-good);border-radius:7px;padding:2px 7px;font-size:10px;font-weight:800;')}>
                        <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:12px;")}>verified</span>Verified
                      </span>
                    )}
                    {rv.buyer_id === buyerId && (
                      <span style={css('background:var(--ag-surface-2);color:var(--ag-crimson);border-radius:7px;padding:2px 7px;font-size:10px;font-weight:800;')}>You</span>
                    )}
                  </div>
                  <div style={css('color:var(--ag-muted);font-size:12px;margin-top:2px;')}>{timeAgo(rv.created_at)}</div>
                </div>
                <span style={css('color:var(--ag-gold-text);font-size:13px;letter-spacing:1px;')}>{starsFor(rv.rating)}</span>
              </div>
              {rv.body && <div style={css('color:var(--ag-ink-2);font-size:13.5px;line-height:1.6;margin-top:10px;')}>{rv.body}</div>}
              {rv.images?.length > 0 && (
                <div style={css('display:flex;gap:8px;margin-top:11px;flex-wrap:wrap;')}>
                  {rv.images.map((src, i) => (
                    <button
                      key={src}
                      type="button"
                      onClick={() => setLightbox({ images: rv.images, index: i })}
                      aria-label="View photo full size"
                      style={css('display:block;width:64px;height:64px;padding:0;border:none;border-radius:11px;overflow:hidden;flex:none;cursor:zoom-in;background:var(--ag-surface-2);')}
                    >
                      {/* Opens the in-app viewer (fit-to-screen) rather than the
                          raw upload; only the 64px thumbnail is downscaled. */}
                      <img src={imageUrl(src, 192)} alt="Photo from a buyer's review" width={64} height={64} loading="lazy" decoding="async" style={css('width:100%;height:100%;object-fit:cover;display:block;')} />
                    </button>
                  ))}
                </div>
              )}
              {rv.seller_reply && (
                <div style={css('margin-top:12px;margin-left:14px;padding:12px 14px;background:var(--ag-surface-2);border-left:3px solid #D6336C;border-radius:0 12px 12px 0;')}>
                  <div style={css('display:flex;align-items:center;gap:6px;')}>
                    <span aria-hidden="true" style={css("font-family:'Material Symbols Outlined';font-size:15px;color:var(--ag-crimson);")}>storefront</span>
                    <span style={css('font-weight:800;font-size:12px;color:var(--ag-crimson);')}>Reply from the boutique</span>
                    {rv.seller_reply_at && <span style={css('color:var(--ag-muted);font-size:11px;')}>· {timeAgo(rv.seller_reply_at)}</span>}
                  </div>
                  <div style={css('color:var(--ag-ink-2);font-size:13px;line-height:1.6;margin-top:6px;')}>{rv.seller_reply}</div>
                </div>
              )}
            </div>
          );
        })
      )}

      {lightbox && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Review photo"
          onClick={closeLightbox}
          style={css('position:fixed;inset:0;z-index:90;background:rgba(20,8,14,.88);display:flex;align-items:center;justify-content:center;padding:16px;')}
        >
          <img
            src={imageUrl(lightbox.images[lightbox.index], 1280, QUALITY_DETAIL)}
            alt="Photo from a buyer's review"
            onClick={(e) => e.stopPropagation()}
            style={css('max-width:100%;max-height:100%;width:auto;height:auto;object-fit:contain;border-radius:8px;')}
          />

          <button
            type="button"
            onClick={closeLightbox}
            aria-label="Close"
            style={css("position:absolute;top:calc(env(safe-area-inset-top,0px) + 12px);right:14px;width:40px;height:40px;border:none;border-radius:50%;background:rgba(0,0,0,.5);color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;font-family:'Material Symbols Outlined';font-size:24px;")}
          >
            close
          </button>

          {lightbox.images.length > 1 && (
            <>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); stepLightbox(-1); }}
                aria-label="Previous photo"
                style={css("position:absolute;left:10px;top:50%;transform:translateY(-50%);width:42px;height:42px;border:none;border-radius:50%;background:rgba(0,0,0,.5);color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;font-family:'Material Symbols Outlined';font-size:26px;")}
              >
                chevron_left
              </button>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); stepLightbox(1); }}
                aria-label="Next photo"
                style={css("position:absolute;right:10px;top:50%;transform:translateY(-50%);width:42px;height:42px;border:none;border-radius:50%;background:rgba(0,0,0,.5);color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;font-family:'Material Symbols Outlined';font-size:26px;")}
              >
                chevron_right
              </button>
              <div style={css('position:absolute;bottom:calc(env(safe-area-inset-bottom,0px) + 14px);left:0;right:0;text-align:center;color:#fff;font-size:12px;font-weight:700;letter-spacing:.5px;')}>
                {lightbox.index + 1} / {lightbox.images.length}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
