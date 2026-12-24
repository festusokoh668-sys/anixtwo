import React, { useEffect, useMemo, useState } from 'react';
import {
  buildAnimeBackdropCandidates,
  isLikelyPortraitImageUrl,
  isPortraitDimensions,
  type AnimeImageFields,
} from '../utils/animeImageLogic';

interface AnimeBackdropImageProps {
  anime?: AnimeImageFields | null;
  extraCandidates?: Array<string | undefined | null>;
  alt: string;
  className?: string;
  focalAlign?: 'center' | 'right';
  disablePortraitLayer?: boolean;
}

export function AnimeBackdropImage({
  anime,
  extraCandidates,
  alt,
  className = '',
  focalAlign = 'center',
  disablePortraitLayer = false,
}: AnimeBackdropImageProps) {
  const extraKey = Array.isArray(extraCandidates) ? extraCandidates.filter(Boolean).join('|') : '';
  const candidates = useMemo(
    () => buildAnimeBackdropCandidates(anime, extraCandidates),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      anime?.id,
      anime?.slug,
      anime?.coverImage,
      anime?.fallbackCoverImage,
      anime?.posterImage,
      anime?.fallbackPosterImage,
      extraKey,
    ]
  );

  const candidatesKey = candidates.join('|');
  const [candidateIndex, setCandidateIndex] = useState(0);
  const [exhausted, setExhausted] = useState(false);
  const [measuredPortraitByUrl, setMeasuredPortraitByUrl] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setCandidateIndex(0);
    setExhausted(false);
  }, [candidatesKey]);

  const activeSrc = candidates[candidateIndex] || '';
  if (!activeSrc || exhausted) {
    return (
      <div
        aria-hidden="true"
        className={`w-full h-full bg-gradient-to-br from-[#0E261D] via-[#07130F] to-[#040B08] ${className}`}
      />
    );
  }

  const isPortrait =
    Object.prototype.hasOwnProperty.call(measuredPortraitByUrl, activeSrc)
      ? measuredPortraitByUrl[activeSrc]
      : isLikelyPortraitImageUrl(activeSrc);

  const handleLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    const portrait = isPortraitDimensions(img.naturalWidth, img.naturalHeight);
    setMeasuredPortraitByUrl((prev) =>
      prev[activeSrc] === portrait ? prev : { ...prev, [activeSrc]: portrait }
    );
  };

  const handleError = () => {
    if (candidateIndex + 1 < candidates.length) {
      setCandidateIndex((prev) => prev + 1);
    } else {
      setExhausted(true);
    }
  };

  if (disablePortraitLayer || !isPortrait) {
    return (
      <img
        key={activeSrc}
        src={activeSrc}
        alt={alt}
        referrerPolicy="no-referrer"
        onLoad={handleLoad}
        onError={handleError}
        className={`w-full h-full object-cover ${
          isPortrait ? 'object-top' : 'object-center'
        } ${className}`}
      />
    );
  }

  // Two-layer cinematic backdrop for anime that only have portrait poster art (no widescreen banner):
  // fills the widescreen frame with matching blurred atmosphere while keeping the full artwork crisp and uncropped.
  const focalMaskClass =
    focalAlign === 'right'
      ? 'object-contain object-center sm:object-right sm:pr-8 lg:pr-16 [mask-image:linear-gradient(to_right,transparent,black_18%,black_90%,transparent)]'
      : 'object-contain object-center [mask-image:linear-gradient(to_right,transparent,black_15%,black_85%,transparent)]';

  return (
    <div className="relative w-full h-full overflow-hidden">
      <img
        src={activeSrc}
        alt=""
        aria-hidden="true"
        referrerPolicy="no-referrer"
        className="pointer-events-none select-none absolute inset-0 w-full h-full object-cover object-center blur-2xl scale-115 brightness-[0.55] saturate-125"
      />
      <img
        key={activeSrc}
        src={activeSrc}
        alt={alt}
        referrerPolicy="no-referrer"
        onLoad={handleLoad}
        onError={handleError}
        className={`relative w-full h-full ${focalMaskClass} ${className}`}
      />
    </div>
  );
}
