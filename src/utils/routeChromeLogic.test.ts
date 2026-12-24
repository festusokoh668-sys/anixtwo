import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveDownloadsReturnPath,
  resolveSearchReturnPath,
  shouldHideNavChrome,
} from './routeChromeLogic.ts';

describe('routeChromeLogic', () => {
  it('hides navigation chrome on /search, /downloads, and reader routes while keeping it elsewhere', () => {
    assert.equal(shouldHideNavChrome('/search'), true);
    assert.equal(shouldHideNavChrome('/downloads'), true);
    assert.equal(shouldHideNavChrome('/read/one-piece/ch-1'), true);
    assert.equal(shouldHideNavChrome('/read-novel/solo/ch-1'), true);

    assert.equal(shouldHideNavChrome('/'), false);
    assert.equal(shouldHideNavChrome('/anime'), false);
    assert.equal(shouldHideNavChrome('/anime/one-piece'), false);
    assert.equal(shouldHideNavChrome('/profile'), false);
  });

  it('resolves non-search return paths safely without looping back into /search', () => {
    assert.equal(resolveSearchReturnPath('/anime'), '/anime');
    assert.equal(resolveSearchReturnPath('/downloads'), '/downloads');
    assert.equal(resolveSearchReturnPath('/search?q=naruto'), '/');
    assert.equal(resolveSearchReturnPath('/search'), '/');
    assert.equal(resolveSearchReturnPath(''), '/');
    assert.equal(resolveSearchReturnPath(null), '/');
  });

  it('resolves non-downloads return paths safely without looping back into /downloads', () => {
    assert.equal(resolveDownloadsReturnPath('/series'), '/series');
    assert.equal(resolveDownloadsReturnPath('/anime/one-piece'), '/anime/one-piece');
    assert.equal(resolveDownloadsReturnPath('/downloads?receive=ABCD'), '/');
    assert.equal(resolveDownloadsReturnPath('/downloads'), '/');
    assert.equal(resolveDownloadsReturnPath(''), '/');
    assert.equal(resolveDownloadsReturnPath(null), '/');
  });
});
