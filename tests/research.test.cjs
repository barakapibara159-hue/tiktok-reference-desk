'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../extension/research.js');
const UID = '7101234567890123456',
  ITEM = '7410624923157916971',
  OTHER = '7410624923157916972';
const CID = '7410624923157916973',
  RID = '7410624923157916974';
const author = { id: UID, uniqueId: 'demo.creator', secUid: 'private_identity_for_comparison' };
const pageUrl = 'https://www.tiktok.com/@demo.creator';
const detailUrl = `${pageUrl}/video/${ITEM}`;
const commenter = {
  uid: '7101234567890123457',
  unique_id: 'reader.test',
  nickname: 'Reader',
  region: 'MX',
  secUid: 'must-not-leak',
  signature: 'private-bio-not-needed',
  avatar_thumb: { url_list: ['https://example.test/avatar'] },
};
const comment = (overrides = {}) => ({
  cid: CID,
  aweme_id: ITEM,
  text: 'Fixture comment',
  user: commenter,
  digg_count: 7,
  create_time: 1725739200,
  reply_comment_total: 0,
  ...overrides,
});

test('posts pagination binds exact creator identity and strips all sensitive query fields', () => {
  const result = R.extract(
    { itemList: [{ id: ITEM, author }], hasMore: false, cursor: '12', total: 1 },
    {
      pageUrl: `${pageUrl}?loginToken=private`,
      requestUrl:
        '/api/post/item_list/?secUid=private_identity_for_comparison&msToken=must-not-leak&X-Bogus=secret',
      author,
    },
  );
  assert.equal(result.kind, 'posts');
  assert.deepEqual(result.itemIds, [ITEM]);
  assert.deepEqual(result.pagination, {
    hasMore: false,
    cursor: '12',
    total: 1,
    verifiedTarget: true,
    scope: 'posts',
  });
  assert.equal(result.requestUrl, `/api/post/item_list/?author_id=${UID}`);
  assert.equal(result.pageUrl, pageUrl);
  assert.equal(
    /must-not-leak|msToken|X-Bogus|secUid|loginToken|private_identity/.test(JSON.stringify(result)),
    false,
  );
});

test('posts reject contradictory request owner and recommendation endpoints; empty pages require exact request binding', () => {
  const body = { itemList: [{ id: ITEM, author }], hasMore: false };
  assert.equal(
    R.extract(body, { pageUrl, author, requestUrl: '/api/post/item_list/?secUid=someone_else' }),
    null,
  );
  assert.equal(R.extract(body, { pageUrl, author, requestUrl: '/api/recommend/item_list/' }), null);
  assert.equal(
    R.extract({ itemList: [], hasMore: false }, { pageUrl, requestUrl: '/api/post/item_list/' }),
    null,
  );
  assert.equal(
    R.extract(
      { itemList: [], hasMore: false },
      { pageUrl, author, requestUrl: `/api/post/item_list/?user_id=${UID}` },
    ).pagination.hasMore,
    false,
  );
  assert.equal(
    R.extract(
      { itemList: [{ id: OTHER, author: { uniqueId: 'another.creator' } }] },
      { pageUrl, requestUrl: '/api/post/item_list/' },
    ),
    null,
  );
});

test('followers require visible Followers context AND exact request target, excluding Following and unfocused requests', () => {
  const data = { userList: [{ user: commenter }], hasMore: 0, total: 1 };
  const options = {
    pageUrl,
    author,
    requestUrl: '/api/user/list/?secUid=private_identity_for_comparison',
    relation: 'followers',
  };
  const result = R.extract(data, options);
  assert.equal(result.users.length, 1);
  assert.equal(result.users[0].handle, 'reader.test');
  assert.equal(result.users[0].region, 'MX');
  assert.equal(result.pagination.verifiedTarget, true);
  for (const patch of [
    { relation: 'following' },
    { relation: '' },
    { author: null },
    { pageUrl: detailUrl },
    { requestUrl: '/api/user/list/?secUid=another' },
  ])
    assert.equal(R.extract(data, { ...options, ...patch }), null);
  assert.deepEqual(
    Object.keys(result.users[0]).sort(),
    ['id', 'handle', 'uniqueId', 'nickname', 'region', 'regionSource'].sort(),
  );
});

