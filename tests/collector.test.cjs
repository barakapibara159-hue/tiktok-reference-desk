'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const collector = require('../extension/collector.js');

// Synthetic fixtures use the structure of TikTok's web hydration and API data.
// These are parser tests, not evidence of a successful live TikTok capture.
const ITEM_A = '7410624923157916971';
const ITEM_B = '7410624923157916972';
const USER_A = '7101234567890123456';
const author = {
  id: USER_A,
  uniqueId: 'demo.creator',
  nickname: 'Fixture Creator',
  region: 'US',
  avatarThumb: 'https://p16.example.test/avatar.jpg',
};
function video(overrides = {}) {
  return {
    id: ITEM_A,
    desc: 'Synthetic source caption',
    createTime: 1725739200,
    author: { ...author },
    video: {
      duration: 42,
      cover: 'https://p16.example.test/cover.jpg',
      downloadAddr: 'https://v16.example.test/video.mp4',
    },
    stats: { playCount: 123456, diggCount: 1200, commentCount: 28, shareCount: 5, collectCount: 0 },
    ...overrides,
  };
}

test('universal hydration extracts exact IDs, explicit author region, dates and all metrics', () => {
  const fixture = {
    __DEFAULT_SCOPE__: {
      'webapp.user-detail': { userInfo: { user: author } },
      'webapp.user-post': { itemList: [video()] },
    },
  };
  const result = collector.extract(fixture, 'https://www.tiktok.com/@demo.creator');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].id, ITEM_A);
  assert.equal(result.items[0].author.id, USER_A);
  assert.equal(result.items[0].author.region, 'US');
  assert.equal(result.author.region, 'US');
  assert.equal(result.items[0].createTime, 1725739200);
  assert.equal(result.items[0].duration, 42);
  assert.deepEqual(result.items[0].stats, {
    views: 123456,
    likes: 1200,
    comments: 28,
    shares: 5,
    saves: 0,
  });
  assert.equal(result.items[0].source, 'page-json');
});

test('SIGI_STATE ItemModule author references resolve through UserModule', () => {
  const fixture = {
    ItemModule: { [ITEM_A]: video({ author: 'demo.creator' }) },
    UserModule: { users: { 'demo.creator': author } },
  };
  const result = collector.extract(fixture, 'https://www.tiktok.com/@demo.creator');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].author.nickname, 'Fixture Creator');
  assert.equal(result.items[0].author.region, 'US');
});

test('API records using only author ID resolve and explicit region enriches sparse authors', () => {
  const fixture = {
    itemList: [
      video({ author: undefined, authorId: USER_A }),
      video({ id: ITEM_B, author: { id: USER_A, uniqueId: 'demo.creator' } }),
    ],
    userInfo: { user: author },
  };
  const result = collector.extract(fixture, 'https://www.tiktok.com/@demo.creator');
  assert.equal(result.items.length, 2);
  assert.ok(result.items.every((item) => item.author.region === 'US'));
  assert.ok(result.items.every((item) => item.author.nickname === 'Fixture Creator'));
});

test('unknown metrics stay null; zero survives statsV2 string fields', () => {
  const record = collector.normalizeItem(
    video({ stats: undefined, statsV2: { playCount: '5000', diggCount: '0', commentCount: null } }),
  );
  assert.deepEqual(record.stats, {
    views: 5000,
    likes: 0,
    comments: null,
    shares: null,
    saves: null,
  });
  assert.equal(collector.number(false), null);
  assert.equal(collector.number(''), null);
  assert.equal(collector.number('not available'), null);
  assert.equal(collector.number('1.2M'), 1200000);
  assert.equal(collector.number('2.3万'), 23000);
  assert.equal(collector.normalizeItem(video({ statsV2: {} })).stats.views, 123456);
});

test('numeric precision loss is rejected and false comment matches are excluded', () => {
  assert.equal(collector.normalizeItem(video({ id: Number(ITEM_A) })), null);
  assert.equal(collector.normalizeItem({ id: ITEM_A, text: 'comment', diggCount: 5 }), null);
  assert.equal(collector.id('7410624923157916971'), '7410624923157916971');
  assert.equal(collector.id(-12), null);
});

