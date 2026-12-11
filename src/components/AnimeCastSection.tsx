import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Mic, RotateCcw, Users } from 'lucide-react';
import {
  fetchAniListCastDirectly,
  type AnimeCastEntry,
  type AnimeCastResponse,
  type VoiceActorPerson,
} from '../utils/animeCastResolver';

interface AnimeCastSectionProps {
  animeTitle: string;
  anilistId?: number;
}

type CastLanguageTab = 'japanese' | 'english';

interface ExpandedCastCard {
  key: string;
  character: AnimeCastEntry['character'];
  roleLabel: string;
  actor: VoiceActorPerson;
}

const INITIAL_VISIBLE_CAST_COUNT = 10;

function PortraitImage({
  src,
  alt,
  fallbackInitials,
  eager = false,
}: {
  src?: string;
  alt: string;
  fallbackInitials: string;
  eager?: boolean;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) {
    return (
      <div
        aria-hidden="true"
        className="w-11 h-14 sm:w-14 sm:h-[74px] rounded-lg bg-[#121B16] border border-emerald-400/20 flex items-center justify-center shrink-0 text-xs font-display font-bold text-emerald-300 select-none"
      >
        {fallbackInitials}
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading={eager ? 'eager' : 'lazy'}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="w-11 h-14 sm:w-14 sm:h-[74px] rounded-lg object-cover object-top bg-[#121B16] border border-emerald-400/15 shrink-0"
    />
  );
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'VA';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
}

export function AnimeCastSection({ animeTitle, anilistId }: AnimeCastSectionProps) {
  const [cast, setCast] = useState<AnimeCastEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [languageTab, setLanguageTab] = useState<CastLanguageTab>('japanese');
  const [showAll, setShowAll] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  const loadCast = useCallback(
    async (signal: AbortSignal) => {
      if (!animeTitle && !anilistId) {
        setCast([]);
        setLoading(false);
        return;
      }

      setLoading(true);
      setError(null);

      const qs = new URLSearchParams();
      if (anilistId && Number.isInteger(anilistId) && anilistId > 0) {
        qs.set('anilistId', String(anilistId));
      }
      if (animeTitle) {
        qs.set('title', animeTitle);
      }

      let rows: AnimeCastEntry[] = [];

      try {
        const res = await fetch(`/api/anime/cast?${qs.toString()}`, { signal });
        const contentType = res.headers.get('content-type') || '';
        if (res.ok && contentType.includes('application/json')) {
          const data = (await res.json()) as AnimeCastResponse;
          if (Array.isArray(data?.cast)) {
            rows = data.cast;
          }
        }
      } catch {
        // Fall through to direct CORS AniList lookup below
      }

      if (signal.aborted) return;

      // Direct client AniList GraphQL fallback ensures all Voice Cast credits load on mobile PWA & serverless hosts
      if (rows.length === 0) {
        try {
          rows = await fetchAniListCastDirectly({
            title: animeTitle,
            anilistId: anilistId && Number.isInteger(anilistId) && anilistId > 0 ? anilistId : undefined,
          });
        } catch (fallbackErr) {
          if (signal.aborted) return;
          setError(
            fallbackErr instanceof Error
              ? fallbackErr.message
              : 'Unable to load voice cast right now.'
          );
          setCast([]);
          setLoading(false);
          return;
        }
      }

      if (signal.aborted) return;

      setCast(rows);
      const hasJp = rows.some(
        (entry) => Boolean(entry.japaneseActor) || (entry.japaneseActors?.length ?? 0) > 0
      );
      const hasEn = rows.some(
        (entry) => Boolean(entry.englishActor) || (entry.englishActors?.length ?? 0) > 0
      );
      if (!hasJp && hasEn) {
        setLanguageTab('english');
      }
      setLoading(false);
    },
    [animeTitle, anilistId]
  );

  useEffect(() => {
    setShowAll(false);
    setLanguageTab('japanese');
    const controller = new AbortController();
    void loadCast(controller.signal);
    return () => controller.abort();
  }, [loadCast, retryCount]);

  const hasJapanese = useMemo(
    () =>
      cast.some(
        (entry) => Boolean(entry.japaneseActor) || (entry.japaneseActors?.length ?? 0) > 0
      ),
    [cast]
  );
  const hasEnglish = useMemo(
    () =>
      cast.some(
        (entry) => Boolean(entry.englishActor) || (entry.englishActors?.length ?? 0) > 0
      ),
    [cast]
  );

  // Expand every character's old & new voice actors for the selected language (skip no one)
  const allCastCards = useMemo<ExpandedCastCard[]>(() => {
    const cards: ExpandedCastCard[] = [];
    for (const entry of cast) {
      const jpList =
        entry.japaneseActors && entry.japaneseActors.length > 0
          ? entry.japaneseActors
          : entry.japaneseActor
            ? [entry.japaneseActor]
            : [];
      const enList =
        entry.englishActors && entry.englishActors.length > 0
          ? entry.englishActors
          : entry.englishActor
            ? [entry.englishActor]
            : [];

      const activeActors =
        languageTab === 'english'
          ? enList.length > 0
            ? enList
            : jpList
          : jpList.length > 0
            ? jpList
            : enList;

      for (const actor of activeActors) {
        cards.push({
          key: `${entry.character.id}-${actor.id}-${actor.language}`,
          character: entry.character,
          roleLabel: entry.roleLabel,
          actor,
        });
      }
    }
    return cards;
  }, [cast, languageTab]);

  const visibleCast = useMemo(
    () => (showAll ? allCastCards : allCastCards.slice(0, INITIAL_VISIBLE_CAST_COUNT)),
    [allCastCards, showAll]
  );

  const remainingCount = Math.max(0, allCastCards.length - INITIAL_VISIBLE_CAST_COUNT);

  return (
    <section
      aria-labelledby="voice-actors-heading"
      data-testid="anime-cast-section"
      className="pt-8 pb-4 border-t border-emerald-400/15 space-y-5"
    >
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-2 text-xs font-mono uppercase tracking-wider text-emerald-400 mb-1">
            <Mic className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Voice Actors &amp; Characters</span>
          </div>
          <h2
            id="voice-actors-heading"
            className="font-display text-2xl sm:text-3xl font-bold text-white"
          >
            Voice Cast
          </h2>
          <p className="text-sm text-slate-400 mt-1">
            Verified voice actors and the exact characters they voiced in {animeTitle}
            {!loading && allCastCards.length > 0
              ? ` · ${visibleCast.length} of ${allCastCards.length} actors shown`
              : ''}
          </p>
        </div>

        {!loading && (hasJapanese || hasEnglish) && (
          <div
            role="group"
            aria-label="Voice cast language"
            className="grid grid-cols-2 sm:inline-flex items-center rounded-lg border border-emerald-400/20 bg-[#0A0F0D] p-1 w-full sm:w-auto"
          >
            <button
              type="button"
              disabled={!hasJapanese}
              onClick={() => setLanguageTab('japanese')}
              className={`min-h-[38px] px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                languageTab === 'japanese'
                  ? 'bg-madder-600 text-white shadow-sm'
                  : 'text-slate-300 hover:text-white bg-transparent'
              }`}
            >
              Japanese Cast
            </button>
            <button
              type="button"
              disabled={!hasEnglish}
              onClick={() => setLanguageTab('english')}
              className={`min-h-[38px] px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                languageTab === 'english'
                  ? 'bg-madder-600 text-white shadow-sm'
                  : 'text-slate-300 hover:text-white bg-transparent'
              }`}
            >
              English Cast
            </button>
          </div>
        )}
      </div>

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="h-[88px] rounded-xl border border-emerald-400/15 bg-[#0A0F0D]/80 animate-pulse"
            />
          ))}
        </div>
      ) : error || allCastCards.length === 0 ? (
        <div className="rounded-xl border border-emerald-400/15 bg-[#0A0F0D]/80 px-4 py-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="text-xs sm:text-sm text-slate-400">
            {error
              ? 'Unable to load voice cast credits from AniList right now.'
              : `No voice cast credits found for ${animeTitle} yet.`}
          </p>
          <button
            type="button"
            onClick={() => setRetryCount((n) => n + 1)}
            className="inline-flex items-center gap-1.5 self-start sm:self-auto px-3 py-1.5 rounded-lg border border-emerald-400/25 bg-[#121B16] hover:bg-[#18251E] text-xs font-semibold text-emerald-200 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Retry Cast</span>
          </button>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 sm:gap-3.5">
            {visibleCast.map((item, idx) => (
              <article
                key={item.key}
                data-testid="cast-credit-card"
                className="flex items-center justify-between gap-2 sm:gap-3 rounded-xl border border-emerald-400/15 bg-[#0A0F0D]/95 hover:border-emerald-400/35 px-2.5 sm:px-3.5 py-2.5 transition-colors"
              >
                {/* Left: Real Voice Actor */}
                <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
                  <PortraitImage
                    src={item.actor.image}
                    alt={item.actor.name}
                    fallbackInitials={getInitials(item.actor.name)}
                    eager={idx < INITIAL_VISIBLE_CAST_COUNT}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="font-display text-[12.5px] sm:text-sm font-semibold text-white leading-tight line-clamp-2">
                      {item.actor.name}
                    </p>
                    {item.actor.nativeName && (
                      <p className="text-[10px] sm:text-[11px] text-slate-400 truncate mt-0.5">
                        {item.actor.nativeName}
                      </p>
                    )}
                    <p className="text-[10px] sm:text-[11px] font-mono text-emerald-400/90 mt-1 truncate">
                      {item.actor.language} VA
                    </p>
                  </div>
                </div>

                {/* Right: Character They Voiced */}
                <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1 justify-end text-right">
                  <div className="min-w-0 flex-1">
                    <p className="text-[9.5px] sm:text-[10px] font-mono uppercase tracking-wider text-emerald-400/80 truncate">
                      Voiced
                    </p>
                    <p className="text-[12px] sm:text-sm font-semibold text-slate-100 leading-tight line-clamp-2">
                      {item.character.name}
                    </p>
                    <p className="text-[10px] sm:text-[11px] text-slate-400 mt-0.5 truncate">
                      {item.roleLabel}
                    </p>
                  </div>
                  <PortraitImage
                    src={item.character.image}
                    alt={item.character.name}
                    fallbackInitials={getInitials(item.character.name)}
                    eager={idx < INITIAL_VISIBLE_CAST_COUNT}
                  />
                </div>
              </article>
            ))}
          </div>

          {remainingCount > 0 && (
            <div className="flex justify-center pt-1">
              <button
                type="button"
                data-testid="cast-view-all-btn"
                onClick={() => setShowAll((prev) => !prev)}
                className="inline-flex items-center gap-2 min-h-[42px] px-5 py-2 rounded-lg border border-emerald-400/30 bg-[#0A0F0D] hover:bg-[#121B16] text-xs sm:text-sm font-semibold text-emerald-200 hover:text-white transition-colors cursor-pointer"
              >
                <Users className="w-4 h-4 text-emerald-400" aria-hidden="true" />
                <span>
                  {showAll
                    ? 'Show Fewer Voice Actors'
                    : `View Remaining ${remainingCount} Voice Actors (${allCastCards.length} Total)`}
                </span>
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
