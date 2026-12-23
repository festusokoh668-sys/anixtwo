import React, { useCallback, useEffect, useId, useState } from 'react';
import { Download, Star } from 'lucide-react';
import { useOffline } from '../context/OfflineContext';
import type { Anime } from '../types/anime';
import { formatSeasonSummary, getCardBadges } from '../utils/catalogLogic';
import { buildAnimePosterCandidates } from '../utils/animeImageLogic';
import { ANIME_CONTEXT_MENU_EVENT, AnimeContextMenu } from './AnimeContextMenu';

interface AnimePosterCardProps {
  anime: Anime;
  onOpenDetails: (anime: Anime) => void;
  onQuickPlay: (anime: Anime) => void;
  compact?: boolean;
  directWatchOnly?: boolean;
  homepageMode?: boolean;
}

export function AnimePosterCard({
  anime,
  onOpenDetails,
  onQuickPlay,
  compact = false,
  directWatchOnly = false,
  homepageMode = false,
}: AnimePosterCardProps) {
  const posterCandidates = React.useMemo(() => buildAnimePosterCandidates(anime), [anime]);
  const [candidateIdx, setCandidateIdx] = useState(0);
  const [imgError, setImgError] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
  const menuId = useId();

  const imgSrc = posterCandidates[candidateIdx] || '';

  useEffect(() => {
    setCandidateIdx(0);
    setImgError(false);
  }, [anime.id, anime.posterImage, anime.fallbackPosterImage]);

  const { openBatchDownloader } = useOffline();
  const badges = getCardBadges(anime);
  const seasonLabel = formatSeasonSummary(anime);
  const briefGenres = anime.genres.slice(0, 2).join(', ');

  const handleOpen = () => onOpenDetails(anime);
  const handleCloseMenu = useCallback(() => setContextMenu(null), []);

  const handleContextMenu = (e: React.MouseEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    window.dispatchEvent(
      new CustomEvent(ANIME_CONTEXT_MENU_EVENT, { detail: { menuId } })
    );
    setContextMenu({ x: e.clientX, y: e.clientY });
  };

  return (
    <article
      onContextMenu={handleContextMenu}
      className={`group flex flex-col shrink-0 ${
        compact ? 'w-[calc((100%-1rem)/3)] min-w-[92px] sm:w-[152px] lg:w-[172px]' : 'w-full'
      }`}
    >
      <div className="relative aspect-[3/4] w-full rounded-lg overflow-hidden bg-white/[0.03] border border-white/[0.04] transition-all duration-200 lg:group-hover:-translate-y-0.5 lg:group-hover:border-white/[0.14]">
        {!imgError && imgSrc ? (
          <img
            src={imgSrc}
            alt={anime.title}
            referrerPolicy="no-referrer"
            onError={() => {
              if (candidateIdx + 1 < posterCandidates.length) {
                setCandidateIdx((prev) => prev + 1);
              } else {
                setImgError(true);
              }
            }}
            className="w-full h-full object-cover transition-transform duration-300 lg:group-hover:scale-[1.04]"
          />
        ) : (
          <div className="w-full h-full bg-white/[0.04] flex flex-col items-center justify-center p-3 text-center">
            <span className="font-display text-xs sm:text-sm font-semibold text-[#E5E7EB]">{anime.title}</span>
          </div>
        )}

        {/* Click-to-Details Surface */}
        <button
          type="button"
          aria-label={`View details for ${anime.title}`}
          onClick={handleOpen}
          className="absolute inset-0 w-full h-full cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-madder-500"
        />

        {!directWatchOnly && (
          <div className="pointer-events-none absolute top-1.5 inset-x-1.5 sm:top-2.5 sm:inset-x-2.5 flex items-start justify-between gap-1 z-10">
            <div
              className={`items-center gap-x-1.5 gap-y-0.5 min-w-0 flex-1 overflow-hidden ${
                !homepageMode ? 'hidden sm:flex flex-wrap' : 'flex flex-wrap'
              }`}
            >
              {badges.map((badge, idx) => (
                <span
                  key={badge}
                  className={`p-0 bg-transparent border-0 text-[8.5px] sm:text-[10px] font-bold tracking-wider uppercase truncate drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)] ${
                    idx > 0 ? 'hidden sm:inline' : ''
                  } ${
                    badge === 'TRENDING'
                      ? 'text-madder-400'
                      : badge === 'NEW'
                      ? 'text-madder-300'
                      : 'text-slate-100'
                  }`}
                >
                  {badge}
                </span>
              ))}
            </div>

            {!homepageMode && (
              <div className="pointer-events-auto inline-flex items-center gap-1 sm:gap-1.5 shrink-0">
                <button
                  type="button"
                  aria-label={`Download ${anime.title}`}
                  title={`Download ${anime.title} episodes`}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    openBatchDownloader(anime);
                  }}
                  className="inline-flex h-6 w-6 sm:h-7 sm:w-7 items-center justify-center rounded-lg bg-black/45 hover:bg-madder-500 text-[#F2FAF6] hover:text-[#05110C] border border-white/[0.1] hover:border-madder-400 backdrop-blur-sm transition-colors cursor-pointer"
                >
                  <Download className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                </button>
                <span className="inline-flex items-center gap-0.5 sm:gap-1 p-0 bg-transparent border-0 text-[10px] sm:text-[11px] font-mono tabular-nums font-semibold text-amber-300 shrink-0 drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)]">
                  <Star className="w-2.5 h-2.5 sm:w-3 sm:h-3 fill-current" />
                  {anime.communityRating.toFixed(1)}
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Card Footer Metadata */}
      <div className="pt-1.5 sm:pt-2.5 space-y-0.5 sm:space-y-1">
        <button
          type="button"
          onClick={handleOpen}
          className="text-left w-full font-display text-xs sm:text-[14px] font-semibold text-[#F2FAF6] hover:text-madder-300 transition-colors line-clamp-1 cursor-pointer"
        >
          {anime.title}
        </button>
        {!directWatchOnly && (
          <p className="text-[10px] sm:text-xs text-[#98B5A8] font-mono tabular-nums truncate">
            {homepageMode ? (
              <>
                {seasonLabel}
                {briefGenres ? ` · ${briefGenres}` : ''}
              </>
            ) : (
              <>
                {anime.releaseYear} · {anime.type} ·{' '}
                {anime.type === 'Movie' ? 'Film' : `${anime.episodeCount} Eps`} ·{' '}
                {anime.hasDub ? 'Sub & Dub' : 'Sub'}
              </>
            )}
          </p>
        )}
      </div>
      {contextMenu && (
        <AnimeContextMenu
          anime={anime}
          x={contextMenu.x}
          y={contextMenu.y}
          menuId={menuId}
          onClose={handleCloseMenu}
          onOpenDetails={onOpenDetails}
          onQuickPlay={onQuickPlay}
        />
      )}
    </article>
  );
}
