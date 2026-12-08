'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const EXT = 'a'.repeat(32),
  UID = '7101234567890123456',
  ITEM = '7410624923157916971',
  OTHER = '7410624923157916972',
  CID = '7410624923157916973';
const pageUrl = 'https://www.tiktok.com/@demo.creator';
const author = { id: UID, uniqueId: 'demo.creator', nickname: 'Fixture' };
const raw = {
  id: ITEM,
  url: `${pageUrl}/video/${ITEM}`,
  author,
  kind: 'video',
  description: 'Canonical caption',
  stats: { views: 100, likes: 10 },
  source: 'page-json',
};
const audience = () => ({ users: [], comments: [], coverage: { complete: false, collected: 0 } });
const script = (data) =>
  `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">${JSON.stringify(data)}</script>`;

function mock({ html, jobs = [] } = {}) {
  const data = { local: {}, session: {} },
    calls = [],
    noop = { addListener() {} };
  let listener,
    currentUrl = pageUrl;
  const storage = {};
  for (const kind of ['local', 'session'])
    storage[kind] = {
      async get(keys) {
        return Object.fromEntries(
          (typeof keys === 'string' ? [keys] : keys)
            .filter((key) => key in data[kind])
            .map((key) => [key, structuredClone(data[kind][key])]),
        );
      },
      async set(value) {
        Object.assign(data[kind], structuredClone(value));
      },
    };
  const chrome = {
    storage,
    runtime: {
      id: EXT,
      getURL: (value) => `chrome-extension://${EXT}/${value}`,
      onMessage: {
        addListener: (fn) => {
          listener = fn;
        },
      },
      onInstalled: noop,
    },
    tabs: {
      get: async (id) => ({ id, url: currentUrl }),
      query: async () => [{ id: 1, url: currentUrl }],
      onRemoved: noop,
    },
    downloads: { onChanged: noop },
    action: { onClicked: noop },
    contextMenus: { onClicked: noop },
    sidePanel: {},
  };
  const fetch = async (input, init = {}) => {
    const url = new URL(input),
      body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url: url.href, path: url.pathname, init, body });
    if (url.hostname === 'www.tiktok.com')
      return {
        ok: true,
        headers: { get: () => null },
        text: async () =>
          html
            ? html(url)
            : script({
                __DEFAULT_SCOPE__: {
                  'webapp.video-detail': {
                    itemInfo: {
                      itemStruct: {
                        id: url.pathname.split('/').pop(),
                        author,
                        video: { playAddr: 'https://v16-webapp-prime.us.tiktok.com/canonical.mp4' },
                      },
                    },
                  },
                },
              }),
      };
    const result =
      url.pathname === '/research/jobs'
        ? {
            jobs: jobs.length
              ? jobs
              : [
                  {
                    id: 'research1',
                    type: 'research',
                    scope: body.scope,
                    mode: body.mode,
                    status: 'queued',
                  },
                ],
          }
        : url.pathname === '/jobs'
          ? { jobs }
          : url.pathname === '/health'
            ? { ok: true, tools: { codex: true } }
            : url.pathname === '/library'
              ? { items: [], authors: [] }
              : { ok: true };
    return { ok: true, json: async () => structuredClone(result) };
  };
  let now = Date.now();
  class ClockDate extends Date {
    static now() {
      return now;
    }
  }
  const ctx = vm.createContext({
    chrome,
    console,
    URL,
    TextEncoder,
    TextDecoder,
    AbortSignal,
    btoa,
    crypto: globalThis.crypto,
    fetch,
    setTimeout,
    clearTimeout,
    Date: ClockDate,
  });
  ctx.importScripts = (...names) =>
    names.forEach((name) => {
      if (name === 'local-config.js')
        ctx.CANZHAO_CONFIG = {
          bridgeUrl: 'http://127.0.0.1:18765',
          bridgeToken: 'secret-test-token',
        };
      else {
        vm.runInContext(fs.readFileSync(path.join(__dirname, '../extension', name), 'utf8'), ctx);
        if (name === 'traffic.js') {
          const create = ctx.CanzhaoTraffic.createScheduler;
          ctx.CanzhaoTraffic.createScheduler = (options) =>
            create({ ...options, minInterval: 0, maxInterval: 0 });
        }
      }
    });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../extension/background.js'), 'utf8'), ctx);
  const sender = () => ({ id: EXT, frameId: 0, url: currentUrl, tab: { id: 1, url: currentUrl } });
  const send = (type, fields = {}, overrideSender) =>
    new Promise((resolve) =>
      listener({ type, pageUrl: currentUrl, ...fields }, overrideSender || sender(), resolve),
    );
  return {
    data,
    calls,
    chrome,
    send,
    sender,
    advance: (milliseconds) => {
      now += milliseconds;
    },
    setUrl: (value) => {
      currentUrl = value;
    },
    async seed(items = [raw]) {
      const result = await send('INGEST', { items, author, reset: true });
      assert.equal(result.ok, true);
      calls.length = 0;
    },
  };
}

