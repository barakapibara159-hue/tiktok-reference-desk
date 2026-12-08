'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../extension/research.js');
const region = require('../extension/region.js');
const UID = '7101234567890123456',
  OTHER_UID = '7101234567890123457';
const ITEM = '7410624923157916971',
  SECOND = '7410624923157916972',
  THIRD = '7410624923157916973';
const reader = { id: UID, handle: 'reader' };
const author = { id: UID, uniqueId: 'reader' };
const script = (data, name = '__UNIVERSAL_DATA_FOR_REHYDRATION__') =>
  `<script id="${name}">${JSON.stringify(data)}</script>`;
const profile = (raw = author, extra = {}) =>
  script({
    __DEFAULT_SCOPE__: {
      'webapp.app-context': { region: 'US', token: 'hidden-token' },
      'webapp.user-detail': {
        statusCode: 0,
        userInfo: { user: raw, stats: { videoCount: 5 } },
        ...extra,
      },
    },
  });
const embed = (raw = author, list = [ITEM]) =>
  script(
    {
      source: {
        data: {
          '/embed/@reader': {
            userInfo: { ...raw, code: 200, customErrorCode: 0 },
            videoList: list.map((id) => ({ id, authorUniqueId: 'reader', privateItem: false })),
          },
        },
      },
    },
    '__FRONTITY_CONNECT_STATE__',
  );
const detail = (itemId = ITEM, raw = author, locationCreated = 'PE') =>
  script({
    __DEFAULT_SCOPE__: {
      'webapp.video-detail': {
        itemInfo: { itemStruct: { id: itemId, author: raw, locationCreated } },
      },
    },
  });
function harness(overrides = {}) {
  const calls = [],
    pages = {
      'https://www.tiktok.com/@reader': profile(),
      'https://www.tiktok.com/embed/@reader': embed(),
      [`https://www.tiktok.com/@reader/video/${ITEM}`]: detail(),
      ...overrides,
    };
  return {
    calls,
    async lookup(raw = reader) {
      return R.lookupUserRegion(raw, {
        detail: region.detail,
        async readHtml(url) {
          calls.push(url);
          if (!(url in pages) || pages[url] instanceof Error)
            throw pages[url] || Error('unavailable');
          return pages[url];
        },
      });
    },
  };
}

test('public creator embed yields own work reference without inventing user region or exposing hydration', async () => {
  const m = harness();
  const value = await m.lookup();
  assert.equal(value.region, null);
  assert.equal(value.workRegion, 'PE');
  assert.equal(value.workRegionSource, 'item.locationCreated');
  assert.deepEqual(value.workRegionEvidence, {
    itemId: ITEM,
    url: `https://www.tiktok.com/@reader/video/${ITEM}`,
  });
  assert.equal(value.workRegionLookupStatus, 'found');
  assert.equal(m.calls.length, 3);
  assert.ok(m.calls.every((url) => !url.includes('/api/') && !url.includes('?')));
  assert.equal(JSON.stringify(value).includes('hidden-token'), false);
});

test('explicit region and work region survive normalization independently', async () => {
  const m = harness({ 'https://www.tiktok.com/@reader': profile({ ...author, region: 'JP' }) });
  const value = await m.lookup();
  assert.equal(value.region, 'JP');
  assert.equal(value.workRegion, 'PE');
  assert.equal(R.user(value).region, 'JP');
  assert.equal(R.user(value).workRegion, 'PE');
  assert.deepEqual(R.user(value).workRegionEvidence, value.workRegionEvidence);
});

test('profile requires exact handle and ID and never falls through to another identity', async () => {
  for (const raw of [
    { ...author, id: OTHER_UID },
    { ...author, uniqueId: 'reader2' },
    { uniqueId: 'reader' },
  ]) {
    const m = harness({ 'https://www.tiktok.com/@reader': profile(raw) });
    const value = await m.lookup();
    assert.equal(value.workRegion, null);
    assert.equal(value.workRegionLookupStatus, 'failed');
    assert.equal(m.calls.length, 1);
  }
  const m = harness();
  assert.equal((await m.lookup({ handle: 'reader' })).workRegionLookupStatus, 'not_requested');
  assert.equal(m.calls.length, 0);
  assert.equal(R.profileRegion(profile({ ...author, region: 'MX' }), 'reader', OTHER_UID), null);
});

test('private, restricted and zero-post profiles stop before embed lookup and retain known explicit region', async () => {
  for (const page of [
    profile({ ...author, privateAccount: true }),
    profile(author, { statusCode: 10222 }),
    profile(author, { userInfo: { user: author, stats: { videoCount: 0 } } }),
  ]) {
    const m = harness({ 'https://www.tiktok.com/@reader': page });
    const value = await m.lookup({ ...reader, region: 'JP' });
    assert.equal(value.region, 'JP');
    assert.equal(value.workRegion, null);
    assert.equal(value.workRegionLookupStatus, 'missing');
    assert.equal(m.calls.length, 1);
    assert.ok(value.workRegionLookupError);
  }
});

