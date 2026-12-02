import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  getAvailableMp4Qualities,
  mapHlsLevelsToQualityOptions,
  resolveMp4StreamUrl,
  selectAutoMp4Quality,
} from './videoQualityLogic';
import type { EpisodeStreamSources } from '../types/anime';

describe('videoQualityLogic', () => {
  it('maps HLS levels strictly to available resolutions from 1080p down to 240p', () => {
    const levels = [
      { height: 240 },
      { height: 360 },
      { height: 480 },
      { height: 720 },
      { height: 1080 },
    ];
    const options = mapHlsLevelsToQualityOptions(levels);
    assert.deepEqual(
      options.map((o) => o.label),
      ['1080p', '720p', '480p', '360p', '240p']
    );
    assert.equal(options[0].levelIndex, 4);
    assert.equal(options[4].levelIndex, 0);
  });

  it('omits resolutions that are not present in the HLS manifest', () => {
    const levels = [{ height: 360 }, { height: 720 }];
    const options = mapHlsLevelsToQualityOptions(levels);
    assert.deepEqual(
      options.map((o) => o.label),
      ['720p', '360p']
    );
  });

  it('returns only MP4 qualities that have actual stream URLs configured', () => {
    const source: EpisodeStreamSources = {
      sourceType: 'mp4',
      url1080p: 'https://cdn.example.com/ep1-1080.mp4',
      url720p: '',
      url480p: 'https://cdn.example.com/ep1-480.mp4',
      url360p: 'https://cdn.example.com/ep1-360.mp4',
      url240p: 'https://cdn.example.com/ep1-240.mp4',
      embedUrl: '',
      licenseNote: 'Test stream',
    };

    const available = getAvailableMp4Qualities(source, 'sub');
    assert.deepEqual(available, ['1080p', '480p', '360p', '240p']);
    assert.equal(available.includes('720p'), false);
  });

  it('selects optimal auto quality based on connection downlink speed', () => {
    const available = ['1080p', '720p', '480p', '360p', '240p'] as const;
    assert.equal(selectAutoMp4Quality(available, 10), '1080p');
    assert.equal(selectAutoMp4Quality(available, 3.2), '720p');
    assert.equal(selectAutoMp4Quality(available, 1.5), '480p');
    assert.equal(selectAutoMp4Quality(available, 0.8), '360p');
    assert.equal(selectAutoMp4Quality(available, 0.3), '240p');
  });

  it('resolves concrete MP4 stream URL for explicit or auto quality', () => {
    const source: EpisodeStreamSources = {
      sourceType: 'mp4',
      url1080p: 'https://cdn.example.com/1080.mp4',
      url720p: 'https://cdn.example.com/720.mp4',
      url480p: 'https://cdn.example.com/480.mp4',
      url360p: 'https://cdn.example.com/360.mp4',
      url240p: 'https://cdn.example.com/240.mp4',
      embedUrl: '',
      licenseNote: 'Test stream',
    };

    assert.equal(resolveMp4StreamUrl(source, '240p', 'sub'), 'https://cdn.example.com/240.mp4');
    assert.equal(resolveMp4StreamUrl(source, '360p', 'sub'), 'https://cdn.example.com/360.mp4');
    assert.equal(resolveMp4StreamUrl(source, 'auto', 'sub', 0.4), 'https://cdn.example.com/240.mp4');
  });
});
