import React from 'react';
import type { Anime } from '../types/anime';
import { AnimePosterCard } from './AnimePosterCard';

interface HorizontalRailProps {
  title: string;
  subtitle?: string;
  items: Anime[];
  onOpenDetails: (anime: Anime) => void;
  onQuickPlay: (anime: Anime) => void;
  onViewAll?: () => void;
  directWatchOnly?: boolean;
  homepageMode?: boolean;
}

export function HorizontalRail({
  title,
  subtitle,
  items,
  onOpenDetails,
  onQuickPlay,
  onViewAll,
  directWatchOnly = false,
  homepageMode = false,
}: HorizontalRailProps) {
  if (items.length === 0) return null;

  return (
    <section className="space-y-3 sm:space-y-4">
      <div className="flex items-end justify-between gap-4">
        <div className="min-w-0">
          <h2 className="font-display text-lg sm:text-2xl font-semibold tracking-tight text-white truncate">
            {title}
          </h2>
          {subtitle && <p className="text-xs sm:text-sm text-slate-400 mt-0.5">{subtitle}</p>}
        </div>

        {onViewAll && (
          <button
            type="button"
            onClick={onViewAll}
            className="text-xs sm:text-sm font-medium text-madder-400 hover:text-madder-300 whitespace-nowrap shrink-0 cursor-pointer"
          >
            View All
          </button>
        )}
      </div>

      <div
        className="flex items-start gap-2.5 sm:gap-4 overflow-x-auto scrollbar-hide pb-2"
      >
        {items.map((anime) => (
          <AnimePosterCard
            key={anime.id}
            anime={anime}
            onOpenDetails={onOpenDetails}
            onQuickPlay={onQuickPlay}
            compact
            directWatchOnly={directWatchOnly}
            homepageMode={homepageMode}
          />
        ))}
      </div>
    </section>
  );
}