test('comments bind exact video, preserve comment fields and exclude unrelated records', () => {
  const result = R.extract(
    {
      comments: [comment(), comment({ cid: OTHER, aweme_id: OTHER })],
      has_more: 0,
      cursor: 20,
      total: 1,
    },
    { pageUrl: detailUrl, requestUrl: `/api/comment/list/?aweme_id=${ITEM}&msToken=secret` },
  );
  assert.equal(result.comments.length, 1);
  assert.deepEqual(result.comments[0], {
    id: CID,
    itemId: ITEM,
    parentId: '',
    text: 'Fixture comment',
    author: R.user(commenter),
    likes: 7,
    createTime: 1725739200,
    replyCount: 0,
  });
  assert.equal(
    R.extract(
      { comments: [comment()] },
      { pageUrl: detailUrl, requestUrl: `/api/comment/list/?aweme_id=${OTHER}` },
    ),
    null,
  );
  assert.equal(
    R.extract(
      { comments: [comment()] },
      { pageUrl, requestUrl: `/api/comment/list/?aweme_id=${ITEM}` },
    ),
    null,
  );
  assert.equal(
    R.extract({ comments: [] }, { pageUrl: detailUrl, requestUrl: '/api/comment/list/' }),
    null,
  );
  assert.equal(
    R.extract(
      { comments: [comment({ aweme_id: undefined })] },
      { pageUrl: detailUrl, requestUrl: '/api/comment/list/' },
    ),
    null,
  );
});

test('reply pages require item identity or a previously verified parent; nested replies keep parent linkage', () => {
  const body = { comments: [comment({ cid: RID, aweme_id: undefined })], has_more: 0 };
  const requestUrl = `/api/comment/list/reply/?comment_id=${CID}`;
  assert.equal(R.extract(body, { pageUrl: detailUrl, requestUrl }), null);
  assert.equal(
    R.extract(body, { pageUrl: detailUrl, requestUrl, parents: new Map([[CID, OTHER]]) }),
    null,
  );
  const result = R.extract(body, {
    pageUrl: detailUrl,
    requestUrl,
    parents: new Map([[CID, ITEM]]),
  });
  assert.equal(result.comments[0].parentId, CID);
  assert.equal(result.pagination.parentId, CID);
  const nested = R.extract(
    { comments: [comment({ reply_comment_total: 1, reply_comment: [comment({ cid: RID })] })] },
    { pageUrl: detailUrl, requestUrl: `/api/comment/list/?item_id=${ITEM}` },
  );
  assert.equal(nested.comments[1].parentId, CID);
});

test('hydration comment sample stays scoped and never claims pagination exhaustion', () => {
  const body = {
    __DEFAULT_SCOPE__: {
      'webapp.video-detail': {
        itemInfo: { itemStruct: { id: ITEM, author } },
        comments: [comment()],
        hasMore: false,
      },
    },
  };
  const result = R.extract(body, { pageUrl: detailUrl, author, hydration: true });
  assert.equal(result.comments.length, 1);
  assert.equal(result.pagination.hasMore, null);
  assert.equal(result.pagination.scope, 'hydration-comments');
  assert.equal(
    R.extract(body, { pageUrl: `${pageUrl}/video/${OTHER}`, author, hydration: true }),
    null,
  );
});

test('only explicit creator-post hydration can provide pagination evidence and rejected records mark truncation', () => {
  const fixture = {
    __DEFAULT_SCOPE__: {
      'webapp.user-detail': { userInfo: { user: author } },
      'webapp.user-post': { itemList: [{ id: ITEM, author }], hasMore: false },
    },
  };
  const result = R.extract(fixture, { pageUrl, hydration: true });
  assert.equal(result.kind, 'posts');
  assert.equal(result.pagination.hasMore, false);
  assert.equal(result.pagination.verifiedTarget, true);
  assert.equal(
    R.extract({ ItemModule: { [ITEM]: { id: ITEM, author } } }, { pageUrl, hydration: true }),
    null,
  );
  const mixed = R.extract(
    {
      itemList: [
        { id: ITEM, author },
        { id: OTHER, author: { uniqueId: 'another' } },
      ],
      hasMore: false,
    },
    { pageUrl, author, requestUrl: `/api/post/item_list/?user_id=${UID}` },
  );
  assert.equal(mixed.pagination.truncated, true);
});

test('public region never comes from biography, language, work location or global app context', () => {
  const fixture = {
    id: UID,
    uniqueId: 'reader',
    language: 'es',
    signature: 'México',
    locationCreated: 'MX',
    region: 'unknown',
  };
  assert.equal(R.user(fixture).region, null);
  assert.equal(R.user({ ...fixture, countryCode: 'JP' }).region, 'JP');
  assert.equal(R.user({ ...fixture, region: 'ZZ' }).region, null);
  const html = (data) =>
    `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">${JSON.stringify(data)}</script>`;
  const data = {
    __DEFAULT_SCOPE__: {
      'webapp.app-context': { region: 'US' },
      'webapp.user-detail': { userInfo: { user: { ...author, region: 'MX' } } },
    },
  };
  assert.equal(R.profileRegion(html(data), 'demo.creator').region, 'MX');
  assert.equal(R.profileRegion(html(data), 'another.creator'), null);
  delete data.__DEFAULT_SCOPE__['webapp.user-detail'].userInfo.user.region;
  assert.equal(R.profileRegion(html(data), 'demo.creator'), null);
  data.__DEFAULT_SCOPE__['webapp.user-detail'].userInfo.user = {
    uniqueID: 'demo.creator',
    country_code: 'jp',
  };
  assert.equal(R.profileRegion(html(data), 'demo.creator').region, 'JP');
  assert.equal(
    R.profileRegion('<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">bad</script>', 'demo.creator'),
    null,
  );
});

