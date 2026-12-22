import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  buildAnimeBackdropCandidates,
  buildAnimePosterCandidates,
  buildImageProxyFallbackUrl,
  isLikelyPortraitImageUrl,
  isPortraitDimensions,
  LOCAL_HERO_BACKDROPS,
} from './animeImageLogic';
import { ANIME_CATALOGUE } from '../data/animeCatalog';

test('every anime in curated ANIME_CATALOGUE resolves non-empty coverImage, posterImage, and existing local fallbacks', () => {
  for (const anime of ANIME_CATALOGUE) {
    assert.ok(anime.coverImage.startsWith('https://'), `${anime.title} should have valid HTTPS coverImage`);
    assert.ok(anime.posterImage.startsWith('https://'), `${anime.title} should have valid HTTPS posterImage`);
    assert.ok(
      anime.fallbackCoverImage && anime.fallbackCoverImage.startsWith('/src/assets/images/'),
      `${anime.title} should have local fallbackCoverImage`
    );
    assert.ok(
      anime.fallbackPosterImage && anime.fallbackPosterImage.startsWith('/src/assets/images/'),
      `${anime.title} should have local fallbackPosterImage`
    );
    assert.equal(
      fs.existsSync(anime.fallbackCoverImage.slice(1)),
      true,
      `Missing local fallbackCoverImage file for ${anime.title}: ${anime.fallbackCoverImage}`
    );
    assert.equal(
      fs.existsSync(anime.fallbackPosterImage.slice(1)),
      true,
      `Missing local fallbackPosterImage file for ${anime.title}: ${anime.fallbackPosterImage}`
    );
  }
});

test('buildAnimeBackdropCandidates includes direct, proxy rescue, fallbacks, and deterministic local hero', () => {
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
    ['https://img1.ak.crunchyroll.com/episode-thumb.jpg']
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
  assert.ok(candidates.includes('/src/assets/images/hero_shrine_rain_1795464066647.jpg'));
  assert.ok(
    LOCAL_HERO_BACKDROPS.some((bg) => candidates.includes(bg)),
    'Always ends with a valid local widescreen backdrop'
  );
});

test('buildAnimeBackdropCandidates always yields a local hero fallback even when remote fields are empty', () => {
  const candidates = buildAnimeBackdropCandidates({
    id: 'empty-anime',
    coverImage: '',
    posterImage: '',
  });
  assert.equal(candidates.length, 1);
  assert.ok(LOCAL_HERO_BACKDROPS.includes(candidates[0]));
});

test('buildAnimePosterCandidates orders poster -> proxy -> fallbackPoster -> cover -> local fallback', () => {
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
  assert.equal(candidates[2], '/src/assets/images/poster_saiyan_burst_1795466340337.jpg');
});

test('buildImageProxyFallbackUrl skips already proxied and relative URLs', () => {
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