test('video/item detail wrappers are traversed, and duplicate records are deduplicated', () => {
  const fixture = { itemInfo: { itemStruct: video() }, itemList: [video()] };
  assert.equal(collector.extract(fixture).items.length, 1);
});

test('duplicate sparse records preserve known fields and permit refreshed zero metrics', () => {
  const fixture = {
    itemList: [video(), video({ video: { duration: null }, stats: { playCount: 0 } })],
  };
  const result = collector.extract(fixture).items[0];
  assert.equal(result.duration, 42);
  assert.equal(result.cover, 'https://p16.example.test/cover.jpg');
  assert.equal(result.stats.views, 0);
  assert.equal(result.stats.likes, 1200);
});

test('photo posts retain ordered original images and expose kind photo', () => {
  const item = video({
    video: undefined,
    imagePost: {
      images: [
        { displayImage: { urlList: ['https://p16.example.test/1.jpg'] } },
        { displayImage: { urlList: ['https://p16.example.test/2.jpg'] } },
      ],
    },
  });
  const record = collector.normalizeItem(item);
  assert.equal(record.kind, 'photo');
  assert.deepEqual(record.images, [
    'https://p16.example.test/1.jpg',
    'https://p16.example.test/2.jpg',
  ]);
  assert.equal(record.cover, 'https://p16.example.test/1.jpg');
  assert.equal(record.duration, null);
  assert.equal(record.url, `https://www.tiktok.com/@demo.creator/photo/${ITEM_A}`);
});

test('aweme milliseconds normalize while standard web seconds are preserved', () => {
  const record = collector.normalizeItem({
    aweme_id: ITEM_A,
    create_time: 1725739200,
    author,
    video: { duration: 42500 },
    statistics: { play_count: 400 },
  });
  assert.equal(record.duration, 42.5);
  assert.equal(record.stats.views, 400);
  assert.equal(
    collector.normalizeItem(video({ createTime: 1725739200000 })).createTime,
    1725739200,
  );
});

test('post geotags, language and biography cannot become account region', () => {
  const record = collector.normalizeItem(
    video({
      author: { id: USER_A, uniqueId: 'demo.creator', language: 'en', signature: 'Paris' },
      poi: { city: 'Paris', country: 'FR' },
      locationCreated: 'FR',
    }),
  );
  assert.equal(record.author.region, null);
  assert.equal(record.author.regionSource, null);
  assert.equal(collector.normalizeAuthor({ uniqueId: 'x', countryCode: 'JP' }).region, 'JP');
});

test('creator routes exclude other creators and unknown authors; detail route selects exact ID', () => {
  const fixture = {
    itemList: [
      video(),
      video({ id: ITEM_B, author: { ...author, uniqueId: 'someone.else' } }),
      video({ id: '7410624923157916973', author: undefined }),
    ],
  };
  assert.deepEqual(
    collector.extract(fixture, 'https://www.tiktok.com/@demo.creator').items.map((item) => item.id),
    [ITEM_A],
  );
  assert.deepEqual(
    collector
      .extract(fixture, `https://www.tiktok.com/@someone.else/video/${ITEM_B}?lang=en`)
      .items.map((item) => item.id),
    [ITEM_B],
  );
  assert.equal(collector.extract(fixture, 'https://www.tiktok.com/@new.route').items.length, 0);
  assert.equal(
    collector.extract(fixture, 'https://www.tiktok.com/search?q=fixture').items.length,
    3,
  );
  assert.equal(
    collector.extract(fixture, 'https://www.tiktok.com/@demo.creator', { allItems: true }).items
      .length,
    3,
  );
});