test('identity is exact handle, precise IDs are preserved, malformed/oversized responses fail closed', () => {
  const data = { userInfo: { user: author, stats: { videoCount: 20 } } };
  assert.equal(R.profileIdentity(data, pageUrl).secUid, author.secUid);
  assert.equal(R.profileIdentity(data, 'https://www.tiktok.com/@other'), null);
  assert.equal(R.id(Number(ITEM)), '');
  assert.equal(R.id(ITEM), ITEM);
  assert.equal(R.parse('{bad', {}), null);
  assert.equal(R.parse(' '.repeat(R.LIMITS.bytes + 1), {}), null);
  const error = R.extract(
    { comments: [comment()], status_code: 1 },
    { pageUrl: detailUrl, requestUrl: `/api/comment/list/?item_id=${ITEM}` },
  );
  assert.equal(error.pagination.statusCode, 1);
  assert.equal(error.comments.length, 0);
  assert.equal(R.endpoint('https://evil.test/api/comment/list/', detailUrl), null);
});

test('server truncation and numeric errors are sanitized target-bound diagnostics, never false completion', () => {
  const requestUrl = `/api/user/list/?user_id=${UID}&msToken=private-request-token`;
  const options = { pageUrl, requestUrl, author, relation: 'followers' };
  const limited = R.extract(
    {
      userList: [{ user: commenter }],
      hasMore: false,
      isTruncated: true,
      total: 7130,
      statusCode: 0,
    },
    options,
  );
  assert.equal(limited.pagination.isTruncated, true);
  assert.equal(limited.pagination.truncated, true);
  assert.equal(limited.pagination.total, 7130);
  assert.equal(limited.pagination.statusCode, 0);
  const error = R.extract(
    {
      statusCode: 10204,
      hasMore: false,
      statusMsg: 'private-server-message',
      token: 'private-body-token',
      data: { cookies: ['private-cookie'] },
    },
    options,
  );
  assert.equal(error.kind, 'followers');
  assert.equal(error.users.length, 0);
  assert.equal(error.pagination.statusCode, 10204);
  assert.equal(error.pagination.hasMore, null);
  assert.equal(error.pagination.verifiedTarget, true);
  for (const hidden of [
    'private-request-token',
    'private-server-message',
    'private-body-token',
    'private-cookie',
    'statusMsg',
    'cookies',
  ])
    assert.equal(JSON.stringify(error).includes(hidden), false);
  assert.equal(
    R.extract(
      { statusCode: 10204 },
      { ...options, requestUrl: '/api/user/list/?user_id=999999999' },
    ),
    null,
  );
  assert.equal(R.extract({ statusCode: 10204 }, { ...options, relation: 'following' }), null);
  assert.equal(
    R.extract({ statusCode: 10204 }, { ...options, requestUrl: '/api/user/list/', author: null }),
    null,
  );
  const postError = R.extract(
    { statusCode: 10204, hasMore: false },
    { pageUrl, requestUrl: `/api/post/item_list/?user_id=${UID}`, author },
  );
  assert.equal(postError.pagination.statusCode, 10204);
  assert.equal(postError.pagination.hasMore, null);
  assert.equal(postError.itemIds.length, 0);
});

test('collector passively publishes sanitized comments/followers without changing the fetch result', async () => {
  const { JSDOM } = require('jsdom');
  const C = require('../extension/collector.js');
  const dom = new JSDOM(
    `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">${JSON.stringify({ userInfo: { user: author } })}</script><div role="dialog"><h2>Followers</h2></div>`,
    { url: pageUrl },
  );
  const win = dom.window,
    messages = [];
  win.HTMLElement.prototype.getClientRects = function () {
    return [{}];
  };
  win.CanzhaoResearch = R;
  let body = { userList: [{ user: commenter }], hasMore: false };
  const response = {
    ok: true,
    headers: { get: () => '' },
    clone: () => ({ text: async () => JSON.stringify(body) }),
  };
  win.fetch = () => Promise.resolve(response);
  win.postMessage = (message) => messages.push(message);
  C.install(win);
  assert.equal(
    await win.fetch('/api/user/list/?secUid=private_identity_for_comparison&msToken=secret'),
    response,
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  const result = messages.find(
    (message) => message.channel === R.CHANNEL && message.kind === 'followers',
  );
  assert.ok(result);
  assert.equal(result.users[0].region, 'MX');
  assert.equal(JSON.stringify(result).includes('secret'), false);
  win.close();
});
