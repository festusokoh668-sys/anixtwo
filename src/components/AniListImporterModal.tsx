import React, { useState } from 'react';
import { BookOpen, Film, Loader2, Search, Star, X } from 'lucide-react';

export interface AniListMediaResult {
  id: number;
  type: 'ANIME' | 'MANGA';
  title: {
    english?: string;
    romaji?: string;
    native?: string;
  };
  coverImage?: {
    extraLarge?: string;
    large?: string;
  };
  bannerImage?: string;
  description?: string;
  genres?: string[];
  seasonYear?: number;
  startDate?: { year?: number };
  episodes?: number;
  chapters?: number;
  averageScore?: number;
  popularity?: number;
  status?: string;
  studios?: { nodes?: Array<{ name: string }> };
  staff?: {
    edges?: Array<{
      role?: string;
      node?: { name?: { full?: string } };
    }>;
  };
}

interface AniListImporterModalProps {
  open: boolean;
  type: 'ANIME' | 'MANGA';
  onClose: () => void;
  onSelect: (media: AniListMediaResult) => void;
}

export function AniListImporterModal({
  open,
  type,
  onClose,
  onSelect,
}: AniListImporterModalProps) {
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<AniListMediaResult[]>([]);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const q = query.trim();
    if (!q) return;

    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/anilist/search?q=${encodeURIComponent(q)}&type=${type}`
      );
      if (!res.ok) {
        throw new Error('Catalog lookup request failed');
      }
      const data = (await res.json()) as { results?: AniListMediaResult[]; error?: string };
      if (data.error) {
        setError(data.error);
        setResults([]);
      } else {
        setResults(data.results || []);
        if ((data.results || []).length === 0) {
          setError(`No ${type.toLowerCase()} titles found matching "${q}".`);
        }
      }
    } catch {
      setError('Could not reach catalog service.');
    } finally {
      setLoading(false);
    }
  };

  const getStaffName = (media: AniListMediaResult, roleKeyword: string): string => {
    const edges = media.staff?.edges || [];
    const match = edges.find((e) =>
      (e.role || '').toLowerCase().includes(roleKeyword.toLowerCase())
    );
    return match?.node?.name?.full || '';
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#020303]/85 backdrop-blur-md animate-fade-in"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-3xl max-h-[85vh] overflow-hidden flex flex-col bg-[#050706]/95 text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between p-5 border-b border-emerald-400/20">
          <div className="flex items-center gap-2.5">
            <div className="flex items-center justify-center text-madder-400">
              {type === 'ANIME' ? <Film className="w-5 h-5" /> : <BookOpen className="w-5 h-5" />}
            </div>
            <div>
              <h2 className="text-base font-display font-bold text-white flex items-center gap-2">
                <span>Import {type === 'ANIME' ? 'Anime' : 'Manga'} Metadata</span>
                <span className="text-[10px] font-mono font-bold text-emerald-300">
                  Sora Catalog
                </span>
              </h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 bg-transparent border-0 text-slate-300 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Search Input Bar */}
        <div className="p-4 border-b border-emerald-400/15">
          <form onSubmit={handleSearch} className="flex items-center gap-3">
            <div className="relative flex-1">
              <Search className="absolute left-0 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              <input
                type="text"
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Search official ${type.toLowerCase()} by English or Japanese title...`}
                className="w-full pl-6 pr-3 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500 placeholder-slate-400"
              />
            </div>
            <button
              type="submit"
              disabled={loading || !query.trim()}
              className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 disabled:opacity-50 text-xs font-semibold text-madder-400 hover:text-madder-300 transition-colors shrink-0 cursor-pointer"
            >
              {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
              <span>Search</span>
            </button>
          </form>
        </div>

        {/* Results Area */}
        <div className="flex-1 overflow-y-auto p-4 divide-y divide-white/[0.06]">
          {error && (
            <div className="py-4 text-amber-300 text-xs text-center">
              {error}
            </div>
          )}

          {results.length === 0 && !loading && !error && (
            <div className="py-16 text-center text-slate-500 text-xs space-y-2">
              <Search className="w-8 h-8 mx-auto text-slate-600" />
              <p>Type a Japanese or English title above to search the library catalog.</p>
            </div>
          )}

          {results.map((media) => {
            const title = media.title.english || media.title.romaji || 'Untitled';
            const altTitle = media.title.romaji || media.title.native || '';
            const poster = media.coverImage?.extraLarge || media.coverImage?.large || '';
            const year = media.startDate?.year || media.seasonYear || '';
            const studioOrAuthor =
              type === 'ANIME'
                ? media.studios?.nodes?.[0]?.name || ''
                : getStaffName(media, 'Story') || getStaffName(media, 'Art') || '';

            return (
              <div
                key={media.id}
                className="flex flex-col sm:flex-row gap-3.5 py-3.5"
              >
                <img
                  src={poster}
                  alt={title}
                  referrerPolicy="no-referrer"
                  className="w-16 sm:w-20 aspect-[3/4] rounded-lg object-cover bg-black/40 shrink-0"
                />

                <div className="flex-1 min-w-0 space-y-1">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-semibold text-white truncate">{title}</h4>
                      {altTitle && altTitle !== title && (
                        <p className="text-xs text-madder-300 font-serif italic truncate">
                          {altTitle}
                        </p>
                      )}
                    </div>

                    {media.averageScore && (
                      <span className="inline-flex items-center gap-1 text-amber-300 font-mono text-[11px] font-semibold shrink-0">
                        <Star className="w-3 h-3 fill-current" />
                        {(media.averageScore / 10).toFixed(1)}
                      </span>
                    )}
                  </div>

                  <p className="text-[11px] text-slate-400 font-mono">
                    {year && `${year} · `}
                    {studioOrAuthor && `${studioOrAuthor} · `}
                    {type === 'ANIME'
                      ? `${media.episodes || '?'} Episodes`
                      : `${media.chapters || '?'} Chapters`}
                  </p>

                  <p className="text-xs text-slate-300 line-clamp-2 leading-relaxed">
                    {media.description?.replace(/<[^>]+>/g, '') || ''}
                  </p>

                  {media.genres && media.genres.length > 0 && (
                    <div className="flex flex-wrap gap-3 pt-1">
                      {media.genres.slice(0, 4).map((g) => (
                        <span
                          key={g}
                          className="text-[10px] text-slate-400"
                        >
                          {g}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="sm:self-center shrink-0">
                  <button
                    type="button"
                    onClick={() => onSelect(media)}
                    className="p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 transition-colors cursor-pointer"
                  >
                    Import Metadata
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
