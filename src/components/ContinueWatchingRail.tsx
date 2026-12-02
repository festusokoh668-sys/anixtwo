import React from 'react';
import type { ContinueWatchingItem } from '../utils/catalogLogic';
import { formatRemainingTime } from '../utils/catalogLogic';

interface ContinueWatchingRailProps {
  items: ContinueWatchingItem[];
  onResume: (slug: string, episodeId: string) => void;
  onViewAll?: () => void;
  directWatchOnly?: boolean;
}

export function ContinueWatchingRail({
  items,
  onResume,
  onViewAll,
  directWatchOnly = false,
}: ContinueWatchingRailProps) {
  if (items.length === 0) return null;

  return (
    <section className="space-y-4">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h2 className="font-display text-xl sm:text-2xl font-semibold tracking-tight text-white">
            Continue Watching
          </h2>
        </div>

        {onViewAll && (
          <button
            type="button"
            onClick={onViewAll}
            className="text-xs sm:text-sm font-medium text-madder-400 hover:text-madder-300 whitespace-nowrap"
          >
            View All
          </button>
        )}
      </div>

      <div className="flex items-stretch gap-3 sm:gap-4 overflow-x-auto scrollbar-hide pb-2">
        {items.map(({ anime, episode, history, progressPercent }) => (
          <article
            key={`${anime.id}-${episode.id}`}
            className="group w-[205px] sm:w-[300px] shrink-0"
          >
            <div className="relative aspect-video rounded-xl bg-[#0C2E20] overflow-hidden border border-emerald-400/15 group-hover:border-madder-500/55 transition-colors">
              <img
                src={episode.thumbnail || anime.coverImage || anime.posterImage}
                alt={`${anime.title} Episode ${episode.episodeNumber}`}
                referrerPolicy="no-referrer"
                onError={(e) => {
                  const img = e.currentTarget;
                  const fallback = anime.coverImage || anime.posterImage || anime.fallbackPosterImage;
                  if (fallback && img.src !== fallback) {
                    img.src = fallback;
                  } else {
                    img.style.display = 'none';
                  }
                }}
                className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent" />

              {!directWatchOnly && (
                <img
                  src={anime.posterImage || anime.fallbackPosterImage || ''}
                  alt=""
                  referrerPolicy="no-referrer"
                  onError={(e) => {
                    const img = e.currentTarget;
                    if (anime.fallbackPosterImage && img.src !== anime.fallbackPosterImage) {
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

            <div className="pt-2 flex items-center justify-between gap-2">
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
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
