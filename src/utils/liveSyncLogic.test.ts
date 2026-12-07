import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateRemoteSyncDiff,
  hasRemoteBuildChanged,
  sanitizeAnnouncementBanner,
} from './liveSyncLogic.ts';

test('evaluateRemoteSyncDiff detects catalog, manga, and settings revision bumps', () => {
  const initial = evaluateRemoteSyncDiff(null, {
    catalogRevision: 0,
    mangaRevision: 0,
    settingsRevision: 0,
  });
  assert.deepEqual(initial, {
    shouldRefreshCatalog: false,
    shouldRefreshManga: false,
    shouldRefreshSettings: false,
    hasAnyChange: false,
  });

  const firstRemote = evaluateRemoteSyncDiff(null, {
    catalogRevision: 3,
    mangaRevision: 0,
    settingsRevision: 1,
  });
  assert.deepEqual(firstRemote, {
    shouldRefreshCatalog: true,
    shouldRefreshManga: false,
    shouldRefreshSettings: true,
    hasAnyChange: true,
  });

  const incremental = evaluateRemoteSyncDiff(
    { catalogRevision: 3, mangaRevision: 2, settingsRevision: 1 },
    { catalogRevision: 3, mangaRevision: 4, settingsRevision: 1 }
  );
  assert.deepEqual(incremental, {
    shouldRefreshCatalog: false,
    shouldRefreshManga: true,
    shouldRefreshSettings: false,
    hasAnyChange: true,
  });
});

test('hasRemoteBuildChanged only triggers when both known and remote build IDs exist and differ', () => {
  assert.equal(hasRemoteBuildChanged(null, 'build-2'), false);
  assert.equal(hasRemoteBuildChanged('build-1', ''), false);
  assert.equal(hasRemoteBuildChanged('build-1', 'build-1'), false);
  assert.equal(hasRemoteBuildChanged('build-1', 'build-2'), true);
});

test('sanitizeAnnouncementBanner clamps strings and disables empty announcements', () => {
  assert.deepEqual(
    sanitizeAnnouncementBanner({ enabled: true, title: '  ', message: '' }),
    { announcementEnabled: false, announcementTitle: '', announcementMessage: '' }
  );

  const valid = sanitizeAnnouncementBanner({
    enabled: true,
    title: '  New Episodes Live  ',
    message: '  Synced across all Sora web and installed apps.  ',
  });
  assert.deepEqual(valid, {
    announcementEnabled: true,
    announcementTitle: 'New Episodes Live',
    announcementMessage: 'Synced across all Sora web and installed apps.',
  });
});
