const { test } = require('node:test');
const assert = require('node:assert/strict');
const region = require('../extension/region.js');

const HANDLE = 'demo.creator';
const ID = '7651082504887225620';
const OTHER_ID = '7656882824774962453';
const URL = `https://www.tiktok.com/@${HANDLE}/video/${ID}`;
const video = (patch = {}) => ({
  id: ID,
  desc: 'Synthetic test fixture',
  createTime: 1781442420,
  author: { uniqueId: HANDLE },
  video: { duration: 6 },
  locationCreated: 'MX',
  ...patch,
});
const payload = (item, extra = {}) => ({
  __DEFAULT_SCOPE__: {
    'webapp.app-context': { region: 'US' },
    'webapp.video-detail': { statusCode: 0, itemInfo: { itemStruct: item } },
    ...extra,
  },
});
const html = (
  value,
  attributes = 'id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json"',
) =>
  `<!doctype html><html><head><script ${attributes}>${JSON.stringify(value)}</script></head><body>fixture</body></html>`;
const parse = (item, extra = {}) =>
  region.parse(html(payload(item, extra)), { id: ID, handle: HANDLE });
const candidate = (id, createTime, patch = {}) => ({
  id,
  url: `https://www.tiktok.com/@${HANDLE}/video/${id}`,
  author: { uniqueId: HANDLE },
  createTime,
  ...patch,
});

test('video region comes from locationCreated and preserves exact string identity', () => {
  const result = parse(video());
  assert.ok(result);
  assert.equal(result.code, 'MX');
  assert.equal(result.source, 'video-locationCreated');
  assert.equal(result.itemId, ID);
  assert.equal(typeof result.itemId, 'string');
  assert.equal(result.authorHandle, HANDLE);
  assert.equal(result.createTime, 1781442420);
  assert.equal(result.sourceUrl, URL);
});

test('accepts single-quoted hydration attributes in a different order', () => {
  const result = region.parse(
    html(
      payload(video()),
      "type='application/json' data-extra='fixture' id='__UNIVERSAL_DATA_FOR_REHYDRATION__'",
    ),
    { id: ID, handle: HANDLE },
  );
  assert.equal(result?.code, 'MX');
});

test('photo itemStruct can provide the same explicit locationCreated evidence', () => {
  const result = parse(video({ video: undefined, imagePost: { images: [] } }));
  assert.equal(result?.code, 'MX');
  assert.equal(result?.itemId, ID);
  assert.equal(result?.source, 'video-locationCreated');
});

test('app environment region alone is never creator country evidence', () => {
  assert.equal(parse(video({ locationCreated: undefined })), null);
  assert.equal(
    region.parse(html({ __DEFAULT_SCOPE__: { 'webapp.app-context': { region: 'MX' } } }), {
      id: ID,
      handle: HANDLE,
    }),
    null,
  );
});

test('unrelated recommendations cannot supply a missing detail country', () => {
  assert.equal(
    parse(video({ locationCreated: undefined }), {
      'webapp.recommend-list': {
        itemList: [
          video({ id: OTHER_ID, author: { uniqueId: 'someone_else' }, locationCreated: 'GB' }),
        ],
      },
    }),
    null,
  );
});

test('rejects video ID mismatch, including IDs indistinguishable after unsafe Number conversion', () => {
  assert.equal(parse(video({ id: OTHER_ID })), null);
  assert.equal(parse(video({ id: '7651082504887225621' })), null);
});

test('rejects a missing or mismatched author', () => {
  for (const author of [undefined, {}, { nickname: HANDLE }, { uniqueId: 'someone_else' }]) {
    assert.equal(parse(video({ author })), null);
  }
});

test('rejects missing, numeric, long, and non-country-shaped locationCreated values', () => {
  for (const locationCreated of [
    undefined,
    null,
    '',
    52,
    {},
    [],
    'Mexico',
    'MEX',
    'M',
    'M1',
    '美国',
    'US<script>',
  ]) {
    assert.equal(parse(video({ locationCreated })), null, JSON.stringify(locationCreated));
  }
});

test('parse needs a known target identity', () => {
  const source = html(payload(video()));
  for (const identity of [{}, { id: ID }, { handle: HANDLE }, { id: '', handle: HANDLE }]) {
    assert.equal(region.parse(source, identity), null);
  }
});

test('malformed JSON, absent hydration, and oversized responses fail closed', () => {
  for (const source of [
    '',
    '<html>Access unavailable</html>',
    '<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">{invalid}</script>',
    ' '.repeat(4 * 1024 * 1024 + 1) + html(payload(video())),
  ]) {
    assert.equal(region.parse(source, { id: ID, handle: HANDLE }), null);
  }
});

test('other application/json scripts do not count as TikTok hydration', () => {
  assert.equal(
    region.parse(html(payload(video()), 'id="other-data" type="application/json"'), {
      id: ID,
      handle: HANDLE,
    }),
    null,
  );
});