test('research media and start reject unknown, other-account, invalid and stale-route item IDs before writes', async () => {
  const m = mock(),
    other = {
      ...raw,
      id: OTHER,
      url: `https://www.tiktok.com/@other.creator/video/${OTHER}`,
      author: { uniqueId: 'other.creator' },
    };
  await m.seed([raw, other]);
  for (const type of ['PAGE_RESEARCH_MEDIA', 'PAGE_RESEARCH_START'])
    for (const ids of [[OTHER], ['999999999'], [Number(ITEM)], Array(3001).fill(ITEM)]) {
      const result = await m.send(type, {
        ids,
        scope: 'account',
        mode: 'content',
        audience: audience(),
      });
      assert.equal(result.ok, false, `${type}: ${String(ids[0])}`);
    }
  assert.equal(m.calls.length, 0);
  m.setUrl('https://www.tiktok.com/@other.creator');
  const result = await m.send('PAGE_RESEARCH_MEDIA', { pageUrl, ids: [ITEM] });
  assert.equal(result.ok, false);
  assert.match(result.error, /页面已切换/);
  assert.equal(m.calls.length, 0);
});

test('research scope must match live profile/detail route and detail media rejects another video by same creator', async () => {
  const m = mock(),
    second = { ...raw, id: OTHER, url: `${pageUrl}/video/${OTHER}` };
  await m.seed([raw, second]);
  assert.equal(
    (
      await m.send('PAGE_RESEARCH_START', {
        ids: [ITEM],
        scope: 'item',
        mode: 'content',
        audience: audience(),
      })
    ).ok,
    false,
  );
  m.setUrl(raw.url);
  await m.seed([raw, second]);
  assert.equal(
    (
      await m.send('PAGE_RESEARCH_START', {
        ids: [ITEM],
        scope: 'account',
        mode: 'content',
        audience: audience(),
      })
    ).ok,
    false,
  );
  assert.equal((await m.send('PAGE_RESEARCH_MEDIA', { ids: [OTHER] })).ok, false);
  assert.equal(
    (
      await m.send('PAGE_RESEARCH_START', {
        ids: [OTHER],
        scope: 'item',
        mode: 'interaction',
        audience: audience(),
      })
    ).ok,
    false,
  );
  assert.equal(m.calls.length, 0);
});

test('media preparation hydrates canonical records and does not modify favorites, notes, tags or start a download', async () => {
  const m = mock();
  await m.seed();
  m.data.local.library = {
    items: [{ ...raw, favorite: false, tags: ['keep'], note: 'Keep note' }],
    authors: [{ ...author, favorite: true }],
    dirty: false,
  };
  const before = structuredClone(m.data.local.library);
  const result = await m.send('PAGE_RESEARCH_MEDIA', {
    ids: [ITEM],
    items: [{ ...raw, favorite: true, description: 'forged caption' }],
  });
  assert.equal(result.ok, true);
  assert.equal(result.resolved, 1);
  assert.deepEqual(m.data.local.library, before);
  const writes = m.calls.filter((call) => call.path === '/items');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].body.items[0].description, 'Canonical caption');
  assert.equal(
    writes[0].body.items[0].downloadUrl,
    'https://v16-webapp-prime.us.tiktok.com/canonical.mp4',
  );
  for (const key of ['favorite', 'note', 'tags'])
    assert.equal(key in writes[0].body.items[0], false);
  assert.equal(
    m.calls.some((call) => ['/jobs', '/research/jobs'].includes(call.path)),
    false,
  );
  const lookup = m.calls.find((call) => new URL(call.url).hostname === 'www.tiktok.com');
  assert.equal(lookup.init.credentials, 'omit');
  assert.equal(lookup.init.redirect, 'error');
  assert.equal(lookup.init.headers, undefined);
});

