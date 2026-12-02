import React, { useEffect, useState } from 'react';
import { BookOpen, Bookmark, Check, Info, Star } from 'lucide-react';
import type { Manga } from '../types/manga';
import { useManga } from '../context/MangaContext';
import { formatReadCount } from '../utils/mangaLogic';

interface MangaPosterCardProps {
  manga: Manga;
  onOpenDetails: (manga: Manga) => void;
  onQuickRead?: (manga: Manga) => void;
  compact?: boolean;
}

export function MangaPosterCard({
  manga,
  onOpenDetails,
  onQuickRead,
  compact = false,
}: MangaPosterCardProps) {
  const [imgSrc, setImgSrc] = useState(manga.coverImage || manga.fallbackCoverImage || '');
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgSrc(manga.coverImage || manga.fallbackCoverImage || '');
    setImgError(false);
  }, [manga.id, manga.coverImage, manga.fallbackCoverImage]);

  const { getLibraryEntry, setLibraryStatus, removeFromLibrary } = useManga();
  const libEntry = getLibraryEntry(manga.id);
  const inLibrary = Boolean(libEntry);

  const handleToggleLibrary = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (inLibrary) {
      await removeFromLibrary(manga.id);
    } else {
      await setLibraryStatus(manga.id, 'reading', true, false);
    }
  };

  return (
    <article
      className={`group flex flex-col shrink-0 ${
        compact ? 'w-[114px] sm:w-[184px] lg:w-[208px]' : 'w-full'
      }`}
    >
      <div className="relative aspect-[3/4] w-full rounded-xl overflow-hidden bg-[#0C2E20] border border-emerald-400/15 shadow-lg transition-transform duration-200 lg:group-hover:-translate-y-1 lg:group-hover:border-madder-500/40">
        {!imgError && imgSrc ? (
          <img
            src={imgSrc}
            alt={manga.title}
            referrerPolicy="no-referrer"
            onError={() => {
              if (manga.fallbackCoverImage && imgSrc !== manga.fallbackCoverImage) {
                setImgSrc(manga.fallbackCoverImage);
              } else {
                setImgError(true);
              }
            }}
            className="w-full h-full object-cover transition-transform duration-300 lg:group-hover:scale-[1.06]"
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-[#0C2E20] via-[#0C2E20] to-[#082117] flex flex-col items-center justify-center p-4 text-center">
            <span className="font-display text-sm font-semibold text-slate-200">{manga.title}</span>
            <span className="text-xs text-slate-400 mt-1">{manga.author}</span>
          </div>
        )}

        {/* Clickable Backdrop */}
        <button
          type="button"
          aria-label={`View details for ${manga.title}`}
          onClick={() => onOpenDetails(manga)}
          className="absolute inset-0 w-full h-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-madder-500"
        />

        {/* Top Bar Badges */}
        <div className="pointer-events-none absolute top-2 inset-x-2.5 flex items-start justify-between gap-1.5 z-10">
          <div className="flex flex-wrap gap-2">
            <span className="p-0 bg-transparent border-0 text-[10px] font-bold tracking-wider uppercase text-madder-400 drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)]">
              {manga.demographic}
            </span>
            {manga.isTrending && (
              <span className="p-0 bg-transparent border-0 text-[10px] font-bold tracking-wider uppercase text-emerald-400 drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)]">
                HOT
              </span>
            )}
          </div>

          <span className="inline-flex items-center gap-1 p-0 bg-transparent border-0 text-[11px] font-mono tabular-nums font-semibold text-amber-300 shrink-0 drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)]">
            <Star className="w-3 h-3 fill-current" />
            {manga.communityRating.toFixed(1)}
          </span>
        </div>

        {/* Chapter indicator at bottom-left */}
        <div className="pointer-events-none absolute bottom-2 left-2.5 z-10">
          <span className="p-0 bg-transparent border-0 text-[11px] font-mono tabular-nums font-semibold text-slate-100 drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)]">
            Ch. {manga.latestChapterNumber}
          </span>
        </div>

        {/* Touch-Friendly Mobile Quick Action */}
        <div className="lg:hidden pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/85 via-black/35 to-transparent" />
        <div className="lg:hidden absolute bottom-2 right-2.5 flex items-center gap-2 z-20">
          {onQuickRead && (
            <button
              type="button"
              aria-label={`Read ${manga.title}`}
              onClick={(e) => {
                e.stopPropagation();
                onQuickRead(manga);
              }}
              className="inline-flex items-center justify-center gap-1 p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)] cursor-pointer"
            >
              <BookOpen className="w-3 h-3" />
              <span>Read</span>
            </button>
          )}

          <button
            type="button"
            aria-label={inLibrary ? `Remove ${manga.title} from Library` : `Add ${manga.title} to Library`}
            onClick={handleToggleLibrary}
            className="p-0 bg-transparent border-0 text-white inline-flex items-center justify-center drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)] cursor-pointer"
          >
            {inLibrary ? <Check className="w-3.5 h-3.5 text-madder-400" /> : <Bookmark className="w-3.5 h-3.5" />}
          </button>
        </div>

        {/* Desktop Hover Overlay */}
        <div className="hidden lg:flex flex-col justify-end absolute inset-0 bg-gradient-to-t from-[#04140E] via-[#04140E]/90 to-[#04140E]/40 p-3.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity duration-200 z-20 pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-300">
              <span className="text-amber-300 font-semibold inline-flex items-center gap-1">
                <Star className="w-3 h-3 fill-current" />
                {manga.communityRating.toFixed(1)}
              </span>
              <span className="flex items-center gap-1.5">
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    manga.publicationStatus === 'Ongoing' ? 'bg-madder-400' : 'bg-slate-400'
                  }`}
                />
                {manga.publicationStatus}
              </span>
            </div>

            <p className="text-xs text-slate-200 leading-relaxed line-clamp-3">
              {manga.synopsis}
            </p>

            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                aria-label={`Read ${manga.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  if (onQuickRead) onQuickRead(manga);
                  else onOpenDetails(manga);
                }}
                className="flex-1 inline-flex items-center justify-start gap-1.5 p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 transition-colors cursor-pointer"
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>Read</span>
              </button>

              <button
                type="button"
                aria-label={inLibrary ? `Remove from Library` : `Add to Library`}
                title={inLibrary ? 'In Library' : 'Add to Library'}
                onClick={handleToggleLibrary}
                className={`p-0 bg-transparent border-0 inline-flex items-center justify-center transition-colors shrink-0 cursor-pointer ${
                  inLibrary ? 'text-madder-400' : 'text-slate-200 hover:text-white'
                }`}
              >
                {inLibrary ? <Check className="w-4 h-4" /> : <Bookmark className="w-4 h-4" />}
              </button>

              <button
                type="button"
                aria-label={`More details for ${manga.title}`}
                title="More Details"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenDetails(manga);
                }}
                className="p-0 bg-transparent border-0 text-slate-200 hover:text-white inline-flex items-center justify-center transition-colors shrink-0 cursor-pointer"
              >
                <Info className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Card Footer Metadata */}
      <div className="pt-1.5 sm:pt-2.5 space-y-0.5 sm:space-y-1">
        <button
          type="button"
          onClick={() => onOpenDetails(manga)}
          className="text-left w-full font-display text-xs sm:text-[15px] font-semibold text-white hover:text-madder-300 transition-colors line-clamp-1"
        >
          {manga.title}
        </button>
        <div className="flex items-center justify-between text-[10px] sm:text-xs text-slate-400 font-mono tabular-nums">
          <span className="truncate">{manga.author}</span>
          <span className="shrink-0 text-slate-500">{formatReadCount(manga.readCount)} reads</span>
        </div>
      </div>
    </article>
  );
}
