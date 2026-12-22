import React, { useState } from 'react';
import { Loader2, Trash2 } from 'lucide-react';
import type { ContinueWatchingItem } from '../utils/catalogLogic';
import { formatRemainingTime } from '../utils/catalogLogic';
import { AnimeBackdropImage } from './AnimeBackdropImage';
import { buildImageProxyFallbackUrl } from '../utils/animeImageLogic';

interface ContinueWatchingRailProps {
  items: ContinueWatchingItem[];
  onResume: (slug: string, episodeId: string) => void;
  onViewAll?: () => void;
  onRemove?: (animeId: string, episodeId: string) => Promise<void> | void;
  onClearAll?: () => Promise<void> | void;
  directWatchOnly?: boolean;
}

export function ContinueWatchingRail({
  items,
  onResume,
  onViewAll,
  onRemove,
  onClearAll,
  directWatchOnly = false,
}: ContinueWatchingRailProps) {
  const [removingAnimeId, setRemovingAnimeId] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);

  if (items.length === 0) return null;

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="font-display text-xl sm:text-2xl font-semibold tracking-tight text-white">
            Continue Watching
          </h2>
        </div>

        <div className="flex items-center gap-3">
          {onClearAll && (
            confirmClearAll ? (
              <div className="flex items-center gap-2">
                <span className="text-xs text-slate-300">Clear all?</span>
                <button
                  type="button"
                  disabled={clearingAll}
                  onClick={async () => {
                    setClearingAll(true);
                    try {
                      await onClearAll();
                      setConfirmClearAll(false);
                    } finally {
                      setClearingAll(false);
                    }
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-red-600 hover:bg-red-500 text-xs font-semibold text-white transition-colors cursor-pointer disabled:opacity-60"
                >
                  {clearingAll ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Trash2 className="w-3 h-3" />
                  )}
                  <span>Confirm</span>
                </button>
                <button
                  type="button"
                  disabled={clearingAll}
                  onClick={() => setConfirmClearAll(false)}
                  className="px-2.5 py-1 rounded bg-white/10 hover:bg-white/20 text-xs font-medium text-slate-200 transition-colors cursor-pointer disabled:opacity-60"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClearAll(true)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-red-400/25 hover:border-red-400/50 hover:bg-red-500/10 text-xs font-medium text-red-300 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                <span>Clear All</span>
              </button>
            )
          )}

          {onViewAll && (
            <button
              type="button"
              onClick={onViewAll}
              className="text-xs sm:text-sm font-medium text-madder-400 hover:text-madder-300 whitespace-nowrap cursor-pointer bg-transparent border-0 p-0"
            >
              View All
            </button>
          )}
        </div>
      </div>

      <div className="flex items-stretch gap-3 sm:gap-4 overflow-x-auto scrollbar-hide pb-2">
        {items.map(({ anime, episode, history, progressPercent }) => {
          const isRemoving = removingAnimeId === anime.id;
          return (
            <article
              key={`${anime.id}-${episode.id}`}
              className="group w-[205px] sm:w-[300px] shrink-0"
            >
              <div className="relative aspect-video rounded-xl bg-[#121B16] overflow-hidden border border-emerald-400/15 group-hover:border-madder-500/55 transition-colors">
                <AnimeBackdropImage
                  anime={anime}
                  extraCandidates={[episode.thumbnail]}
                  alt={`${anime.title} Episode ${episode.episodeNumber}`}
                  disablePortraitLayer
                  className="transition-transform duration-300 group-hover:scale-[1.03]"
                />
                <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent" />

                {!directWatchOnly && (anime.posterImage || anime.fallbackPosterImage) && (
                  <img
                    src={anime.posterImage || anime.fallbackPosterImage || ''}
                    alt=""
                    referrerPolicy="no-referrer"
                    onError={(e) => {
                      const img = e.currentTarget;
                      const triedProxy = img.getAttribute('data-proxy-tried') === '1';
                      const proxied = !triedProxy
                        ? buildImageProxyFallbackUrl(anime.posterImage)
                        : null;
                      if (proxied) {
                        img.setAttribute('data-proxy-tried', '1');
                        img.src = proxied;
                      } else if (
                        anime.fallbackPosterImage &&
                        img.getAttribute('data-fallback-tried') !== '1'
                      ) {
                        img.setAttribute('data-fallback-tried', '1');
                        img.src = anime.fallbackPosterImage;
                      } else {
                        img.style.display = 'none';
                      }
                    }}
                    className="absolute bottom-2.5 left-2.5 w-8 h-11 rounded object-cover border border-white/20 shadow-md"
                  />
                )}

                <button
                  type="button"
                  aria-label={`Resume ${anime.title} Episode ${episode.episodeNumber}`}
                  onClick={() => onResume(anime.slug, episode.id)}
                  className="absolute inset-0 w-full h-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-madder-500"
                />

                {!directWatchOnly && (
                  <span className="pointer-events-none absolute bottom-2 right-2.5 p-0 bg-transparent border-0 text-[11px] font-mono tabular-nums text-slate-100 drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)]">
                    {formatRemainingTime(history.positionSeconds, history.durationSeconds)}
                  </span>
                )}

                {/* Progress Bar */}
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-white/15">
                  <div
                    className="h-full bg-madder-500"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
              </div>

              <div className="pt-2 flex items-start justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onResume(anime.slug, episode.id)}
                  className="min-w-0 text-left flex-1 cursor-pointer p-0 bg-transparent border-0"
                >
                  <p className="font-display text-sm font-semibold text-white hover:text-madder-300 transition-colors truncate">
                    {anime.title}
                  </p>
                  {!directWatchOnly && (
                    <p className="text-xs text-slate-400 truncate mt-0.5">
                      S{episode.seasonNumber} E{episode.episodeNumber} · {episode.title}
                    </p>
                  )}
                </button>
                {onRemove && (
                  <button
                    type="button"
                    aria-label={`Remove ${anime.title} from Continue Watching`}
                    title="Remove from Continue Watching"
                    disabled={isRemoving}
                    onClick={async (e) => {
                      e.stopPropagation();
                      setRemovingAnimeId(anime.id);
                      try {
                        await onRemove(anime.id, episode.id);
                      } finally {
                        setRemovingAnimeId((prev) => (prev === anime.id ? null : prev));
                      }
                    }}
                    className="p-1.5 rounded bg-transparent border-0 text-slate-400 hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
                  >
                    {isRemoving ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="w-3.5 h-3.5" />
                    )}
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