test('embed must belong to exact profile ID and discards other-author, private and unsafe post IDs', async () => {
  const mismatched = harness({
    'https://www.tiktok.com/embed/@reader': embed({ ...author, id: OTHER_UID }),
  });
  assert.equal((await mismatched.lookup()).workRegionLookupStatus, 'failed');
  assert.equal(mismatched.calls.length, 2);
  const page = script(
    {
      source: {
        data: {
          '/embed/@reader': {
            userInfo: { ...author, code: 200 },
            videoList: [
              { id: ITEM, authorUniqueId: 'elsewhere' },
              { id: SECOND, authorUniqueId: 'reader', privateItem: true },
              { id: '../unsafe', authorUniqueId: 'reader' },
            ],
          },
        },
      },
    },
    '__FRONTITY_CONNECT_STATE__',
  );
  const m = harness({ 'https://www.tiktok.com/embed/@reader': page });
  assert.equal((await m.lookup()).workRegionLookupStatus, 'missing');
  assert.equal(m.calls.length, 2);
});

test('at most two detail pages are read and IDs/handles are reverified before accepting locationCreated', async () => {
  const m = harness({
    'https://www.tiktok.com/embed/@reader': embed(author, [ITEM, SECOND, THIRD]),
    [`https://www.tiktok.com/@reader/video/${ITEM}`]: detail(ITEM, { ...author, id: OTHER_UID }),
    [`https://www.tiktok.com/@reader/video/${SECOND}`]: detail(SECOND, author, 'MX'),
  });
  const value = await m.lookup();
  assert.equal(value.workRegion, 'MX');
  assert.equal(m.calls.length, 4);
  const capped = harness({
    'https://www.tiktok.com/embed/@reader': embed(author, [ITEM, SECOND, THIRD]),
    [`https://www.tiktok.com/@reader/video/${ITEM}`]: detail(ITEM, author, 'ZZ'),
    [`https://www.tiktok.com/@reader/video/${SECOND}`]: detail(SECOND, author, null),
  });
  assert.equal((await capped.lookup()).workRegionLookupStatus, 'missing');
  assert.equal(capped.calls.length, 4);
});

test('same-owner profile post hydration avoids embed and detail fetches', async () => {
  const page = script({
    __DEFAULT_SCOPE__: {
      'webapp.user-detail': { userInfo: { user: author } },
      'webapp.user-post': {
        itemList: [
          { id: SECOND, author: { ...author, id: OTHER_UID }, locationCreated: 'US' },
          { id: ITEM, author, locationCreated: 'MX' },
        ],
      },
    },
  });
  const m = harness({ 'https://www.tiktok.com/@reader': page });
  assert.equal((await m.lookup()).workRegion, 'MX');
  assert.equal(m.calls.length, 1);
});

test('failures return bounded reasons and never response text or exception secrets', async () => {
  const m = harness({ 'https://www.tiktok.com/embed/@reader': Error('secret-server-token') });
  const value = await m.lookup();
  assert.equal(value.workRegionLookupStatus, 'failed');
  assert.equal(JSON.stringify(value).includes('secret-server-token'), false);
  const bad = harness({ 'https://www.tiktok.com/@reader': '<html>Verify you are human</html>' });
  assert.equal((await bad.lookup()).workRegionLookupError, '公开主页未返回账号资料');
  assert.equal(bad.calls.length, 1);
});

test('work references cannot become explicit region and invalid evidence is rejected during reserialization', () => {
  const base = {
    ...reader,
    workRegion: 'MX',
    workRegionSource: 'item.locationCreated',
    workRegionEvidence: { itemId: ITEM, url: `https://www.tiktok.com/@reader/video/${ITEM}` },
  };
  assert.equal(R.user(base).region, null);
  for (const change of [
    { workRegionSource: 'inferred' },
    { workRegionEvidence: { itemId: ITEM, url: `https://www.tiktok.com/@other/video/${ITEM}` } },
    {
      workRegionEvidence: {
        itemId: ITEM,
        url: `https://www.tiktok.com/@reader/video/${ITEM}?token=secret`,
      },
    },
    { workRegionEvidence: { itemId: SECOND, url: base.workRegionEvidence.url } },
  ]) {
    const result = R.user({ ...base, ...change });
    assert.equal(result.workRegion, null);
    assert.equal(result.workRegionEvidence, null);
  }
});
