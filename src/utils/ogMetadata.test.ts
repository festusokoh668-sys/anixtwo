import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSocialPreviewHtml,
  injectAbsoluteOgMetadata,
  normalizeSiteOrigin,
  resolveBuildSiteOrigin,
  resolveRequestOrigin,
} from './ogMetadata.ts';

describe('ogMetadata', () => {
  it('normalizes bare domains and URLs into clean origins without trailing slashes', () => {
    assert.equal(normalizeSiteOrigin('twintails.cc.cd'), 'https://twintails.cc.cd');
    assert.equal(normalizeSiteOrigin('https://twintails.cc.cd/'), 'https://twintails.cc.cd');
    assert.equal(
      normalizeSiteOrigin('https://twintails-app.vercel.app/anime/solo-leveling'),
      'https://twintails-app.vercel.app'
    );
    assert.equal(normalizeSiteOrigin(''), '');
    assert.equal(normalizeSiteOrigin('javascript:alert(1)'), '');
  });

  it('resolves build origin with explicit env priority over Vercel auto env vars', () => {
    assert.equal(
      resolveBuildSiteOrigin({
        VERCEL_PROJECT_PRODUCTION_URL: 'twintails.cc.cd',
        VERCEL_URL: 'twintails-git-main.vercel.app',
      }),
      'https://twintails.cc.cd'
    );
    assert.equal(
      resolveBuildSiteOrigin({
        APP_URL: 'https://custom.example.com/',
        VERCEL_PROJECT_PRODUCTION_URL: 'twintails.cc.cd',
      }),
      'https://custom.example.com'
    );
    assert.equal(
      resolveBuildSiteOrigin({
        VERCEL_URL: 'twintails-preview.vercel.app',
      }),
      'https://twintails-preview.vercel.app'
    );
  });

  it('resolves request origin safely with HTTPS for public hosts', () => {
    assert.equal(
      resolveRequestOrigin({
        forwardedHost: 'twintails.cc.cd',
        forwardedProto: 'https',
      }),
      'https://twintails.cc.cd'
    );
    assert.equal(
      resolveRequestOrigin({
        host: 'localhost:3000',
        forwardedProto: 'http',
      }),
      'http://localhost:3000'
    );
  });

  it('rewrites relative og:image, secure_url, og:url, canonical, and JSON-LD image into absolute URLs', () => {
    const sample = `
      <link rel="canonical" href="/" />
      <link rel="image_src" href="/og-image.png" />
      <meta property="og:url" content="/" />
      <meta property="og:image" content="/og-image.png" />
      <meta property="og:image:secure_url" content="/og-image.png" />
      <meta name="twitter:image" content="/og-image.png" />
      "image": "/og-image.png",
    `;
    const result = injectAbsoluteOgMetadata(sample, 'https://twintails.cc.cd', '/anime/naruto');
    assert.ok(result.includes('href="https://twintails.cc.cd/anime/naruto"'));
    assert.ok(result.includes('property="og:url" content="https://twintails.cc.cd/anime/naruto"'));
    assert.ok(result.includes('property="og:image" content="https://twintails.cc.cd/og-image.png"'));
    assert.ok(
      result.includes('property="og:image:secure_url" content="https://twintails.cc.cd/og-image.png"')
    );
    assert.ok(result.includes('name="twitter:image" content="https://twintails.cc.cd/og-image.png"'));
    assert.ok(result.includes('"image": "https://twintails.cc.cd/og-image.png"'));
  });

  it('builds complete WhatsApp-compatible social preview HTML with absolute HTTPS image tags', () => {
    const html = buildSocialPreviewHtml({
      origin: 'https://twintails.cc.cd',
      pathname: '/',
    });
    assert.ok(html.includes('property="og:url" content="https://twintails.cc.cd/"'));
    assert.ok(html.includes('property="og:image" content="https://twintails.cc.cd/og-image.png"'));
    assert.ok(
      html.includes('property="og:image:secure_url" content="https://twintails.cc.cd/og-image.png"')
    );
    assert.ok(html.includes('property="og:image:width" content="1200"'));
    assert.ok(html.includes('property="og:image:height" content="630"'));
    assert.ok(html.includes('itemprop="thumbnailUrl" href="https://twintails.cc.cd/og-image.png"'));
    assert.ok(html.includes('name="twitter:image" content="https://twintails.cc.cd/og-image.png"'));
  });
});
