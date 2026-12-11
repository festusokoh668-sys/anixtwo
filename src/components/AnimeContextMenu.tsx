import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BookmarkCheck,
  BookmarkPlus,
  Check,
  Heart,
  Info,
  Play,
  Star,
} from 'lucide-react';
import type { Anime } from '../types/anime';
import { useLibrary } from '../context/LibraryContext';
import { clampContextMenuPosition } from '../utils/playerGestureLogic';

export const ANIME_CONTEXT_MENU_EVENT = 'twintails:anime-context-menu-open';
export const WISH_LIST_COLLECTION_NAME = 'Wish List';

interface AnimeContextMenuProps {
  anime: Anime;
  x: number;
  y: number;
  menuId: string;
  onClose: () => void;
  onOpenDetails: (anime: Anime) => void;
  onQuickPlay: (anime: Anime) => void;
}

export function AnimeContextMenu({
  anime,
  x,
  y,
  menuId,
  onClose,
  onOpenDetails,
  onQuickPlay,
}: AnimeContextMenuProps) {
  const {
    cacheExternalAnime,
    getWatchlistEntry,
    toggleFavorite,
    setWatchlistStatus,
    setWatchlistCollection,
    removeFromWatchlist,
  } = useLibrary();

  const menuRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number }>(() =>
    clampContextMenuPosition({
      x,
      y,
      menuWidth: 232,
      menuHeight: 264,
      viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 1280,
      viewportHeight: typeof window !== 'undefined' ? window.innerHeight : 720,
    })
  );

  useLayoutEffect(() => {
    const el = menuRef.current;
    const width = el?.offsetWidth || 232;
    const height = el?.offsetHeight || 264;
    setPosition(
      clampContextMenuPosition({
        x,
        y,
        menuWidth: width,
        menuHeight: height,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      })
    );
  }, [x, y]);

  useEffect(() => {
    const handlePointerDown = (e: PointerEvent) => {
      if (menuRef.current && menuRef.current.contains(e.target as Node)) return;
      onClose();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    const handleDismiss = () => onClose();
    const handleOtherMenuOpen = (e: Event) => {
      const detail = (e as CustomEvent<{ menuId?: string }>).detail;
      if (detail?.menuId !== menuId) {
        onClose();
      }
    };

    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleDismiss, true);
    window.addEventListener('resize', handleDismiss);
    window.addEventListener(ANIME_CONTEXT_MENU_EVENT, handleOtherMenuOpen);

    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleDismiss, true);
      window.removeEventListener('resize', handleDismiss);
      window.removeEventListener(ANIME_CONTEXT_MENU_EVENT, handleOtherMenuOpen);
    };
  }, [menuId, onClose]);

  const entry = getWatchlistEntry(anime.id);
  const isFavorite = Boolean(entry?.isFavorite);
  const isInWishList =
    (entry?.customCollection || '').trim().toLowerCase() ===
    WISH_LIST_COLLECTION_NAME.toLowerCase();
  const isInWatchlist = Boolean(entry && entry.status === 'watching');

  const handleToggleFavorite = () => {
    cacheExternalAnime(anime);
    void toggleFavorite(anime.id);
    onClose();
  };

  const handleToggleWatchlist = () => {
    cacheExternalAnime(anime);
    if (isInWatchlist) {
      if (!isFavorite && !isInWishList) {
        void removeFromWatchlist(anime.id);
      } else {
        void setWatchlistStatus(anime.id, 'plan_to_watch');
      }
    } else {
      void setWatchlistStatus(anime.id, 'watching');
    }
    onClose();
  };

  const handleToggleWishList = () => {
    cacheExternalAnime(anime);
    if (isInWishList) {
      void setWatchlistCollection(anime.id, '');
    } else {
      void setWatchlistCollection(anime.id, WISH_LIST_COLLECTION_NAME);
    }
    onClose();
  };

  const handleWatchNow = () => {
    cacheExternalAnime(anime);
    onClose();
    onQuickPlay(anime);
  };

  const handleViewDetails = () => {
    cacheExternalAnime(anime);
    onClose();
    onOpenDetails(anime);
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={`Options for ${anime.title}`}
      style={{ left: `${position.left}px`, top: `${position.top}px` }}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-[160] w-[232px] rounded-xl bg-[#0A0F0D]/95 backdrop-blur-md border border-emerald-400/20 shadow-2xl py-1.5 text-slate-100 select-none animate-fade-in"
    >
      {/* Anime Title Header */}
      <div className="px-3 py-2 border-b border-emerald-400/15">
        <p className="font-display text-xs font-semibold text-white truncate">
          {anime.title}
        </p>
        <p className="text-[10px] font-mono tabular-nums text-slate-400 truncate mt-0.5">
          {anime.releaseYear} · {anime.type}
          {anime.type === 'Movie' ? '' : ` · ${anime.episodeCount} Eps`}
        </p>
      </div>

      {/* Primary Library Actions */}
      <div className="py-1">
        <button
          type="button"
          role="menuitem"
          onClick={handleToggleFavorite}
          className="w-full flex items-center justify-between gap-2.5 px-3 py-2 bg-transparent border-0 text-left text-xs font-medium text-slate-100 hover:bg-[#0F3827]/80 transition-colors cursor-pointer"
        >
          <span className="inline-flex items-center gap-2.5 whitespace-nowrap">
            <Heart
              className={`w-3.5 h-3.5 shrink-0 ${
                isFavorite ? 'text-emerald-400 fill-current' : 'text-slate-300'
              }`}
            />
            <span>{isFavorite ? 'Remove Favorite' : 'Favorite'}</span>
          </span>
          {isFavorite && <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
        </button>

        <button
          type="button"
          role="menuitem"
          onClick={handleToggleWatchlist}
          className="w-full flex items-center justify-between gap-2.5 px-3 py-2 bg-transparent border-0 text-left text-xs font-medium text-slate-100 hover:bg-[#0F3827]/80 transition-colors cursor-pointer"
        >
          <span className="inline-flex items-center gap-2.5 whitespace-nowrap">
            {isInWatchlist ? (
              <BookmarkCheck className="w-3.5 h-3.5 text-madder-400 shrink-0" />
            ) : (
              <BookmarkPlus className="w-3.5 h-3.5 text-slate-300 shrink-0" />
            )}
            <span>{isInWatchlist ? 'Remove from Watchlist' : 'Add to Watchlist'}</span>
          </span>
          {isInWatchlist && <Check className="w-3.5 h-3.5 text-madder-400 shrink-0" />}
        </button>

        <button
          type="button"
          role="menuitem"
          onClick={handleToggleWishList}
          className="w-full flex items-center justify-between gap-2.5 px-3 py-2 bg-transparent border-0 text-left text-xs font-medium text-slate-100 hover:bg-[#0F3827]/80 transition-colors cursor-pointer"
        >
          <span className="inline-flex items-center gap-2.5 whitespace-nowrap">
            <Star
              className={`w-3.5 h-3.5 shrink-0 ${
                isInWishList ? 'text-amber-300 fill-current' : 'text-slate-300'
              }`}
            />
            <span>{isInWishList ? 'Remove from Wish List' : 'Add to Wish List'}</span>
          </span>
          {isInWishList && <Check className="w-3.5 h-3.5 text-amber-300 shrink-0" />}
        </button>
      </div>

      {/* Quick Navigation Actions */}
      <div className="border-t border-emerald-400/15 pt-1">
        <button
          type="button"
          role="menuitem"
          onClick={handleWatchNow}
          className="w-full flex items-center gap-2.5 px-3 py-2 bg-transparent border-0 text-left text-xs font-medium text-slate-200 hover:bg-[#0F3827]/80 hover:text-white transition-colors whitespace-nowrap cursor-pointer"
        >
          <Play className="w-3.5 h-3.5 text-madder-400 fill-current shrink-0" />
          <span>Watch Now</span>
        </button>

        <button
          type="button"
          role="menuitem"
          onClick={handleViewDetails}
          className="w-full flex items-center gap-2.5 px-3 py-2 bg-transparent border-0 text-left text-xs font-medium text-slate-200 hover:bg-[#0F3827]/80 hover:text-white transition-colors whitespace-nowrap cursor-pointer"
        >
          <Info className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <span>View Details</span>
        </button>
      </div>
    </div>,
    document.body
  );
}
