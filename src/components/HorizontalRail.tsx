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
    <section className="space-y-2">
      <div className="flex items-end justify-between gap-4">
        <div className="min-w-0">
          <h2 className="font-display text-lg sm:text-xl font-semibold tracking-tight text-[#F2FAF6] truncate">
            {title}
          </h2>
          {subtitle && <p className="text-xs sm:text-sm text-[#98B5A8] mt-0.5">{subtitle}</p>}
        </div>

        {onViewAll && (
          <button
            type="button"
            onClick={onViewAll}
            className="text-xs sm:text-sm font-medium text-[#98B5A8] hover:text-madder-400 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
          >
            View All
          </button>
        )}
      </div>

      <div
        className="flex items-start gap-2 sm:gap-3 overflow-x-auto scrollbar-hide pb-1"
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