test('content start submits only canonical library IDs and filters job payloads returned to the page', async () => {
  const secretJob = {
    id: 'research1',
    type: 'research',
    status: 'queued',
    items: [{ secret: 'hidden-media' }],
    audience: { secret: 'hidden-audience' },
    prompt: 'hidden-prompt',
    author: { secret: 'hidden-author' },
    result: {
      reportPath: 'reports/result.md',
      analysisCompleted: false,
      items: ['hidden-result-items'],
      audience: ['hidden-result-audience'],
    },
  };
  const m = mock({ jobs: [secretJob] });
  await m.seed();
  const result = await m.send('PAGE_RESEARCH_START', {
    ids: [ITEM, ITEM],
    scope: 'account',
    mode: 'content',
    audience: audience(),
    author: { uniqueId: 'forged' },
    items: [{ id: OTHER }],
    prompt: 'Concise report',
  });
  assert.equal(result.ok, true);
  const request = m.calls.find((call) => call.path === '/research/jobs');
  assert.deepEqual(request.body.itemIds, [ITEM]);
  assert.equal(request.body.items, undefined);
  assert.equal(request.body.author.uniqueId, author.uniqueId);
  assert.equal(request.body.author.id, UID);
  assert.equal(request.body.type, 'research');
  assert.equal(
    m.calls.some((call) => call.path === '/items'),
    false,
  );
  assert.equal(result.jobs[0].result.reportPath, 'reports/result.md');
  for (const hidden of [
    'hidden-media',
    'hidden-audience',
    'hidden-prompt',
    'hidden-author',
    'hidden-result-items',
    'hidden-result-audience',
    'secret-test-token',
  ])
    assert.equal(JSON.stringify(result).includes(hidden), false);
  const state = await m.send('PAGE_STATE');
  assert.equal(state.jobs[0].items, undefined);
  assert.equal(state.jobs[0].audience, undefined);
  assert.equal(state.jobs[0].prompt, undefined);
});

test('item interaction accepts current comments and strips arbitrary commenter fields before submitting', async () => {
  const m = mock();
  m.setUrl(raw.url);
  await m.seed();
  const user = {
    id: '7101234567890123457',
    handle: 'reader',
    nickname: 'Reader',
    region: 'MX',
    secUid: 'hidden-secuid',
    token: 'hidden-token',
    email: 'hidden-email',
  };
  const comments = [
    {
      id: CID,
      itemId: ITEM,
      parentId: '',
      text: 'Fixture comment',
      author: user,
      likes: 4,
      createTime: 1725739200,
      replyCount: 0,
      extra: 'hidden-comment-extra',
    },
  ];
  const result = await m.send('PAGE_RESEARCH_START', {
    ids: [ITEM],
    scope: 'item',
    mode: 'interaction',
    audience: { users: [user], comments, coverage: { complete: false } },
  });
  assert.equal(result.ok, true);
  const request = m.calls.find((call) => call.path === '/research/jobs');
  assert.deepEqual(request.body.itemIds, [ITEM]);
  assert.equal(request.body.audience.comments[0].itemId, ITEM);
  assert.equal(request.body.audience.users[0].region, 'MX');
  assert.equal(request.body.audience.comments[0].author.handle, 'reader');
  for (const hidden of ['hidden-secuid', 'hidden-token', 'hidden-email', 'hidden-comment-extra'])
    assert.equal(JSON.stringify(request.body).includes(hidden), false);
  assert.equal(m.calls.filter((call) => call.path === '/items').length, 1);
});

test('cross-video comments and malformed/oversized audience do not reach the research queue', async () => {
  const m = mock();
  m.setUrl(raw.url);
  await m.seed();
  for (const value of [
    {
      users: [],
      comments: [{ id: CID, itemId: OTHER, text: 'Wrong video', author: { handle: 'reader' } }],
    },
    {
      users: [],
      comments: [{ id: 'unsafe', itemId: ITEM, text: 'Wrong ID', author: { handle: 'reader' } }],
    },
    { users: Array(3001).fill({ handle: 'reader' }), comments: [] },
    { users: {}, comments: [] },
  ]) {
    const result = await m.send('PAGE_RESEARCH_START', {
      ids: [ITEM],
      scope: 'item',
      mode: 'interaction',
      audience: value,
    });
    assert.equal(result.ok, false);
  }
  assert.equal(
    m.calls.some((call) => call.path === '/research/jobs'),
    false,
  );
});

