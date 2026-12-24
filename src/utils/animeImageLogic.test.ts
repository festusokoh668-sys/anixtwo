import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAnimeBackdropCandidates,
  buildAnimePosterCandidates,
  buildImageProxyFallbackUrl,
  isLikelyPortraitImageUrl,
  isLocalAiAssetUrl,
  isPortraitDimensions,
  LOCAL_HERO_BACKDROPS,
  LOCAL_POSTER_FALLBACKS,
  pickNonAiImageUrl,
  sanitizeRealImageUrl,
} from './animeImageLogic';
import { ANIME_CATALOGUE } from '../data/animeCatalog';
import { MANGA_CATALOGUE } from '../data/mangaCatalog';
import { INITIAL_NOVEL_CATALOG } from '../data/novelCatalog';

test('every anime in ANIME_CATALOGUE uses real HTTPS images and zero AI hero/poster fallbacks', () => {
  for (const anime of ANIME_CATALOGUE) {
    assert.ok(anime.coverImage.startsWith('https://'), `${anime.title} should have valid HTTPS coverImage`);
    assert.ok(anime.posterImage.startsWith('https://'), `${anime.title} should have valid HTTPS posterImage`);
    assert.equal(isLocalAiAssetUrl(anime.coverImage), false, `${anime.title} coverImage cannot be AI asset`);
    assert.equal(isLocalAiAssetUrl(anime.posterImage), false, `${anime.title} posterImage cannot be AI asset`);
    assert.equal(
      isLocalAiAssetUrl(anime.fallbackCoverImage),
      false,
      `${anime.title} fallbackCoverImage cannot be AI asset`
    );
    assert.equal(
      isLocalAiAssetUrl(anime.fallbackPosterImage),
      false,
      `${anime.title} fallbackPosterImage cannot be AI asset`
    );
    for (const season of anime.seasons) {
      for (const ep of season.episodes) {
        assert.ok(ep.thumbnail.startsWith('https://'), `${anime.title} ${ep.id} should have HTTPS thumbnail`);
        assert.equal(
          isLocalAiAssetUrl(ep.thumbnail),
          false,
          `${anime.title} ${ep.id} thumbnail cannot be AI asset`
        );
      }
    }
  }
});

test('every manga in MANGA_CATALOGUE and novel in INITIAL_NOVEL_CATALOG uses real HTTPS artwork and zero AI fallbacks', () => {
  for (const manga of MANGA_CATALOGUE) {
    assert.ok(manga.coverImage.startsWith('https://'), `${manga.title} manga should have HTTPS coverImage`);
    assert.equal(isLocalAiAssetUrl(manga.coverImage), false);
    assert.equal(isLocalAiAssetUrl(manga.bannerImage), false);
    assert.equal(isLocalAiAssetUrl(manga.fallbackCoverImage), false);
    assert.equal(isLocalAiAssetUrl(manga.fallbackBannerImage), false);
  }
  for (const novel of INITIAL_NOVEL_CATALOG) {
    assert.ok(novel.coverUrl.startsWith('https://'), `${novel.title} novel should have HTTPS coverUrl`);
    assert.ok(novel.bannerUrl.startsWith('https://'), `${novel.title} novel should have HTTPS bannerUrl`);
    assert.equal(isLocalAiAssetUrl(novel.coverUrl), false);
    assert.equal(isLocalAiAssetUrl(novel.bannerUrl), false);
  }
});

test('sanitizeRealImageUrl and pickNonAiImageUrl strip local AI asset paths and proxied AI paths', () => {
  assert.equal(LOCAL_HERO_BACKDROPS.length, 0);
  assert.equal(LOCAL_POSTER_FALLBACKS.length, 0);
  assert.equal(sanitizeRealImageUrl('/src/assets/images/hero_shrine_rain_1795464066647.jpg'), '');
  assert.equal(sanitizeRealImageUrl('/src/assets/images/poster_ninja_village_1795466324051.jpg'), '');
  assert.equal(
    sanitizeRealImageUrl('/api/proxy?kind=image&url=%2Fsrc%2Fassets%2Fimages%2Fposter_x.jpg'),
    ''
  );
  assert.equal(
    pickNonAiImageUrl(
      '/src/assets/images/hero_cursed_domain_1795466326662.jpg',
      'https://s4.anilist.co/file/anilistcdn/media/anime/banner/97938-cT6wkSRifTEC.jpg',
      '/src/assets/images/poster_shadow_monarch_1795466325331.jpg'
    ),
    'https://s4.anilist.co/file/anilistcdn/media/anime/banner/97938-cT6wkSRifTEC.jpg'
  );
  assert.equal(
    pickNonAiImageUrl(
      '/src/assets/images/hero_cursed_domain_1795466326662.jpg',
      '/src/assets/images/poster_shadow_monarch_1795466325331.jpg',
      ''
    ),
    ''
  );
});