test('a video keeps the addresses a page can actually fetch, best rendition first', () => {
  const direct = 'https://v16-webapp-prime.us.tiktok.com/video/tos/best.mp4';
  const aweme = 'https://www.tiktok.com/aweme/v1/play/?video_id=v1&tk=tt_chain_token';
  const stub = 'https://v16-webapp-prime.us.tiktok.com/video/tos/play.mp4';
  const record = collector.normalizeItem(
    video({
      video: {
        duration: 42,
        playAddr: stub,
        downloadAddr: '',
        bitrateInfo: [
          { QualityType: 20, PlayAddr: { UrlList: ['https://v16.example.test/low.mp4'] } },
          {
            QualityType: 2,
            Format: 'dash',
            PlayAddr: { UrlList: ['https://v16.example.test/dash'] },
          },
          {
            QualityType: 10,
            PlayAddr: {
              UrlList: [direct, 'https://v19-webapp-prime.us.tiktok.com/video/tos/best.mp4', aweme],
            },
          },
        ],
      },
    }),
  );
  // One direct address of the best non-DASH rendition, its re-signable form,
  // then the top-level address that alone answers with an empty stub.
  assert.deepEqual(record.downloadUrls, [direct, aweme, stub]);
  assert.equal(record.downloadUrl, direct);
  // Without rendition data the generic addresses are still kept.
  const plain = collector.normalizeItem(video());
  assert.deepEqual(plain.downloadUrls, ['https://v16.example.test/video.mp4']);
  assert.equal(plain.downloadUrl, 'https://v16.example.test/video.mp4');
});

test('media URLs reject executable protocols and authenticated URLs', () => {
  const record = collector.normalizeItem(
    video({
      video: {
        cover: 'javascript:alert(1)',
        playAddr: 'data:text/plain,hello',
        downloadAddr: 'https://user:pass@example.test/video.mp4',
      },
    }),
  );
  assert.equal(record.cover, '');
  assert.equal(record.downloadUrl, '');
  assert.deepEqual(record.downloadUrls, []);
  assert.equal(
    collector.url({ url_list: ['https://example.test/a.mp4'] }),
    'https://example.test/a.mp4',
  );
});

test('author avatars use valid fallbacks when thumbnail fields or list entries are unusable', () => {
  const a = collector.normalizeAuthor({
    uniqueId: 'demo.creator',
    avatarThumb: { urlList: [] },
    avatarMedium: {
      url_list: ['javascript:alert(1)', 'https://p16.example.test/avatar-medium.jpg'],
    },
  });
  assert.equal(a.avatar, 'https://p16.example.test/avatar-medium.jpg');
  assert.equal(
    collector.normalizeAuthor({
      uniqueId: 'demo.creator',
      avatarThumb: 'https://user:pass@example.test/avatar.jpg',
      avatarLarger: 'https://p16.example.test/avatar-large.jpg',
    }).avatar,
    'https://p16.example.test/avatar-large.jpg',
  );
  assert.equal(
    collector.normalizeAuthor({
      uniqueId: 'demo.creator',
      avatarThumb: 'data:image/png;base64,aA==',
      avatar_url: 'javascript:alert(1)',
    }).avatar,
    '',
  );
});

test('author avatars preserve normalized fields and snake_case public author payloads', () => {
  const a = collector.normalizeAuthor({
    uniqueId: 'demo.creator',
    avatar_thumb: { url_list: ['https://p16.example.test/avatar.jpg'] },
  });
  assert.equal(a.avatar, 'https://p16.example.test/avatar.jpg');
  assert.equal(collector.normalizeAuthor(a).avatar, a.avatar);
  const cyclic = { urlList: [] };
  cyclic.urlList.push(cyclic);
  assert.equal(
    collector.normalizeAuthor({ uniqueId: 'demo.creator', avatarThumb: cyclic, avatar: a.avatar })
      .avatar,
    a.avatar,
  );
});

test('only selected same-origin public-page API families are observed', () => {
  const origin = 'https://www.tiktok.com';
  assert.equal(collector.isRelevantApi('/api/post/item_list/?count=30', origin), true);
  assert.equal(
    collector.isRelevantApi({ url: 'https://www.tiktok.com/api/item/detail/' }, origin),
    true,
  );
  assert.equal(
    collector.isRelevantApi(new URL('https://www.tiktok.com/api/item/detail/'), origin),
    true,
  );
  assert.equal(collector.isRelevantApi('https://evil.test/api/post/item_list/', origin), false);
  assert.equal(collector.isRelevantApi('https://m.tiktok.com/api/post/item_list/', origin), false);
  assert.equal(collector.isRelevantApi('/api/passport/login/', origin), false);
  assert.equal(collector.isRelevantApi('/api/message/list/', origin), false);
});

