import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildAppShareTargets, resolveAppShareUrl } from './shareAppLogic';

describe('shareAppLogic', () => {
  it('resolves clean root share URLs and maps ais-dev preview hosts to public ais-pre links', () => {
    assert.equal(
      resolveAppShareUrl({
        origin: 'https://ais-dev-jlbv6npqffdmxqevqz2eba-993777217031.europe-west2.run.app/profile?tab=1',
      }),
      'https://ais-pre-jlbv6npqffdmxqevqz2eba-993777217031.europe-west2.run.app/'
    );

    assert.equal(
      resolveAppShareUrl({
        origin: 'https://sora-stream.vercel.app/watch/naruto/ep-1#player',
      }),
      'https://sora-stream.vercel.app/'
    );

    assert.equal(
      resolveAppShareUrl({
        configuredOrigin: 'https://watch.sora.tv',
        origin: 'http://localhost:3000',
      }),
      'https://watch.sora.tv/'
    );
  });

  it('builds valid, properly URI-encoded share URLs for every target app without link breakage', () => {
    const url = 'https://ais-pre-abc123.europe-west2.run.app/';
    const targets = buildAppShareTargets(url);

    assert.equal(targets.length, 8);

    const whatsapp = targets.find((t) => t.id === 'whatsapp');
    assert.ok(whatsapp);
    const waParsed = new URL(whatsapp.href);
    assert.equal(waParsed.origin, 'https://api.whatsapp.com');
    assert.ok(waParsed.searchParams.get('text')?.includes(url));

    const telegram = targets.find((t) => t.id === 'telegram');
    assert.ok(telegram);
    const tgParsed = new URL(telegram.href);
    assert.equal(tgParsed.searchParams.get('url'), url);

    const facebook = targets.find((t) => t.id === 'facebook');
    assert.ok(facebook);
    const fbParsed = new URL(facebook.href);
    assert.equal(fbParsed.searchParams.get('u'), url);

    const email = targets.find((t) => t.id === 'email');
    assert.ok(email);
    assert.ok(email.href.startsWith('mailto:?subject='));
    assert.ok(decodeURIComponent(email.href).includes(url));

    const sms = targets.find((t) => t.id === 'sms');
    assert.ok(sms);
    assert.ok(sms.href.startsWith('sms:?body='));
    assert.ok(decodeURIComponent(sms.href).includes(url));
  });
});