test('choose takes the newest works by publish time, limits to three and preserves IDs', () => {
  const items = [
    candidate('7651082504887225620', 10),
    candidate('7651082504887225621', 40, { isPinned: true }),
    candidate('7651082504887225622', 30),
    candidate('7651082504887225623', 20),
    candidate('7651082504887225624', 15),
  ];
  const chosen = region.choose(items, HANDLE);
  assert.deepEqual(
    chosen.map((x) => x.id),
    ['7651082504887225621', '7651082504887225622', '7651082504887225623'],
  );
  assert.ok(chosen.every((x) => typeof x.id === 'string'));
});

test('choose ranks a pinned work by its publish time like any other', () => {
  const chosen = region.choose(
    [candidate(ID, 100, { isPinned: true }), candidate(OTHER_ID, 10)],
    HANDLE,
  );
  assert.deepEqual(
    chosen.map((x) => x.id),
    [ID, OTHER_ID],
  );
  assert.deepEqual(
    region.choose([candidate(ID, 10), candidate(OTHER_ID, 10)], HANDLE).map((x) => x.id),
    [OTHER_ID, ID],
  );
});

test('choose excludes unrelated or unknown authors and URL author mismatches', () => {
  const chosen = region.choose(
    [
      candidate(ID, 10, { author: { uniqueId: 'someone_else' } }),
      candidate(ID, 20, { author: {} }),
      candidate(ID, 30, { url: `https://www.tiktok.com/@someone_else/video/${ID}` }),
      candidate(OTHER_ID, 5),
    ],
    HANDLE,
  );
  assert.deepEqual(
    chosen.map((x) => x.id),
    [OTHER_ID],
  );
});

test('choose rejects lookalike domains, credentials, non-HTTPS and ID/path mismatch', () => {
  const badURLs = [
    `https://www.tiktok.com.evil.test/@${HANDLE}/video/${ID}`,
    `https://www.tiktok.com@evil.test/@${HANDLE}/video/${ID}`,
    `https://user:pass@www.tiktok.com/@${HANDLE}/video/${ID}`,
    `http://www.tiktok.com/@${HANDLE}/video/${ID}`,
    `https://www.tiktok.com/@${HANDLE}/video/${OTHER_ID}`,
    `https://www.tiktok.com/@${HANDLE}/video/not-an-id`,
    `https://www.tiktok.com/@${HANDLE}/video/${ID}/unexpected`,
    'javascript:alert(1)',
  ];
  for (const url of badURLs) {
    assert.deepEqual(region.choose([candidate(ID, 10, { url })], HANDLE), [], url);
  }
});

test('choose deduplicates IDs and accepts canonical photo URLs', () => {
  const chosen = region.choose(
    [
      candidate(ID, 10),
      candidate(ID, 10),
      candidate(OTHER_ID, 20, {
        kind: 'photo',
        url: `https://www.tiktok.com/@${HANDLE}/photo/${OTHER_ID}`,
      }),
    ],
    HANDLE,
  );
  assert.deepEqual(
    chosen.map((x) => x.id),
    [OTHER_ID, ID],
  );
});

test('choose rejects missing target handles and leaves input order unchanged', () => {
  const items = [candidate(ID, 10), candidate(OTHER_ID, 20)];
  assert.deepEqual(region.choose(items, ''), []);
  assert.deepEqual(region.choose([], HANDLE), []);
  region.choose(items, HANDLE);
  assert.deepEqual(
    items.map((x) => x.id),
    [ID, OTHER_ID],
  );
});

test('avatar zone reads the storage bucket from the path, never the viewer-dependent host', () => {
  const zone = (bucket) =>
    region.avatarZone(
      `https://p16-common-sign.tiktokcdn-us.com/${bucket}/c2e21663afd98388~tplv-tiktokx-cropcenter:100:100.jpeg?x=1`,
    )?.zone;
  assert.equal(zone('tos-alisg-avt-0068'), 'APAC');
  assert.equal(zone('tos-useast5-avt-0068-tx'), 'US');
  assert.equal(zone('tos-useast8-avt-0068-tx2'), 'US');
  assert.equal(zone('tos-useast2a-avt-0068-euttp'), 'EU');
  assert.equal(zone('tos-no1a-avt-0068-no'), 'EU');
  assert.equal(zone('tos-maliva-avt-0068'), 'USEAST');
  assert.equal(zone('tos-useast2a-avt-0068-giso'), 'USEAST');
  assert.equal(zone('tos-somewhere-avt-0001'), 'unknown');
  assert.equal(
    region.avatarZone('https://p16.tiktokcdn-us.com/tos-alisg-avt-0068/abc.jpeg').bucket,
    'tos-alisg-avt-0068',
  );
});

test('avatar zone ignores default avatars, non-HTTPS and unrelated URLs', () => {
  assert.equal(
    region.avatarZone(
      'https://p16-common-sign.tiktokcdn-us.com/musically-maliva-obj/1594805258216454~tplv-tiktokx-cropcenter:100:100.jpeg',
    ).zone,
    'default',
  );
  for (const value of [
    '',
    null,
    'not a url',
    'http://p16.tiktokcdn.com/tos-alisg-avt-0068/a.jpeg',
    'https://example.com/images/a.jpeg',
  ])
    assert.equal(region.avatarZone(value), null, String(value));
});