test('invalid JSON, oversized JSON and traversal cycles return safely', () => {
  assert.equal(collector.parse('{bad').items.length, 0);
  assert.equal(collector.parse(' '.repeat(collector.LIMITS.bytes + 1)).items.length, 0);
  const cyclic = { itemList: [video()] };
  cyclic.self = cyclic;
  assert.equal(collector.extract(cyclic).items.length, 1);
  const huge = {
    branches: Array.from({ length: 4000 }, () => ({
      a: {},
      b: {},
      c: {},
      d: {},
      e: {},
      f: {},
      g: {},
      h: {},
    })),
  };
  const result = collector.extract(huge);
  assert.equal(result.truncated, true);
  assert.ok(result.visited <= collector.LIMITS.nodes + 1);
});

function contentHarness({ tab = 'Videos', cards = [] } = {}) {
  const fs = require('node:fs'),
    vm = require('node:vm');
  const timers = new Map(),
    listeners = {},
    messages = [],
    runtimeListeners = [];
  let nextTimer = 0;
  const state = { tab, cards };
  const selectedTab = {
    getAttribute: (name) => (name === 'data-e2e' ? `${state.tab.toLowerCase()}-tab` : ''),
    get textContent() {
      return state.tab;
    },
  };
  const card = (data) => ({
    href: `https://www.tiktok.com/@${data.handle}/video/${data.id}`,
    getClientRects: () => (data.hidden ? [] : [{}]),
    closest: () => null,
    getAttribute: () => '',
    querySelector: (selector) => {
      if (selector === 'img' || selector.includes('img,video'))
        return { alt: 'Synthetic visible card', src: 'https://example.test/cover.jpg' };
      if (selector === '[data-e2e="video-views"]') return { textContent: '1.2K' };
      return null;
    },
  });
  const document = {
    body: null,
    querySelector: () => null,
    querySelectorAll: (selector) =>
      selector.startsWith('a[href')
        ? state.cards.map(card)
        : selector.startsWith('[role="tab"]')
          ? [selectedTab]
          : [],
    addEventListener: (type, listener) => {
      listeners[`doc:${type}`] = listener;
    },
  };
  const location = {
    href: 'https://www.tiktok.com/@demo.creator',
    pathname: '/@demo.creator',
    origin: 'https://www.tiktok.com',
  };
  const window = {
    addEventListener: (type, listener) => {
      listeners[type] = listener;
    },
  };
  const chrome = {
    runtime: {
      sendMessage: async (message) => {
        messages.push(message);
        return { ok: true };
      },
      onMessage: { addListener: (listener) => runtimeListeners.push(listener) },
    },
  };
  const context = {
    window,
    document,
    location,
    chrome,
    URL,
    Date,
    Intl,
    MutationObserver: class {
      observe() {}
    },
    setTimeout: (fn, ms) => {
      const key = ++nextTimer;
      timers.set(key, { fn, ms });
      return key;
    },
    clearTimeout: (key) => timers.delete(key),
    setInterval: () => 0,
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../extension/content.js'), 'utf8'), context);
  return {
    state,
    messages,
    flush: () => {
      for (const [key, timer] of [...timers])
        if (timer.ms === 250) {
          timers.delete(key);
          timer.fn();
        }
    },
    capture: (items, profileAuthor = author) =>
      listeners.message({
        source: window,
        origin: location.origin,
        data: { channel: collector.CHANNEL, pageUrl: location.href, items, author: profileAuthor },
      }),
    rescan: () => runtimeListeners[0]({ type: 'RESCAN' }, {}, () => {}),
    navigate: (handle, cards) => {
      location.pathname = `/@${handle}`;
      location.href = `${location.origin}${location.pathname}`;
      state.cards = cards;
    },
  };
}

test('liked-tab content keeps visible cross-author records and excludes hidden recommendations', () => {
  const harness = contentHarness({
    tab: 'Liked',
    cards: [
      { id: ITEM_B, handle: 'someone.else' },
      { id: ITEM_A, handle: 'demo.creator', hidden: true },
    ],
  });
  harness.capture([
    collector.normalizeItem(video()),
    collector.normalizeItem(video({ id: ITEM_B, author: { ...author, uniqueId: 'someone.else' } })),
  ]);
  harness.flush();
  const ingest = harness.messages.at(-1);
  assert.deepEqual(
    Array.from(ingest.items, (item) => item.id),
    [ITEM_B],
  );
  assert.equal(ingest.items[0].stats.likes, 1200);
  assert.equal(ingest.reset, true);
  assert.match(ingest.scopeKey, /::liked$/);
});

test('same-path tab changes reset captured page records and restore only the new scope', () => {
  const harness = contentHarness({ tab: 'Liked', cards: [{ id: ITEM_B, handle: 'someone.else' }] });
  harness.capture([
    collector.normalizeItem(video()),
    collector.normalizeItem(video({ id: ITEM_B, author: { ...author, uniqueId: 'someone.else' } })),
  ]);
  harness.flush();
  harness.state.tab = 'Videos';
  harness.state.cards = [{ id: ITEM_A, handle: 'demo.creator' }];
  harness.rescan();
  harness.flush();
  const ingest = harness.messages.at(-1);
  assert.equal(ingest.reset, true);
  assert.match(ingest.scopeKey, /::videos$/);
  assert.deepEqual(
    Array.from(ingest.items, (item) => item.id),
    [ITEM_A],
  );
  assert.equal(ingest.items[0].stats.likes, 1200);
});

test('content SPA navigation clears former creator records even with no new cards', () => {
  const harness = contentHarness({ cards: [{ id: ITEM_A, handle: 'demo.creator' }] });
  harness.capture([collector.normalizeItem(video())]);
  harness.flush();
  harness.navigate('new.creator', []);
  harness.rescan();
  harness.flush();
  const ingest = harness.messages.at(-1);
  assert.equal(ingest.reset, true);
  assert.equal(ingest.items.length, 0);
  assert.equal(ingest.author.uniqueId, 'new.creator');
});

test('content retains same-account region when later response is sparse and clears it for changed identity', () => {
  const harness = contentHarness();
  const profile = { ...author, region: 'MX', regionSource: 'userInfo.user.region' };
  harness.capture([], profile);
  harness.flush();
  const sparse = { id: profile.id, uniqueId: profile.uniqueId, region: null, regionSource: null };
  harness.capture([], sparse);
  harness.flush();
  let ingest = harness.messages.at(-1);
  assert.equal(ingest.author.region, 'MX');
  assert.equal(ingest.author.regionSource, 'userInfo.user.region');
  assert.equal(ingest.author.nickname, 'Fixture Creator');
  harness.capture([], { ...sparse, id: '7101234567890123457' });
  harness.flush();
  ingest = harness.messages.at(-1);
  assert.equal(ingest.author.region, null);
  harness.navigate('different.creator', []);
  harness.rescan();
  harness.flush();
  assert.equal(harness.messages.at(-1).author.region, null);
});

test('region evidence separates missing creator fields from global visitor context', () => {
  const data = {
    __DEFAULT_SCOPE__: {
      'webapp.app-context': { region: 'US', language: 'en', token: 'must-not-be-copied' },
      'webapp.user-detail': {
        userInfo: { user: { id: USER_A, uniqueId: 'demo.creator', nickname: 'Fixture' } },
      },
    },
  };
  const result = collector.extract(data, 'https://www.tiktok.com/@demo.creator');
  assert.equal(result.author.region, null);
  assert.equal(result.regionEvidence.profileSeen, true);
  assert.equal(result.regionEvidence.viewerRegion, 'US');
  assert.ok(result.regionEvidence.fields.every((f) => !f.present && f.value === null));
  assert.equal(JSON.stringify(result.regionEvidence).includes('must-not-be-copied'), false);
  assert.match(result.regionEvidence.sourcePath, /webapp.user-detail/);
});

test('region evidence is account scoped and recognizes the uniqueID spelling', () => {
  const data = {
    userInfo: { user: { id: USER_A, uniqueID: 'demo.creator', countryCode: 'MX' } },
    region: 'US',
  };
  const result = collector.extract(data, 'https://www.tiktok.com/@demo.creator');
  assert.equal(result.author.region, 'MX');
  assert.equal(result.regionEvidence.fields.find((f) => f.key === 'countryCode').value, 'MX');
  assert.equal(
    collector.extract(data, 'https://www.tiktok.com/@different.creator').regionEvidence,
    null,
  );
});
