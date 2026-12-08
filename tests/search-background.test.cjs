'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  vm = require('node:vm'),
  fs = require('node:fs'),
  path = require('node:path');
const searchUrl = 'https://www.tiktok.com/search/user?q=cat&t=1',
  extensionId = 'a'.repeat(32);
const author = {
  uniqueId: 'demo.creator',
  id: '7101234567890123456',
  nickname: 'Identical nickname',
  avatar: 'https://p16-sign.tiktokcdn-us.com/avatar.jpg',
  followers: 1200,
};
function mock(options = {}) {
  const data = { local: structuredClone(options.local || {}), session: {} },
    calls = { created: [], fetch: [] },
    events = {},
    tabs = new Map([[1, { id: 1, url: searchUrl, active: true }]]);
  let listener;
  const storage = {};
  for (const kind of ['local', 'session'])
    storage[kind] = {
      async get(keys) {
        keys = typeof keys === 'string' ? [keys] : keys;
        return Object.fromEntries(
          keys.filter((k) => k in data[kind]).map((k) => [k, structuredClone(data[kind][k])]),
        );
      },
      async set(values) {
        Object.assign(data[kind], structuredClone(values));
      },
    };
  const event = (name) => ({
      addListener(fn) {
        events[name] = fn;
      },
    }),
    chrome = {
      storage,
      runtime: {
        id: extensionId,
        getURL: (p) => `chrome-extension://${extensionId}/${p}`,
        onMessage: {
          addListener(fn) {
            listener = fn;
          },
        },
        onInstalled: event('installed'),
      },
      tabs: {
        get: async (id) => structuredClone(tabs.get(id)),
        query: async () => [...tabs.values()].map((x) => structuredClone(x)),
        create: async (params) => {
          calls.created.push(params);
          const tab = { id: tabs.size + 1, ...params };
          tabs.set(tab.id, tab);
          return tab;
        },
        onRemoved: event('removed'),
        onUpdated: event('updated'),
        sendMessage: async () => {},
      },
      action: { onClicked: event('action') },
      downloads: { onChanged: event('download') },
      contextMenus: { onClicked: event('context') },
      sidePanel: {},
    };
  const ctx = vm.createContext({
    chrome,
    console,
    URL,
    TextEncoder,
    TextDecoder,
    AbortSignal,
    btoa,
    crypto: globalThis.crypto,
    setTimeout,
    clearTimeout,
    fetch: async (...args) => {
      calls.fetch.push(args);
      if (options.fetch) return options.fetch(...args);
      throw Error('offline');
    },
  });
  ctx.importScripts = (...names) => {
    for (const name of names) {
      if (name === 'local-config.js')
        ctx.CANZHAO_CONFIG = {
          bridgeUrl: 'http://127.0.0.1:18765',
          bridgeToken: 'secret-test-only',
        };
      else
        vm.runInContext(fs.readFileSync(path.join(__dirname, '../extension', name), 'utf8'), ctx);
    }
  };
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../extension/background.js'), 'utf8'), ctx);
  const sender = () => ({
    id: extensionId,
    frameId: 0,
    documentId: 'document-one',
    documentLifecycle: 'active',
    tab: { id: 1, url: searchUrl },
    url: searchUrl,
  });
  const send = (type, fields = {}, source = sender()) =>
    new Promise((resolve) =>
      listener({ type, pageUrl: tabs.get(1).url, ...fields }, source, resolve),
    );
  return {
    data,
    calls,
    chrome,
    tabs,
    events,
    sender,
    send,
    sync: (rows = [author]) => send('PAGE_SEARCH_SYNC', { authors: rows }),
  };
}
test('search sync sanitizes visible rows, state is local and favorites remain confirmed offline', async () => {
  const m = mock();
  let r = await m.sync([{ ...author, favorite: true, category: 'injected', token: 'private' }]);
  assert.equal(r.ok, true);
  assert.equal(r.authors[0].favorite, false);
  assert.equal(r.authors[0].followers, 1200);
  assert.equal(r.authors[0].category, undefined);
  assert.equal(m.calls.fetch.length, 0);
  r = await m.send('PAGE_SEARCH_FAVORITE', { handle: 'DEMO.Creator', favorite: true });
  assert.equal(r.ok, true);
  assert.equal(r.favorite, true);
  assert.equal(r.synced, false);
  assert.equal(m.data.local.library.authors[0].avatar, author.avatar);
  assert.equal(m.data.local.library.authors[0].followers, undefined);
  r = await m.send('PAGE_SEARCH_FAVORITE', { handle: author.uniqueId, favorite: false });
  assert.equal(r.favorite, false);
  assert.equal(m.data.local.library.authors[0].favorite, false);
  assert.ok(m.calls.fetch.every(([u]) => new URL(u).hostname === '127.0.0.1'));
  assert.equal(JSON.stringify(r).includes('secret-test-only'), false);
});
test('favorite updates preserve categories and use handle rather than identical nicknames', async () => {
  const m = mock({
    local: {
      library: {
        items: [],
        authors: [
          { ...author, category: 'keep', favorite: false },
          {
            ...author,
            id: '7101234567890123457',
            uniqueId: 'other.creator',
            category: 'other',
            favorite: true,
          },
        ],
      },
    },
  });
  await m.sync([author, { ...author, id: '7101234567890123457', uniqueId: 'other.creator' }]);
  await m.send('PAGE_SEARCH_FAVORITE', { handle: author.uniqueId, favorite: true });
  await m.send('PAGE_SEARCH_FAVORITE', { handle: author.uniqueId, favorite: false });
  assert.equal(
    m.data.local.library.authors.find((a) => a.uniqueId === author.uniqueId).category,
    'keep',
  );
  assert.equal(
    m.data.local.library.authors.find((a) => a.uniqueId === 'other.creator').favorite,
    true,
  );
  const result = await m.send('PAGE_SEARCH_STATE');
  assert.deepEqual(
    Array.from(result.authors, (x) => x.favorite),
    [false, true],
  );
});
test('search commands reject forged frames documents identities and stale q before actions', async () => {
  const m = mock();
  await m.sync();
  for (const source of [
    { ...m.sender(), frameId: 1 },
    { ...m.sender(), id: 'b'.repeat(32) },
    { ...m.sender(), url: 'https://evil.test/' },
    { ...m.sender(), documentLifecycle: 'prerender' },
  ])
    assert.equal(
      (await m.send('PAGE_SEARCH_FAVORITE', { handle: author.uniqueId, favorite: true }, source))
        .ok,
      false,
    );
  assert.equal(
    (
      await m.send(
        'PAGE_SEARCH_FAVORITE',
        { handle: author.uniqueId, favorite: true },
        { ...m.sender(), documentId: 'other-document' },
      )
    ).ok,
    false,
  );
  for (const fields of [
    { handle: 'unknown', favorite: true },
    { handle: author.uniqueId, favorite: 'true' },
  ])
    assert.equal((await m.send('PAGE_SEARCH_FAVORITE', fields)).ok, false);
  m.tabs.get(1).url = searchUrl.replace('q=cat', 'q=dog');
  assert.equal(
    (await m.send('PAGE_SEARCH_OPEN', { pageUrl: searchUrl, handle: author.uniqueId })).ok,
    false,
  );
  assert.equal((await m.send('PAGE_SEARCH_OPEN', { handle: author.uniqueId })).ok, false);
  assert.equal(m.calls.created.length, 0);
  assert.equal(m.data.local.library, undefined);
});
test('tracking changes retain current rows but q changes and tab reload clear old authority', async () => {
  const m = mock();
  await m.sync();
  m.tabs.get(1).url = searchUrl.replace('t=1', 't=999');
  m.events.updated(1, { url: m.tabs.get(1).url });
  assert.equal((await m.send('PAGE_SEARCH_STATE')).authors.length, 1);
  m.tabs.get(1).url = searchUrl.replace('q=cat', 'q=dog');
  m.events.updated(1, { url: m.tabs.get(1).url });
  assert.equal((await m.send('PAGE_SEARCH_STATE')).needsSync, true);
  await m.sync();
  m.events.updated(1, { status: 'loading' });
  assert.equal((await m.send('PAGE_SEARCH_STATE')).needsSync, true);
});
test('open uses a canonical new background tab and marks only after create succeeds', async () => {
  const m = mock();
  await m.sync();
  let r = await m.send('PAGE_SEARCH_OPEN', {
    handle: 'DEMO.Creator',
    url: 'https://evil.test',
    active: true,
  });
  assert.equal(r.ok, true);
  assert.deepEqual(structuredClone(m.calls.created), [
    { url: 'https://www.tiktok.com/@demo.creator', active: false, openerTabId: 1 },
  ]);
  assert.ok(r.lastOpenedAt > 0);
  assert.equal(r.tabId, 2);
  r = await m.send('PAGE_SEARCH_STATE');
  assert.equal(r.opened[0].uniqueId, author.uniqueId);
  for (const badCreate of [
    async () => {
      throw Error('create failed');
    },
    async () => undefined,
    async () => ({ id: -1 }),
  ]) {
    const failed = mock();
    await failed.sync();
    failed.chrome.tabs.create = badCreate;
    const response = await failed.send('PAGE_SEARCH_OPEN', { handle: author.uniqueId });
    assert.equal(response.ok, false);
    assert.equal(failed.data.local.openedProfiles, undefined);
  }
});
test('concurrent open requests share one in-flight tab creation', async () => {
  const m = mock();
  await m.sync();
  let release,
    starts = 0;
  const create = m.chrome.tabs.create;
  m.chrome.tabs.create = async (value) => {
    starts++;
    await new Promise((resolve) => (release = resolve));
    return create(value);
  };
  const a = m.send('PAGE_SEARCH_OPEN', { handle: author.uniqueId }),
    b = m.send('PAGE_SEARCH_OPEN', { handle: author.uniqueId });
  await new Promise(setImmediate);
  assert.equal(starts, 1);
  release();
  const results = await Promise.all([a, b]);
  assert.ok(results.every((x) => x.ok && x.tabId === 2));
});
test('a storage failure after creation clearly reports that the new tab already opened', async () => {
  const m = mock();
  await m.sync();
  const set = m.chrome.storage.local.set;
  m.chrome.storage.local.set = async (values) => {
    if (values.openedProfiles) throw Error('disk unavailable');
    return set(values);
  };
  const r = await m.send('PAGE_SEARCH_OPEN', { handle: author.uniqueId });
  assert.equal(r.ok, false);
  assert.match(r.error, /主页已在新标签页打开.*记录保存失败/);
  assert.equal(m.calls.created.length, 1);
  assert.equal(m.data.local.openedProfiles, undefined);
});
test('live q is rechecked immediately before tab creation and favorite persistence', async () => {
  for (const type of ['PAGE_SEARCH_OPEN', 'PAGE_SEARCH_FAVORITE']) {
    const m = mock();
    await m.sync();
    const original = m.chrome.tabs.get;
    let reads = 0;
    m.chrome.tabs.get = async (id) => {
      if (++reads === 2) m.tabs.get(1).url = searchUrl.replace('q=cat', 'q=dog');
      return original(id);
    };
    const r = await m.send(type, { handle: author.uniqueId, favorite: true });
    assert.equal(r.ok, false);
    assert.equal(m.calls.created.length, 0);
    assert.equal(m.data.local.library, undefined);
  }
});
test('opened state restores across worker restart and only current profile tabs are observed', async () => {
  const m = mock({ local: { openedProfiles: [{ uniqueId: 'past.creator', lastOpenedAt: 1000 }] } });
  m.tabs.set(2, { id: 2, url: 'https://www.tiktok.com/@demo.creator' });
  m.tabs.set(3, { id: 3, url: 'https://www.tiktok.com/@video.only/video/7101234567890123456' });
  const r = await m.sync([author, { uniqueId: 'past.creator' }, { uniqueId: 'video.only' }]);
  assert.deepEqual(Array.from(r.opened, (x) => x.uniqueId).sort(), [
    'demo.creator',
    'past.creator',
  ]);
  const restored = mock({ local: m.data.local });
  assert.equal((await restored.send('PAGE_SEARCH_STATE')).needsSync, true);
  const next = await restored.sync([author]);
  assert.equal(next.opened[0].uniqueId, author.uniqueId);
});
test('successful native profile completion and profile INGEST mark visits but detail INGEST does not', async () => {
  const m = mock();
  m.tabs.set(2, { id: 2, url: 'https://www.tiktok.com/@native.creator' });
  m.events.updated(2, { status: 'complete' });
  await new Promise(setImmediate);
  assert.equal(m.data.local.openedProfiles[0].uniqueId, 'native.creator');
  m.tabs.get(1).url = 'https://www.tiktok.com/@ingested.creator';
  let r = await m.send(
    'INGEST',
    { items: [], author: { uniqueId: 'ingested.creator' } },
    { ...m.sender(), url: m.tabs.get(1).url },
  );
  assert.equal(r.ok, true);
  assert.ok(m.data.local.openedProfiles.some((x) => x.uniqueId === 'ingested.creator'));
  m.tabs.get(1).url = 'https://www.tiktok.com/@detail.only/video/7101234567890123456';
  r = await m.send('INGEST', { items: [] }, { ...m.sender(), url: m.tabs.get(1).url });
  assert.equal(r.ok, true);
  assert.ok(!m.data.local.openedProfiles.some((x) => x.uniqueId === 'detail.only'));
});
test('favorite response reports the actual synchronized value rather than the requested boolean', async () => {
  const m = mock({
    fetch: async (input) => ({
      ok: true,
      json: async () =>
        new URL(input).pathname === '/library'
          ? { items: [], authors: [{ ...author, favorite: false }] }
          : { ok: true },
    }),
  });
  await m.sync();
  const r = await m.send('PAGE_SEARCH_FAVORITE', { handle: author.uniqueId, favorite: true });
  assert.equal(r.synced, true);
  assert.equal(r.favorite, false);
  assert.equal(m.data.local.library.authors[0].favorite, false);
});