test('public region lookup returns matched explicit country only, omits HTML and credentials, and caches results', async () => {
  const m = mock({
    html: (url) =>
      script({
        __DEFAULT_SCOPE__: {
          'webapp.app-context': { region: 'US', token: 'hidden-app-token' },
          'webapp.user-detail': {
            userInfo: {
              user: {
                id: UID,
                uniqueId: url.pathname.endsWith('reader') ? 'reader' : 'mismatched',
                region: 'MX',
                secUid: 'hidden-secuid',
                signature: 'hidden-bio',
              },
              stats: { videoCount: 0 },
            },
          },
        },
      }),
  });
  await m.seed();
  const result = await m.send('PAGE_RESEARCH_REGIONS', {
    users: [
      { id: UID, handle: 'reader', token: 'hidden-input-token' },
      { id: UID, handle: 'unknown' },
    ],
  });
  assert.equal(result.ok, true);
  assert.equal(result.users[0].region, 'MX');
  assert.equal(result.users[1].region, null);
  for (const hidden of [
    '<script',
    '__DEFAULT_SCOPE__',
    'hidden-app-token',
    'hidden-secuid',
    'hidden-bio',
    'hidden-input-token',
    'secret-test-token',
  ])
    assert.equal(JSON.stringify(result).includes(hidden), false);
  const publicCalls = m.calls.filter((call) => new URL(call.url).hostname === 'www.tiktok.com');
  assert.equal(publicCalls.length, 2);
  assert.ok(
    publicCalls.every(
      (call) =>
        call.init.credentials === 'omit' && call.init.redirect === 'error' && !call.init.headers,
    ),
  );
  const again = await m.send('PAGE_RESEARCH_REGIONS', { users: [{ id: UID, handle: 'reader' }] });
  assert.equal(again.ok, true);
  assert.equal(m.calls.length, 2);
  assert.equal(
    (await m.send('PAGE_RESEARCH_REGIONS', { users: Array(11).fill({ handle: 'reader' }) })).ok,
    false,
  );
});

test('public work references stay separate through PAGE_RESEARCH_START and successful lookups cache for one day', async () => {
  const reader = { id: UID, handle: 'reader' },
    readerAuthor = { id: UID, uniqueId: 'reader' };
  const m = mock({
    html: (url) =>
      url.pathname.startsWith('/embed/')
        ? `<script id="__FRONTITY_CONNECT_STATE__">${JSON.stringify({ source: { data: { '/embed/@reader': { userInfo: { ...readerAuthor, code: 200 }, videoList: [{ id: OTHER, authorUniqueId: 'reader' }] } } } })}</script>`
        : url.pathname.includes('/video/')
          ? script({
              __DEFAULT_SCOPE__: {
                'webapp.video-detail': {
                  itemInfo: {
                    itemStruct: { id: OTHER, author: readerAuthor, locationCreated: 'MX' },
                  },
                },
              },
            })
          : script({
              __DEFAULT_SCOPE__: {
                'webapp.user-detail': {
                  userInfo: { user: readerAuthor, stats: { videoCount: 2 } },
                },
              },
            }),
  });
  m.setUrl(raw.url);
  await m.seed();
  const response = await m.send('PAGE_RESEARCH_REGIONS', { users: [reader] });
  assert.equal(response.users[0].region, null);
  assert.equal(response.users[0].workRegion, 'MX');
  assert.equal(response.users[0].workRegionLookupStatus, 'found');
  assert.equal(m.calls.length, 3);
  m.advance(6 * 60 * 1000);
  await m.send('PAGE_RESEARCH_REGIONS', { users: [reader] });
  assert.equal(m.calls.length, 3);
  await m.send('PAGE_RESEARCH_START', {
    ids: [ITEM],
    scope: 'item',
    mode: 'interaction',
    audience: {
      users: response.users,
      comments: [{ id: CID, itemId: ITEM, text: 'Fixture', author: response.users[0] }],
    },
  });
  const body = m.calls.find((call) => call.path === '/research/jobs').body;
  for (const user of [body.audience.users[0], body.audience.comments[0].author]) {
    assert.equal(user.region, null);
    assert.equal(user.workRegion, 'MX');
    assert.equal(user.workRegionSource, 'item.locationCreated');
    assert.deepEqual(user.workRegionEvidence, {
      itemId: OTHER,
      url: `https://www.tiktok.com/@reader/video/${OTHER}`,
    });
  }
  const before = m.calls.length;
  m.advance(24 * 60 * 60 * 1000);
  await m.send('PAGE_RESEARCH_REGIONS', { users: [reader] });
  assert.equal(m.calls.length, before + 3);
});

