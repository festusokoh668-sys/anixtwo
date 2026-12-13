import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  getDisjointSeriesGroupKey,
  isSameSeriesSeasonRelation,
  shouldFollowSeasonRelation,
} from './animeSeasonsResolver.ts';

describe('animeSeasonsResolver series-boundary differentiation', () => {
  it('separates Naruto, Naruto Shippuden, and Boruto into distinct series', () => {
    const naruto = { id: 20, title: { english: 'Naruto', romaji: 'NARUTO' } };
    const shippuden = {
      id: 1735,
      title: { english: 'Naruto: Shippuden', romaji: 'NARUTO: Shippuuden' },
    };
    const boruto = {
      id: 97938,
      title: {
        english: 'Boruto: Naruto Next Generations',
        romaji: 'BORUTO: NARUTO NEXT GENERATIONS',
      },
    };
    const rockLeeSd = {
      id: 12979,
      title: { english: 'Naruto Spin-Off: Rock Lee & His Ninja Pals', romaji: 'NARUTO SD' },
    };

    assert.equal(getDisjointSeriesGroupKey(naruto), 'naruto-og');
    assert.equal(getDisjointSeriesGroupKey(shippuden), 'naruto-shippuden');
    assert.equal(getDisjointSeriesGroupKey(boruto), 'boruto-next-generations');

    assert.equal(isSameSeriesSeasonRelation(naruto, shippuden), false);
    assert.equal(isSameSeriesSeasonRelation(shippuden, naruto), false);
    assert.equal(isSameSeriesSeasonRelation(shippuden, boruto), false);
    assert.equal(isSameSeriesSeasonRelation(naruto, boruto), false);
    assert.equal(isSameSeriesSeasonRelation(naruto, rockLeeSd), false);

    assert.equal(
      shouldFollowSeasonRelation(
        { ...shippuden, type: 'ANIME', format: 'TV', status: 'FINISHED', episodes: 500 },
        'TV',
        naruto
      ),
      false
    );
  });

  it('separates Dragon Ball series generations cleanly', () => {
    const db = { id: 223, title: { english: 'Dragon Ball', romaji: 'Dragon Ball' } };
    const dbz = { id: 813, title: { english: 'Dragon Ball Z', romaji: 'Dragon Ball Z' } };
    const dbKai = { id: 6033, title: { english: 'Dragon Ball Z Kai', romaji: 'Dragon Ball Kai' } };
    const dbGt = { id: 225, title: { english: 'Dragon Ball GT', romaji: 'Dragon Ball GT' } };
    const dbs = { id: 21175, title: { english: 'Dragon Ball Super', romaji: 'Dragon Ball Super' } };
    const daima = { id: 170083, title: { english: 'Dragon Ball DAIMA', romaji: 'Dragon Ball DAIMA' } };

    assert.equal(isSameSeriesSeasonRelation(db, dbz), false);
    assert.equal(isSameSeriesSeasonRelation(dbz, dbs), false);
    assert.equal(isSameSeriesSeasonRelation(dbz, dbGt), false);
    assert.equal(isSameSeriesSeasonRelation(dbs, daima), false);
    assert.equal(isSameSeriesSeasonRelation(dbz, dbKai), false);
  });

  it('separates spinoff and sequel series across other major franchises while keeping direct seasons intact', () => {
    const tg1 = { id: 20605, title: { english: 'Tokyo Ghoul', romaji: 'Tokyo Ghoul' } };
    const tgRootA = { id: 20787, title: { english: 'Tokyo Ghoul √A', romaji: 'Tokyo Ghoul √A' } };
    const tgRe1 = { id: 100240, title: { english: 'Tokyo Ghoul:re', romaji: 'Tokyo Ghoul:re' } };
    const tgRe2 = {
      id: 102351,
      title: { english: 'Tokyo Ghoul:re 2nd Season', romaji: 'Tokyo Ghoul:re 2nd Season' },
    };

    assert.equal(isSameSeriesSeasonRelation(tg1, tgRootA), true);
    assert.equal(isSameSeriesSeasonRelation(tg1, tgRe1), false);
    assert.equal(isSameSeriesSeasonRelation(tgRe1, tgRe2), true);

    const sao1 = { id: 11757, title: { english: 'Sword Art Online', romaji: 'Sword Art Online' } };
    const sao2 = { id: 20597, title: { english: 'Sword Art Online II', romaji: 'Sword Art Online II' } };
    const saoAltGgo = {
      id: 100183,
      title: {
        english: 'Sword Art Online Alternative: Gun Gale Online',
        romaji: 'Sword Art Online Alternative: Gun Gale Online',
      },
    };
    assert.equal(isSameSeriesSeasonRelation(sao1, sao2), true);
    assert.equal(isSameSeriesSeasonRelation(sao1, saoAltGgo), false);

    const fma = { id: 121, title: { english: 'Fullmetal Alchemist', romaji: 'Hagane no Renkinjutsushi' } };
    const fmab = {
      id: 5114,
      title: {
        english: 'Fullmetal Alchemist: Brotherhood',
        romaji: 'Hagane no Renkinjutsushi: FULLMETAL ALCHEMIST',
      },
    };
    assert.equal(isSameSeriesSeasonRelation(fma, fmab), false);

    const fairyTail = { id: 6702, title: { english: 'Fairy Tail', romaji: 'FAIRY TAIL' } };
    const ft100 = {
      id: 149095,
      title: { english: 'FAIRY TAIL: 100 Years Quest', romaji: 'FAIRY TAIL: 100-nen Quest' },
    };
    assert.equal(isSameSeriesSeasonRelation(fairyTail, ft100), false);

    const ygoDm = { id: 481, title: { english: 'Yu-Gi-Oh!', romaji: 'Yu☆Gi☆Oh! Duel Monsters' } };
    const ygoGx = { id: 482, title: { english: 'Yu-Gi-Oh! GX', romaji: 'Yu☆Gi☆Oh! Duel Monsters GX' } };
    assert.equal(isSameSeriesSeasonRelation(ygoDm, ygoGx), false);
  });

  it('keeps multi-season continuations unified for standard series', () => {
    const aot1 = { id: 16498, title: { english: 'Attack on Titan', romaji: 'Shingeki no Kyojin' } };
    const aot2 = {
      id: 20958,
      title: { english: 'Attack on Titan Season 2', romaji: 'Shingeki no Kyojin Season 2' },
    };
    const jjk1 = { id: 113415, title: { english: 'JUJUTSU KAISEN', romaji: 'Jujutsu Kaisen' } };
    const jjk2 = {
      id: 145064,
      title: { english: 'JUJUTSU KAISEN Season 2', romaji: 'Jujutsu Kaisen 2nd Season' },
    };
    const ds1 = {
      id: 101922,
      title: { english: 'Demon Slayer: Kimetsu no Yaiba', romaji: 'Kimetsu no Yaiba' },
    };
    const dsEd = {
      id: 142329,
      title: {
        english: 'Demon Slayer: Kimetsu no Yaiba Entertainment District Arc',
        romaji: 'Kimetsu no Yaiba: Yuukaku-hen',
      },
    };
    const bleach = { id: 269, title: { english: 'Bleach', romaji: 'BLEACH' } };
    const bleachTybw = {
      id: 116674,
      title: {
        english: 'BLEACH: Thousand-Year Blood War',
        romaji: 'BLEACH: Sennen Kessen-hen',
      },
    };

    assert.equal(isSameSeriesSeasonRelation(aot1, aot2), true);
    assert.equal(isSameSeriesSeasonRelation(jjk1, jjk2), true);
    assert.equal(isSameSeriesSeasonRelation(ds1, dsEd), true);
    assert.equal(isSameSeriesSeasonRelation(bleach, bleachTybw), true);
  });
});