test('buildAnimeBackdropCandidates includes direct and proxy URLs while stripping AI assets', () => {
  const candidates = buildAnimeBackdropCandidates(
    {
      id: 'boruto',
      slug: 'boruto',
      title: 'Boruto',
      coverImage: 'https://s4.anilist.co/file/anilistcdn/media/anime/banner/97938-cT6wkSRifTEC.jpg',
      fallbackCoverImage: '/src/assets/images/hero_shrine_rain_1795464066647.jpg',
      posterImage: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx97938-BnF6M5yTaNB1.jpg',
      fallbackPosterImage: '/src/assets/images/poster_ninja_village_1795466324051.jpg',
    },
    [
      '/src/assets/images/hero_cursed_domain_1795466326662.jpg',
      'https://img1.ak.crunchyroll.com/episode-thumb.jpg',
    ]
  );

  assert.equal(candidates[0], 'https://img1.ak.crunchyroll.com/episode-thumb.jpg');
  assert.equal(
    candidates[1],
    '/api/proxy?kind=image&url=https%3A%2F%2Fimg1.ak.crunchyroll.com%2Fepisode-thumb.jpg'
  );
  assert.ok(
    candidates.includes('https://s4.anilist.co/file/anilistcdn/media/anime/banner/97938-cT6wkSRifTEC.jpg')
  );
  assert.ok(
    candidates.includes(
      '/api/proxy?kind=image&url=https%3A%2F%2Fs4.anilist.co%2Ffile%2Fanilistcdn%2Fmedia%2Fanime%2Fbanner%2F97938-cT6wkSRifTEC.jpg'
    )
  );
  assert.equal(candidates.some((c) => isLocalAiAssetUrl(c)), false);
});

test('buildAnimeBackdropCandidates returns empty list when remote fields are empty or AI only', () => {
  const candidates = buildAnimeBackdropCandidates({
    id: 'empty-anime',
    coverImage: '/src/assets/images/hero_astral_eclipse_1795464066188.jpg',
    posterImage: '',
    fallbackCoverImage: '/src/assets/images/hero_shrine_rain_1795464066647.jpg',
  });
  assert.deepEqual(candidates, []);
});

test('buildAnimePosterCandidates orders poster -> proxy -> cover while omitting AI assets', () => {
  const candidates = buildAnimePosterCandidates({
    id: 'dragon-ball',
    posterImage: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx223-scE5uJfXqqj8.png',
    fallbackPosterImage: '/src/assets/images/poster_saiyan_burst_1795466340337.jpg',
    coverImage: 'https://s4.anilist.co/file/anilistcdn/media/anime/banner/223-vyRuUBBYfcUb.jpg',
  });
  assert.equal(
    candidates[0],
    'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx223-scE5uJfXqqj8.png'
  );
  assert.equal(
    candidates[1],
    '/api/proxy?kind=image&url=https%3A%2F%2Fs4.anilist.co%2Ffile%2Fanilistcdn%2Fmedia%2Fanime%2Fcover%2Flarge%2Fbx223-scE5uJfXqqj8.png'
  );
  assert.equal(
    candidates[2],
    'https://s4.anilist.co/file/anilistcdn/media/anime/banner/223-vyRuUBBYfcUb.jpg'
  );
  assert.equal(candidates.some((c) => isLocalAiAssetUrl(c)), false);
});

test('buildImageProxyFallbackUrl skips already proxied, relative, and AI URLs', () => {
  assert.equal(buildImageProxyFallbackUrl('/src/assets/images/hero_orbit.jpg'), null);
  assert.equal(buildImageProxyFallbackUrl('/api/proxy?kind=image&url=abc'), null);
  assert.equal(
    buildImageProxyFallbackUrl('https://s4.anilist.co/test.jpg'),
    '/api/proxy?kind=image&url=https%3A%2F%2Fs4.anilist.co%2Ftest.jpg'
  );
});

test('portrait detection distinguishes AniList banners from portrait posters cleanly', () => {
  assert.equal(isPortraitDimensions(1920, 400), false);
  assert.equal(isPortraitDimensions(1000, 1000), false);
  assert.equal(isPortraitDimensions(460, 650), true);

  assert.equal(
    isLikelyPortraitImageUrl('https://s4.anilist.co/file/anilistcdn/media/anime/banner/21-wf37VakJmZqs.jpg'),
    false
  );
  assert.equal(
    isLikelyPortraitImageUrl('/src/assets/images/hero_astral_eclipse_1795464066188.jpg'),
    false
  );
  assert.equal(
    isLikelyPortraitImageUrl('https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx21-YCDoj1EkAxFn.jpg'),
    true
  );
  assert.equal(
    isLikelyPortraitImageUrl(
      '/api/proxy?kind=image&url=https%3A%2F%2Fs4.anilist.co%2Ffile%2Fanilistcdn%2Fmedia%2Fanime%2Fcover%2Flarge%2Fbx21-YCDoj1EkAxFn.jpg'
    ),
    true
  );
});