test('failed region lookups expire in five minutes and cache identity includes numeric user ID', async () => {
  const m = mock({ html: () => '<html>Limited public response</html>' });
  await m.seed();
  const users = [{ id: UID, handle: 'reader' }];
  const first = await m.send('PAGE_RESEARCH_REGIONS', { users });
  assert.equal(first.users[0].workRegionLookupStatus, 'failed');
  await m.send('PAGE_RESEARCH_REGIONS', { users });
  assert.equal(m.calls.length, 1);
  m.advance(6 * 60 * 1000);
  await m.send('PAGE_RESEARCH_REGIONS', { users });
  assert.equal(m.calls.length, 2);
  const changed = await m.send('PAGE_RESEARCH_REGIONS', {
    users: [{ id: OTHER, handle: 'reader' }],
  });
  assert.equal(changed.users[0].workRegionLookupStatus, 'failed');
  assert.equal(m.calls.length, 2); // Shared recent HTML is revalidated against the new ID, never mistaken for a cached person.
});

test('public region lookup uses two workers and deduplicates concurrent same-user requests', async () => {
  let active = 0,
    peak = 0;
  const m = mock({
    html: async (url) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 3));
      active--;
      return script({
        __DEFAULT_SCOPE__: {
          'webapp.user-detail': {
            userInfo: {
              user: { id: UID, uniqueId: url.pathname.slice(2) },
              stats: { videoCount: 0 },
            },
          },
        },
      });
    },
  });
  await m.seed();
  const users = Array.from({ length: 10 }, (_, i) => ({
    id: UID,
    handle: `reader${Math.floor(i / 2)}`,
  }));
  const response = await m.send('PAGE_RESEARCH_REGIONS', { users });
  assert.equal(response.ok, true);
  assert.equal(response.users.length, 10);
  assert.equal(m.calls.length, 5);
  assert.ok(peak <= 2);
});

test('cancel rejects malformed, absent and non-research jobs and only sends the chosen valid job ID', async () => {
  const m = mock({
    jobs: [
      { id: 'download1', type: 'download', status: 'running' },
      { id: 'research1', type: 'research', status: 'running', audience: { private: 'hidden' } },
    ],
  });
  await m.seed();
  for (const jobId of ['../research1', 'missing', 'download1'])
    assert.equal((await m.send('PAGE_RESEARCH_CANCEL', { jobId })).ok, false);
  assert.equal(
    m.calls.some((call) => call.path === '/research/cancel'),
    false,
  );
  const result = await m.send('PAGE_RESEARCH_CANCEL', {
    jobId: 'research1',
    items: [{ id: OTHER }],
    force: true,
  });
  assert.equal(result.ok, true);
  const request = m.calls.find((call) => call.path === '/research/cancel');
  assert.deepEqual(request.body, { jobId: 'research1' });
});

test('all research commands reject untrusted iframe and other-extension senders before network requests', async () => {
  const m = mock();
  await m.seed();
  for (const type of [
    'PAGE_RESEARCH_MEDIA',
    'PAGE_RESEARCH_REGIONS',
    'PAGE_RESEARCH_START',
    'PAGE_RESEARCH_CANCEL',
  ])
    for (const invalid of [
      { ...m.sender(), frameId: 1 },
      { ...m.sender(), id: 'b'.repeat(32) },
    ]) {
      const result = await m.send(
        type,
        {
          ids: [ITEM],
          users: [],
          scope: 'account',
          mode: 'content',
          audience: audience(),
          jobId: 'research1',
        },
        invalid,
      );
      assert.equal(result.ok, false);
    }
  assert.equal(m.calls.length, 0);
});
