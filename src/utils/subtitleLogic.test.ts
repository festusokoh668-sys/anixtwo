import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  findActiveSubtitleCueText,
  isSubtitleContent,
  matchSubtitleTrackIndex,
  normalizeSubtitleToWebVtt,
  parseSubtitleCues,
} from './subtitleLogic';

describe('subtitleLogic', () => {
  it('normalizes SRT and BOM-prefixed subtitles into valid WebVTT', () => {
    const srt = `\uFEFF1\r\n00:00:01,250 --> 00:00:04,500\r\n<i>Hello there!</i>\r\n\r\n2\r\n00:00:05,00 --> 00:00:07,5\r\nLine one\r\nLine two`;
    assert.equal(isSubtitleContent(srt), true);

    const vtt = normalizeSubtitleToWebVtt(srt);
    assert.ok(vtt.startsWith('WEBVTT\n\n'));
    assert.ok(vtt.includes('00:00:01.250 --> 00:00:04.500'));
    assert.ok(vtt.includes('00:00:05.000 --> 00:00:07.500'));
    assert.ok(!vtt.includes('\uFEFF'));
    assert.ok(!/\n1\n00:00:01/.test(vtt));
  });

  it('parses WebVTT and SRT cues cleanly and strips ASS/HTML tags', () => {
    const raw = `WEBVTT

NOTE comment block should be ignored

00:01.000 --> 00:03.500 align:center
{\\an8}<b>Welcome</b> &amp; enjoy!

00:02.000 --> 00:04.000
Second overlapping line
`;

    const cues = parseSubtitleCues(raw);
    assert.equal(cues.length, 2);
    assert.equal(cues[0].text, 'Welcome & enjoy!');
    assert.equal(cues[1].text, 'Second overlapping line');

    assert.equal(findActiveSubtitleCueText(cues, 0.5), '');
    assert.equal(findActiveSubtitleCueText(cues, 1.5), 'Welcome & enjoy!');
    assert.equal(
      findActiveSubtitleCueText(cues, 2.5),
      'Welcome & enjoy!\nSecond overlapping line'
    );
    assert.equal(findActiveSubtitleCueText(cues, 3.8), 'Second overlapping line');
    assert.equal(findActiveSubtitleCueText(cues, 4.5), '');
  });

  it('matches subtitle tracks accurately while skipping thumbnails and forced tracks', () => {
    const tracks = [
      { lang: 'Thumbnails' },
      { lang: 'English - Signs & Songs' },
      { lang: 'English' },
      { lang: 'Español' },
    ];
    assert.equal(matchSubtitleTrackIndex(tracks, 'en'), 2);
    assert.equal(matchSubtitleTrackIndex(tracks, 'es'), 3);
    assert.equal(matchSubtitleTrackIndex(tracks, 'ja'), -1);
    assert.equal(matchSubtitleTrackIndex(tracks, 'off'), -1);
    assert.equal(matchSubtitleTrackIndex([{ lang: 'Thumbnails' }, { lang: 'Sub' }], 'en'), 1);
  });
});
