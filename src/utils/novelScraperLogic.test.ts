import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as cheerio from 'cheerio';
import {
  assertAllowedNovelUrl,
  buildSearchTitleCandidates,
  extractCleanParagraphs,
  isHostAllowed,
  scoreNovelTitleMatch,
} from '../lib/novels/providers/shared.ts';
import { INITIAL_NOVEL_CATALOG } from '../data/novelCatalog.ts';

describe('Multi-Source Novels Engine Security & Scraping Logic', () => {
  it('enforces strict host allowlist matching', () => {
    assert.equal(isHostAllowed('novelfire.net', ['novelfire.net']), true);
    assert.equal(isHostAllowed('www.novelfire.net', ['novelfire.net']), true);
    assert.equal(isHostAllowed('evil-novelfire.net', ['novelfire.net']), false);
    assert.equal(isHostAllowed('169.254.169.254', ['novelfire.net']), false);
  });

  it('blocks SSRF internal/metadata URLs and non-allowlisted hosts', async () => {
    await assert.rejects(
      assertAllowedNovelUrl('http://169.254.169.254/latest/meta-data/', ['novelfire.net'])
    );

    await assert.rejects(
      assertAllowedNovelUrl('http://127.0.0.1:3000/api/health', ['novelfire.net'])
    );

    await assert.rejects(
      assertAllowedNovelUrl('https://example.com/chapter-1', ['novelfire.net']),
      /not permitted/i
    );
  });

  it('strips scripts, iframes, ads, and watermarks from scraped HTML paragraphs', () => {
    const html = `
      <div id="content">
        <script>alert('xss')</script>
        <iframe src="https://evil.test"></iframe>
        <div class="ads-middle">Buy stuff now</div>
        <p>The sky turned crimson above the guild hall.</p>
        <p>Read latest chapters at novelfire.net only!</p>
        <p style="display:none">Hidden watermark</p>
        <p>"We advance at dawn," Jinwoo said quietly.</p>
      </div>
    `;
    const $ = cheerio.load(html);
    const paras = extractCleanParagraphs($, ['#content']);
    assert.deepEqual(paras, [
      'The sky turned crimson above the guild hall.',
      '"We advance at dawn," Jinwoo said quietly.',
    ]);
  });

  it('ranks canonical novel titles above derivative fanfictions', () => {
    const soloQueries = buildSearchTitleCandidates('Solo Leveling');
    assert.ok(soloQueries.includes('Only I Level Up'));

    const exactScore = scoreNovelTitleMatch(soloQueries, 'Only I Level Up');
    const fanficScore = scoreNovelTitleMatch(
      soloQueries,
      'Awakening The Weakest Talent: Only I Level Up'
    );
    assert.equal(exactScore, 100);
    assert.ok(exactScore > fanficScore + 30);

    const mtQueries = buildSearchTitleCandidates('Mushoku Tensei: Jobless Reincarnation');
    const mtExact = scoreNovelTitleMatch(mtQueries, 'Mushoku Tensei');
    const mtSpinoff = scoreNovelTitleMatch(
      mtQueries,
      'Mushoku Tensei: Reincarnated as a Beast Race'
    );
    assert.equal(mtExact, 100);
    assert.ok(mtExact > mtSpinoff + 40);
  });

  it('contains zero hardcoded or mocked chapter prose in INITIAL_NOVEL_CATALOG', () => {
    assert.ok(INITIAL_NOVEL_CATALOG.length > 0);
    for (const novel of INITIAL_NOVEL_CATALOG) {
      assert.deepEqual(novel.chapters, []);
    }
  });

  it('keeps AllNovelFull as #1 default source and registers WuxiaWorldEU with strict allowlist', async () => {
    const { listNovelSources } = await import('../lib/novels/providers/index.ts');
    const sources = listNovelSources();
    assert.equal(sources[0]?.id, 'allnovelfull');
    assert.ok(sources.some((s) => s.id === 'wuxiaworldeu'));

    assert.equal(isHostAllowed('wuxiaworld.eu', ['wuxiaworld.eu']), true);
    assert.equal(isHostAllowed('evil-wuxiaworld.eu', ['wuxiaworld.eu']), false);

    const wweuWatermark = `
      <div id="chapter-content">
        <p>First sentence of the chapter.</p>
        <p>Read latest chapters at wuxiaworld.eu now!</p>
        <p>Second sentence of the chapter.</p>
      </div>
    `;
    const $ = cheerio.load(wweuWatermark);
    assert.deepEqual(extractCleanParagraphs($, ['#chapter-content']), [
      'First sentence of the chapter.',
      'Second sentence of the chapter.',
    ]);
  });
});
