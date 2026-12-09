const { test } = require('node:test');
const assert = require('node:assert/strict');
// Values created inside the VM realm have other prototypes; compare plain copies.
const plain = (value) => JSON.parse(JSON.stringify(value));
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
function mock(options = {}) {
  const data = { local: {}, session: {} };
  let listener;
  const events = { addListener() {} };
  const handlers = {},
    calls = { created: [], sent: [], badges: [], downloads: [] };
  const event = (name) => ({
    addListener(fn) {
      handlers[name] = fn;
    },
  });
  const storage = {};
  for (const kind of ['local', 'session'])
    storage[kind] = {
      async get(keys) {
        keys = typeof keys === 'string' ? [keys] : keys;
        return Object.fromEntries(
          keys.filter((k) => k in data[kind]).map((k) => [k, structuredClone(data[kind][k])]),
        );
      },
      async set(p) {
        Object.assign(data[kind], structuredClone(p));
      },
    };
  const chrome = {
    storage,
    runtime: {
      id: 'a'.repeat(32),
      getURL: (p) => 'chrome-extension://' + 'a'.repeat(32) + '/' + p,
      onMessage: {
        addListener(fn) {
          listener = fn;
        },
      },
      onInstalled: events,
    },
    tabs: {
      query: async () => [{ id: 1, url: 'https://www.tiktok.com/@sample' }],
      get: async (id) => ({ id, url: 'https://www.tiktok.com/@sample' }),
      create: async (value) => calls.created.push(value),
      sendMessage: async (...args) => calls.sent.push(args),
      onRemoved: events,
    },
    downloads: {
      onChanged: events,
      download: async (value) => {
        calls.downloads.push(value);
        return 10;
      },
      search: async () => [{ state: options.downloadState || 'complete' }],
    },
    action: {
      onClicked: event('action'),
      setBadgeText: async (value) => calls.badges.push(value),
      setTitle: async () => {},
    },
    sidePanel: { open: async () => {} },
    contextMenus: { onClicked: event('menu') },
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
    fetch:
      options.fetch ||
      async function () {
        throw Error('offline');
      },
    setTimeout,
    clearTimeout,
  });
  ctx.importScripts = (...names) =>
    names.forEach((name) => {
      if (name === 'local-config.js')
        ctx.CANZHAO_CONFIG = {
          bridgeUrl: 'http://127.0.0.1:18765',
          bridgeToken: options.token ?? 'secret-test-token',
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
  const send = (msg, sender = { url: chrome.runtime.getURL('app.html') }) =>
    new Promise((resolve) => listener(msg, sender, resolve));
  return { send, data, chrome, handlers, calls };
}
const url = 'https://www.tiktok.com/@sample';
const raw = {
  id: '7678882894642810133',
  url: url + '/video/7678882894642810133',
  author: { id: 'sample', uniqueId: 'sample' },
  stats: { views: 123, likes: 5 },
  source: 'page-json',
};
test('website cannot read pairing token or issue a download', async () => {
  const m = mock();
  for (const type of ['GET_STATE', 'UPDATE_SETTINGS', 'DOWNLOAD', 'ANALYZE']) {
    const r = await m.send({ type, items: [raw] }, { url, tab: { id: 1 } });
    assert.equal(r.ok, false);
  }
});
test('route-scoped ingestion preserves IDs and supports same-route Liked reset', async () => {
  const m = mock(),
    sender = pageSender();
  assert.equal((await m.send({ type: 'INGEST', items: [raw], pageUrl: url }, sender)).ok, true);
  assert.equal(m.data.local.pages[1].items.length, 1);
  await m.send({ type: 'INGEST', items: [], pageUrl: url, reset: true }, sender);
  assert.equal(m.data.local.pages[1].items.length, 0);
});
test('wrong route or mismatched sender cannot inject records', async () => {
  const m = mock();
  await m.send(
    { type: 'INGEST', items: [raw], pageUrl: 'https://www.tiktok.com/@other' },
    pageSender(),
  );
  assert.equal(m.data.local.pages, undefined);
});
test('offline saves and note updates survive across reads, no false sync claim', async () => {
  const m = mock();
  let r = await m.send({ type: 'SAVE_ITEMS', items: [raw] });
  assert.equal(r.ok, true);
  assert.equal(r.synced, false);
  assert.equal(r.items[0].favorite, true);
  r = await m.send({
    type: 'UPDATE_ITEM',
    id: raw.id,
    patch: { note: '值得研究', tags: ['叙事'], favorite: false },
  });
  assert.equal(r.items[0].note, '值得研究');
  r = await m.send({ type: 'GET_LIBRARY' });
  assert.equal(r.items[0].favorite, false);
  assert.equal(r.items[0].tags[0], '叙事');
});
test('explicit video save re-favorites an offline tombstone without losing notes', async () => {
  const m = mock();
  await m.send({ type: 'SAVE_ITEMS', items: [raw] });
  await m.send({ type: 'UPDATE_ITEM', id: raw.id, patch: { favorite: false, note: 'keep me' } });
  let r = await m.send({ type: 'SAVE_ITEMS', items: [{ ...raw, favorite: false }] });
  assert.equal(r.items[0].favorite, true);
  assert.equal(r.items[0].note, 'keep me');
  await m.send({ type: 'UPDATE_ITEM', id: raw.id, patch: { favorite: false } });
  r = await m.send({ type: 'GET_LIBRARY' });
  assert.equal(r.items[0].favorite, false);
});
test('import preserves explicit false and legacy true instead of re-favoriting everything', async () => {
  const m = mock();
  await m.send({ type: 'SAVE_ITEMS', items: [raw] });
  let r = await m.send({
    type: 'IMPORT',
    data: { items: [{ ...raw, favorite: false }], authors: [{ ...raw.author, favorite: false }] },
  });
  assert.equal(r.items[0].favorite, false);
  assert.equal(r.authors[0].favorite, false);
  r = await m.send({ type: 'IMPORT', data: { items: [raw], authors: [] } });
  assert.equal(r.items[0].favorite, true);
});
test('offline author toggle is persistent and explicit save re-favorites it', async () => {
  const m = mock();
  let r = await m.send({ type: 'SAVE_AUTHOR', author: raw.author });
  assert.equal(r.authors[0].favorite, true);
  r = await m.send({ type: 'UPDATE_AUTHOR', id: raw.author.id, patch: { favorite: false } });
  assert.equal(r.synced, false);
  assert.equal(r.authors[0].favorite, false);
  r = await m.send({ type: 'GET_LIBRARY' });
  assert.equal(r.authors[0].favorite, false);
  r = await m.send({ type: 'SAVE_AUTHOR', author: { ...raw.author, favorite: false } });
  assert.equal(r.authors[0].favorite, true);
  assert.equal(
    (await m.send({ type: 'UPDATE_AUTHOR', id: raw.author.id, patch: { favorite: 'false' } })).ok,
    false,
  );
});
test('offline favorite tombstones reach the bridge before remote read and do not resurrect', async () => {
  let online = true;
  const remote = { items: [], authors: [] };
  const writes = [];
  const m = mock({
    fetch: async (input, init = {}) => {
      if (!online) throw Error('offline');
      const path = new URL(input).pathname,
        body = init.body ? JSON.parse(init.body) : null;
      if (path === '/items' && init.method === 'POST') {
        remote.items = body.items;
        writes.push('items');
      } else if (path === '/authors' && init.method === 'POST') {
        remote.authors = [body.author];
        writes.push('authors');
      } else if (path.startsWith('/items/') && init.method === 'PATCH') {
        Object.assign(remote.items[0], body);
      } else if (path === '/library') writes.push('read');
      return { ok: true, json: async () => structuredClone(remote) };
    },
  });
  await m.send({ type: 'SAVE_ITEMS', items: [raw] });
  await m.send({ type: 'SAVE_AUTHOR', author: raw.author });
  online = false;
  await m.send({ type: 'UPDATE_ITEM', id: raw.id, patch: { favorite: false } });
  await m.send({ type: 'UPDATE_AUTHOR', id: raw.author.id, patch: { favorite: false } });
  assert.equal(remote.items[0].favorite, true);
  assert.equal(remote.authors[0].favorite, true);
  online = true;
  writes.length = 0;
  let r = await m.send({ type: 'GET_LIBRARY' });
  assert.equal(r.synced, true);
  assert.equal(r.items[0].favorite, false);
  assert.equal(r.authors[0].favorite, false);
  assert.deepEqual(writes, ['items', 'authors', 'read']);
  r = await m.send({ type: 'GET_LIBRARY' });
  assert.equal(r.items[0].favorite, false);
  assert.equal(r.authors[0].favorite, false);
});
test('legacy missing favorite is preserved while explicit job-only records stay unselected', async () => {
  const m = mock();
  m.data.local.library = {
    items: [
      { ...raw, favorite: false },
      { ...raw, id: '7678882894642810123' },
    ],
    authors: [raw.author],
  };
  const r = await m.send({ type: 'GET_LIBRARY' });
  assert.equal(r.items[0].favorite, false);
  assert.equal(r.items[1].favorite, true);
  assert.equal(r.authors[0].favorite, true);
  await seedPage(m);
  const state = await m.send(pageMessage('PAGE_STATE'), pageSender());
  assert.deepEqual(Array.from(state.favoriteIds), ['7678882894642810123']);
});
test('connection settings reject arbitrary or credential-bearing origins', async () => {
  const m = mock();
  for (const bridgeUrl of [
    'https://evil.test',
    'http://192.168.1.1:18765',
    'http://user:pass@127.0.0.1:18765',
    'http://127.0.0.1:18765/x',
  ])
    assert.equal((await m.send({ type: 'UPDATE_SETTINGS', patch: { bridgeUrl } })).ok, false);
});
test('JSON export is round-trippable', async () => {
  const m = mock();
  const r = await m.send({ type: 'EXPORT', items: [raw] });
  const out = JSON.parse(r.text);
  assert.equal(out.items[0].id, raw.id);
  assert.equal(out.analysisPrompt, undefined);
  assert.equal((await m.send({ type: 'IMPORT', data: out })).ok, true);
});
test('entire library export preserves separately saved authors without videos', async () => {
  const m = mock();
  const author = { id: 'creator', uniqueId: 'creator', nickname: '独立收藏达人' };
  const r = await m.send({ type: 'EXPORT', items: [], authors: [author] });
  const out = JSON.parse(r.text);
  assert.equal(out.items.length, 0);
  assert.equal(out.authors[0].uniqueId, 'creator');
  const imported = await m.send({ type: 'IMPORT', data: out });
  assert.equal(imported.ok, true);
  assert.equal(imported.authors[0].uniqueId, 'creator');
});
const pageSender = (id = 1) => ({ id: 'a'.repeat(32), frameId: 0, url, tab: { id, url } });
const pageMessage = (type, fields = {}) => ({ type, pageUrl: url, ...fields });
function curationMock() {
  const remote = {
      items: [{ ...raw, favorite: true, category: '我的分类' }],
      authors: [{ ...raw.author, favorite: true, category: '作者分类' }],
    },
    requests = [];
  const jobs = new Map(),
    jobId = 'c'.repeat(24);
  const m = mock({
    fetch: async (input, init = {}) => {
      const pathname = new URL(input).pathname,
        body = init.body ? JSON.parse(init.body) : undefined;
      requests.push({ pathname, body, method: init.method });
      let value = {};
      if (pathname === '/health')
        value = { tools: { codex: true, ffmpeg: true }, libraryPath: '/test/library' };
      else if (pathname === '/library') value = remote;
      else if (pathname === '/items' && body) {
        for (const item of body.items) {
          const old = remote.items.find((x) => x.id === item.id);
          if (old) Object.assign(old, item);
          else remote.items.push(item);
        }
        value = remote;
      } else if (pathname === '/authors' && body) {
        const old = remote.authors.find((x) => x.uniqueId === body.author.uniqueId);
        if (old) Object.assign(old, body.author);
        else remote.authors.push(body.author);
        value = remote;
      } else if (pathname === '/classify/jobs') {
        const job = {
          id: jobId,
          type: 'classify',
          status: 'queued',
          kind: body.kind,
          strategy: body.strategy,
        };
        jobs.set(jobId, job);
        value = { jobs: [job] };
      } else if (pathname === '/jobs' && body) {
        const job = { id: jobId, type: body.type, status: 'queued', itemId: body.items[0].id };
        jobs.set(jobId, job);
        value = { jobs: [job] };
      } else if (pathname === '/jobs') value = { jobs: [...jobs.values()] };
      else if (pathname.startsWith('/jobs/')) value = { job: jobs.get(pathname.split('/').pop()) };
      else if (pathname === '/ai/cancel') {
        jobs.get(body.jobId).status = 'cancelled';
        value = { ok: true };
      } else throw Error('unexpected request ' + pathname);
      return { ok: true, json: async () => structuredClone(value) };
    },
  });
  return { ...m, remote, requests, jobs, jobId };
}
test('AI classification submits selected saved IDs without changing manual categories', async () => {
  const m = curationMock();
  await seedPage(m);
  const r = await m.send(
    pageMessage('PAGE_AI_CLASSIFY', { kind: 'items', ids: [raw.id], strategy: 'existing' }),
    pageSender(),
  );
  assert.equal(r.ok, true);
  assert.equal(r.jobs[0].type, 'classify');
  assert.equal(r.jobs[0].kind, 'items');
  assert.deepEqual(m.requests.find((x) => x.pathname === '/classify/jobs').body, {
    kind: 'items',
    ids: [raw.id],
    strategy: 'existing',
  });
  assert.equal(m.remote.items[0].category, '我的分类');
});
test('AI classification rejects forged, missing, unfavorited and oversized selections before enqueue', async () => {
  const m = curationMock();
  await seedPage(m);
  const fields = { kind: 'items', ids: [raw.id], strategy: 'existing' };
  for (const bad of [
    { ids: [] },
    { ids: Array(101).fill(raw.id) },
    { ids: ['99999'] },
    { kind: 'jobs' },
    { strategy: 'any' },
    { prompt: 'override' },
    { items: [raw] },
    { author: raw.author },
  ]) {
    assert.equal(
      (await m.send(pageMessage('PAGE_AI_CLASSIFY', { ...fields, ...bad }), pageSender())).ok,
      false,
    );
  }
  m.remote.items[0].favorite = false;
  assert.equal((await m.send(pageMessage('PAGE_AI_CLASSIFY', fields), pageSender())).ok, false);
  assert.equal(
    m.requests.some((x) => x.pathname === '/classify/jobs'),
    false,
  );
});
test('author classification reuses at most 12 matching cached works and never fetches profiles', async () => {
  const m = curationMock();
  await seedPage(m);
  m.remote.authors[0].id = '7101234567890123456';
  m.data.local.pages[1].items = Array.from({ length: 16 }, (_, i) => ({
    ...raw,
    id: String(7678882894642811000n + BigInt(i)),
    url: url + '/video/' + String(7678882894642811000n + BigInt(i)),
    author: { ...raw.author, id: i === 0 ? '7101234567890123457' : '7101234567890123456' },
  }));
  const r = await m.send(
    pageMessage('PAGE_AI_CLASSIFY', { kind: 'authors', ids: ['@SAMPLE'], strategy: 'fresh' }),
    pageSender(),
  );
  assert.equal(r.ok, true);
  const writes = m.requests.filter((x) => x.pathname === '/items');
  assert.equal(writes.length, 12);
  assert.equal(
    writes.some((x) => x.body.items[0].author.id === '7101234567890123457'),
    false,
  );
  assert.equal(
    writes.some((x) => 'favorite' in x.body.items[0]),
    false,
  );
  assert.deepEqual(m.requests.find((x) => x.pathname === '/classify/jobs').body.ids, ['sample']);
});
test('copywriting accepts only known items and returns a scoped job without arbitrary supplied media', async () => {
  const m = curationMock();
  m.remote.items[0].downloadUrl = 'https://v16-webapp-prime.us.tiktok.com/video.mp4';
  await seedPage(m);
  m.data.local.pages[1].items = [];
  for (const bad of [{ id: '99999' }, { id: raw.id, items: [raw] }, { id: '../secret' }])
    assert.equal((await m.send(pageMessage('PAGE_COPYWRITING', bad), pageSender())).ok, false);
  const r = await m.send(pageMessage('PAGE_COPYWRITING', { id: raw.id }), pageSender());
  assert.equal(r.ok, true);
  assert.equal(r.jobs[0].type, 'copywriting');
  assert.equal(m.requests.find((x) => x.pathname === '/jobs' && x.body).body.items[0].id, raw.id);
  assert.equal(m.remote.items[0].favorite, true);
  assert.equal(m.remote.items[0].category, '我的分类');
});
test('AI job reads and cancellation validate job type and exact IDs, exposing only selected copywriting result', async () => {
  const m = curationMock();
  await seedPage(m);
  m.jobs.set(m.jobId, {
    id: m.jobId,
    type: 'copywriting',
    itemId: raw.id,
    status: 'done',
    privateToken: 'no',
    result: {
      copywriting: { itemId: raw.id, caption: { text: 'actual' } },
      counts: { requested: 1 },
    },
  });
  const r = await m.send(pageMessage('PAGE_AI_JOB', { jobId: m.jobId }), pageSender());
  assert.equal(r.ok, true);
  assert.equal(r.job.result.copywriting.caption.text, 'actual');
  assert.equal(r.job.privateToken, undefined);
  assert.equal(
    (await m.send(pageMessage('PAGE_STATE'), pageSender())).jobs[0].result.copywriting,
    undefined,
  );
  for (const id of ['../secret', 'a'.repeat(23), 'd'.repeat(24)])
    assert.equal((await m.send(pageMessage('PAGE_AI_JOB', { jobId: id }), pageSender())).ok, false);
  m.jobs.get(m.jobId).type = 'download';
  assert.equal(
    (await m.send(pageMessage('PAGE_AI_CANCEL', { jobId: m.jobId }), pageSender())).ok,
    false,
  );
  m.jobs.get(m.jobId).type = 'classify';
  assert.equal(
    (await m.send(pageMessage('PAGE_AI_CANCEL', { jobId: m.jobId }), pageSender())).ok,
    true,
  );
  assert.equal(m.jobs.get(m.jobId).status, 'cancelled');
});
test('fresh server AI labels and copywriting win over stale browser cache', async () => {
  const m = curationMock();
  await seedPage(m);
  m.data.local.library = {
    items: [
      {
        ...raw,
        favorite: true,
        aiCategory: { label: '旧' },
        copywriting: { itemId: raw.id, caption: { text: '旧' } },
      },
    ],
    authors: [],
  };
  m.remote.items[0].aiCategory = { label: '新', status: 'classified' };
  m.remote.items[0].copywriting = { itemId: raw.id, caption: { text: '新文案' } };
  const r = await m.send(pageMessage('PAGE_LIBRARY'), pageSender());
  assert.equal(r.items[0].aiCategory.label, '新');
  assert.equal(r.items[0].copywriting.caption.text, '新文案');
  assert.equal(r.items[0].category, '我的分类');
});
test('new curation commands retain trusted top-frame and live route checks', async () => {
  const m = curationMock();
  await seedPage(m);
  for (const type of ['PAGE_AI_CLASSIFY', 'PAGE_COPYWRITING', 'PAGE_AI_JOB', 'PAGE_AI_CANCEL']) {
    const msg = pageMessage(type, {
      kind: 'items',
      ids: [raw.id],
      id: raw.id,
      strategy: 'existing',
      jobId: m.jobId,
    });
    for (const sender of [
      { ...pageSender(), frameId: 1 },
      { ...pageSender(), id: 'b'.repeat(32) },
      { ...pageSender(), url: 'https://evil.test' },
    ])
      assert.equal((await m.send(msg, sender)).ok, false);
  }
  assert.equal(m.requests.length, 0);
});
test('library categories edit saved authors independently of the open profile and persist offline', async () => {
  const m = mock();
  await seedPage(m);
  await m.send({
    type: 'SAVE_AUTHOR',
    author: { id: 'other', uniqueId: 'other', nickname: 'Other' },
  });
  await m.send({ type: 'SAVE_ITEMS', items: [raw] });
  let r = await m.send(
    pageMessage('PAGE_LIBRARY_UPDATE', {
      kind: 'author',
      id: 'other',
      patch: { category: '  剧情参考  ' },
    }),
    pageSender(),
  );
  assert.equal(r.ok, true);
  assert.equal(r.synced, false);
  assert.equal(r.authors[0].category, '剧情参考');
  r = await m.send(
    pageMessage('PAGE_LIBRARY_UPDATE', {
      kind: 'item',
      id: raw.id,
      patch: { category: '剧情参考' },
    }),
    pageSender(),
  );
  assert.equal(r.ok, true);
  assert.equal(r.items[0].category, '剧情参考');
  r = await m.send(pageMessage('PAGE_LIBRARY'), pageSender());
  assert.equal(r.items[0].category, r.authors[0].category);
  assert.equal(JSON.stringify(r).includes('secret-test-token'), false);
  r = await m.send(
    pageMessage('PAGE_LIBRARY_UPDATE', { kind: 'author', id: 'other', patch: { category: '' } }),
    pageSender(),
  );
  assert.equal(r.authors[0].category, '');
  assert.equal(r.items[0].category, '剧情参考');
});
test('library category edits reject unknown, removed, forged, oversized and wrong-origin requests', async () => {
  const m = mock();
  await seedPage(m);
  await m.send({ type: 'SAVE_ITEMS', items: [raw] });
  const valid = { kind: 'item', id: raw.id, patch: { category: '参考' } };
  for (const fields of [
    { ...valid, id: 'unknown' },
    { ...valid, kind: 'jobs' },
    { ...valid, patch: { category: 3 } },
    { ...valid, patch: { category: 'x'.repeat(81) } },
    { ...valid, patch: { category: '参考', favorite: false } },
  ])
    assert.equal(
      (await m.send(pageMessage('PAGE_LIBRARY_UPDATE', fields), pageSender())).ok,
      false,
    );
  assert.equal(
    (await m.send(pageMessage('PAGE_LIBRARY_UPDATE', valid), { ...pageSender(), frameId: 1 })).ok,
    false,
  );
  assert.equal(
    (
      await m.send(pageMessage('PAGE_LIBRARY_UPDATE', valid), {
        ...pageSender(),
        url: 'https://evil.test/',
      })
    ).ok,
    false,
  );
  await m.send({ type: 'UPDATE_ITEM', id: raw.id, patch: { favorite: false } });
  assert.equal((await m.send(pageMessage('PAGE_LIBRARY_UPDATE', valid), pageSender())).ok, false);
  assert.equal(m.data.local.library.items[0].category, undefined);
});
test('category assignments and explicit clears sync without reappearing after recapture or re-favorite', async () => {
  let online = true;
  const remote = { items: [], authors: [] };
  const m = mock({
    fetch: async (input, init = {}) => {
      if (!online) throw Error('offline');
      const path = new URL(input).pathname,
        body = init.body ? JSON.parse(init.body) : null;
      if (path === '/items' && init.method === 'POST') remote.items = body.items;
      if (path === '/authors' && init.method === 'POST') remote.authors = [body.author];
      return { ok: true, json: async () => structuredClone(remote) };
    },
  });
  await seedPage(m);
  await m.send({ type: 'SAVE_ITEMS', items: [raw] });
  await m.send({ type: 'SAVE_AUTHOR', author: raw.author });
  await m.send(
    pageMessage('PAGE_LIBRARY_UPDATE', {
      kind: 'item',
      id: raw.id,
      patch: { category: '视频参考' },
    }),
    pageSender(),
  );
  await m.send(
    pageMessage('PAGE_LIBRARY_UPDATE', {
      kind: 'author',
      id: 'sample',
      patch: { category: '作者参考' },
    }),
    pageSender(),
  );
  assert.equal(remote.items[0].category, '视频参考');
  assert.equal(remote.authors[0].category, '作者参考');
  online = false;
  await m.send({ type: 'UPDATE_ITEM', id: raw.id, patch: { favorite: false } });
  await m.send({ type: 'SAVE_ITEMS', items: [raw] });
  await m.send({ type: 'SAVE_AUTHOR', author: raw.author });
  let r = await m.send(pageMessage('PAGE_LIBRARY'), pageSender());
  assert.equal(r.items[0].category, '视频参考');
  assert.equal(r.authors[0].category, '作者参考');
  await m.send(
    pageMessage('PAGE_LIBRARY_UPDATE', { kind: 'item', id: raw.id, patch: { category: '' } }),
    pageSender(),
  );
  await m.send(
    pageMessage('PAGE_LIBRARY_UPDATE', { kind: 'author', id: 'sample', patch: { category: '' } }),
    pageSender(),
  );
  online = true;
  r = await m.send(pageMessage('PAGE_LIBRARY'), pageSender());
  assert.equal(r.synced, true);
  assert.equal(r.items[0].category, '');
  assert.equal(r.authors[0].category, '');
  assert.equal(remote.items[0].category, '');
  assert.equal(remote.authors[0].category, '');
});
test('category metadata survives JSON backup and restored saved records', async () => {
  const m = mock(),
    a = { ...raw.author, category: '作者分类' };
  const r = await m.send({
    type: 'EXPORT',
    items: [{ ...raw, category: '视频分类' }],
    authors: [a],
  });
  const backup = JSON.parse(r.text);
  assert.equal(backup.items[0].category, '视频分类');
  assert.equal(backup.authors[0].category, '作者分类');
  const restored = await m.send({ type: 'IMPORT', data: backup });
  assert.equal(restored.items[0].category, '视频分类');
  assert.equal(restored.authors[0].category, '作者分类');
});
async function seedPage(m, items = [raw], id = 1) {
  await m.send({ type: 'INGEST', items, pageUrl: url, author: raw.author }, pageSender(id));
}
test('inline state is scoped to sender tab and never exposes connection secrets', async () => {
  const m = mock({
    fetch: async (input) => ({
      ok: true,
      json: async () =>
        String(input).endsWith('/health')
          ? {
              ok: true,
              libraryPath: '/private/library',
              bridgeToken: 'should-not-leak',
              tools: { codex: true, token: 'hidden' },
            }
          : {
              jobs: [
                {
                  id: 'job1',
                  status: 'done',
                  item: raw,
                  prompt: 'private prompt',
                  result: { path: 'media/1/first-frame.jpg', token: 'hidden' },
                },
              ],
            },
    }),
  });
  const second = { ...raw, id: '7678882894642810111', url: url + '/video/7678882894642810111' };
  await seedPage(m);
  await seedPage(m, [second], 2);
  const r = await m.send(pageMessage('PAGE_STATE'), pageSender(2));
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].id, second.id);
  assert.equal(r.bridge.connected, true);
  assert.equal(r.bridge.tools.codex, true);
  const text = JSON.stringify(r);
  for (const secret of [
    'secret-test-token',
    'should-not-leak',
    'private/library',
    'private prompt',
    'hidden',
  ])
    assert.equal(text.includes(secret), false);
  assert.equal(r.settings, undefined);
  assert.equal(r.jobs[0].item, undefined);
});
test('page commands reject wrong extension, non-TikTok sender, iframe, and stale route', async () => {
  const m = mock();
  await seedPage(m);
  for (const sender of [
    { ...pageSender(), id: 'b'.repeat(32) },
    { ...pageSender(), frameId: 1 },
    { ...pageSender(), url: 'https://example.com' },
    { ...pageSender(), tab: undefined },
  ])
    assert.equal((await m.send(pageMessage('PAGE_STATE'), sender)).ok, false);
  m.chrome.tabs.get = async (id) => ({ id, url: 'https://www.tiktok.com/@other' });
  const r = await m.send(
    pageMessage('PAGE_ACTION', { action: 'SAVE_ITEMS', ids: [raw.id] }),
    pageSender(),
  );
  assert.equal(r.ok, false);
  assert.match(r.error, /页面已切换/);
  assert.equal(m.data.local.library, undefined);
});
test('same-document profile-to-photo navigation ingests and downloads against the live route despite an initial sender URL', async () => {
  const m = mock();
  await seedPage(m);
  const photo = {
    ...raw,
    id: '7679980605391654164',
    kind: 'photo',
    url: url + '/photo/7679980605391654164',
    images: ['https://p16-common-sign.tiktokcdn-us.com/photo.webp'],
  };
  const sender = { ...pageSender(), documentLifecycle: 'active' };
  m.chrome.tabs.get = async (id) => ({ id, url: photo.url });
  // The profile cache is not sufficient to authorize a detail-page action.
  let r = await m.send(
    { type: 'PAGE_ACTION', action: 'DOWNLOAD', ids: [photo.id], pageUrl: photo.url },
    sender,
  );
  assert.equal(r.ok, false);
  assert.equal(m.calls.downloads.length, 0);
  r = await m.send(
    { type: 'INGEST', items: [photo], author: raw.author, pageUrl: photo.url },
    sender,
  );
  assert.equal(r.ok, true);
  assert.equal(r.count, 1);
  assert.equal(m.data.local.pages[1].pageUrl, photo.url);
  assert.deepEqual(
    m.data.local.pages[1].items.map((x) => x.id),
    [photo.id],
  );
  const state = await m.send({ type: 'PAGE_STATE', pageUrl: photo.url }, sender);
  assert.equal(state.ok, true);
  assert.equal(state.items[0].id, photo.id);
  r = await m.send(
    { type: 'PAGE_ACTION', action: 'DOWNLOAD', ids: [photo.id], pageUrl: photo.url },
    sender,
  );
  assert.equal(r.ok, true);
  assert.equal(m.calls.downloads.length, 1);
  assert.equal(m.calls.downloads[0].url, photo.images[0]);
  // Late profile requests cannot overwrite the detail cache or issue another job.
  r = await m.send({ type: 'INGEST', items: [raw], pageUrl: url, reset: true }, sender);
  assert.equal(r.ok, false);
  assert.equal(m.data.local.pages[1].pageUrl, photo.url);
  assert.deepEqual(
    m.data.local.pages[1].items.map((x) => x.id),
    [photo.id],
  );
  r = await m.send(pageMessage('PAGE_ACTION', { action: 'DOWNLOAD', ids: [raw.id] }), sender);
  assert.equal(r.ok, false);
  assert.equal(m.calls.downloads.length, 1);
});
test('ingestion and page commands share trusted top-frame, origin, identity and document lifecycle checks', async () => {
  const m = mock();
  await seedPage(m);
  const before = JSON.stringify(m.data.local.pages);
  const invalid = [
    { ...pageSender(), id: 'b'.repeat(32) },
    { ...pageSender(), id: undefined },
    { ...pageSender(), frameId: 1 },
    { ...pageSender(), frameId: undefined },
    { ...pageSender(), url: 'https://example.com/@sample' },
    { ...pageSender(), url: 'https://m.tiktok.com/@sample' },
    { ...pageSender(), tab: { id: -1 } },
    { ...pageSender(), tab: { id: '1' } },
    ...['cached', 'prerender', 'pending_deletion'].map((documentLifecycle) => ({
      ...pageSender(),
      documentLifecycle,
    })),
  ];
  for (const sender of invalid) {
    for (const message of [
      pageMessage('INGEST', { items: [], reset: true }),
      pageMessage('PAGE_STATE'),
      pageMessage('PAGE_ACTION', { action: 'SAVE_ITEMS', ids: [raw.id] }),
    ]) {
      const result = await m.send(message, sender);
      assert.equal(result.ok, false, `${message.type}: ${JSON.stringify(sender)}`);
    }
  }
  assert.equal(JSON.stringify(m.data.local.pages), before);
  assert.equal(m.data.local.library, undefined);
  assert.equal(m.calls.downloads.length, 0);
});
test('live tab identity and origin must match each request, while changed-origin caches are reset', async () => {
  const m = mock();
  await seedPage(m);
  const snapshot = JSON.stringify(m.data.local.pages);
  for (const tab of [
    { id: 2, url },
    { id: 1, url: 'https://example.com/@sample' },
    { id: 1, url: 'https://m.tiktok.com/@sample' },
  ]) {
    m.chrome.tabs.get = async () => tab;
    assert.equal(
      (await m.send(pageMessage('INGEST', { items: [], reset: true }), pageSender())).ok,
      false,
    );
    assert.equal((await m.send(pageMessage('PAGE_STATE'), pageSender())).ok, false);
  }
  assert.equal(JSON.stringify(m.data.local.pages), snapshot);
  const next = 'https://m.tiktok.com/@sample';
  m.chrome.tabs.get = async (id) => ({ id, url: next });
  // A same-path, different-origin message from the old document is rejected.
  assert.equal(
    (await m.send({ type: 'INGEST', items: [], pageUrl: next }, pageSender())).ok,
    false,
  );
  const nextSender = {
    ...pageSender(),
    url: next,
    tab: { id: 1, url: next },
    documentLifecycle: 'active',
  };
  const state = await m.send({ type: 'PAGE_STATE', pageUrl: next }, nextSender);
  assert.equal(state.ok, true);
  assert.equal(state.items.length, 0);
  const accepted = await m.send({ type: 'INGEST', items: [], pageUrl: next }, nextSender);
  assert.equal(accepted.ok, true);
  assert.equal(accepted.count, 0);
  assert.equal(m.data.local.pages[1].pageUrl, next);
});
test('inline actions resolve canonical records and reject unknown or supplied item payloads', async () => {
  const m = mock();
  await seedPage(m);
  for (const fields of [
    { ids: ['999999999'] },
    { ids: [raw.id], items: [{ ...raw, description: 'forged' }] },
    { ids: [raw.id], author: { uniqueId: 'forged' } },
  ])
    assert.equal(
      (await m.send(pageMessage('PAGE_ACTION', { action: 'SAVE_ITEMS', ...fields }), pageSender()))
        .ok,
      false,
    );
  let r = await m.send(
    pageMessage('PAGE_ACTION', { action: 'SAVE_ITEMS', ids: [raw.id] }),
    pageSender(),
  );
  assert.equal(r.ok, true);
  assert.equal(r.items[0].stats.views, 123);
  r = await m.send(
    pageMessage('PAGE_ACTION', {
      action: 'UPDATE_ITEM',
      ids: [raw.id],
      patch: {
        note: '在页面内收藏',
        favorite: false,
        downloadUrl: 'https://evil.test',
        bridgeToken: 'injected',
      },
    }),
    pageSender(),
  );
  assert.equal(r.ok, true);
  assert.equal(r.items[0].note, '在页面内收藏');
  assert.equal(r.items[0].favorite, false);
  assert.equal(r.items[0].downloadUrl, '');
  assert.equal(r.items[0].bridgeToken, undefined);
  const state = await m.send(pageMessage('PAGE_STATE'), pageSender());
  assert.equal(state.favoriteIds.length, 0);
});
test('inline author saving selects the author matching the current profile', async () => {
  const m = mock();
  await seedPage(m);
  m.data.local.pages[1].authors.unshift({ id: 'other', uniqueId: 'other' });
  const r = await m.send(pageMessage('PAGE_ACTION', { action: 'SAVE_AUTHOR' }), pageSender());
  assert.equal(r.ok, true);
  assert.equal(r.authors.length, 1);
  assert.equal(r.authors[0].uniqueId, 'sample');
});
test('inline author update is bound to the current account and ignores injected IDs and fields', async () => {
  const m = mock();
  await seedPage(m);
  await m.send({ type: 'SAVE_AUTHOR', author: raw.author });
  await m.send({ type: 'SAVE_AUTHOR', author: { id: 'other', uniqueId: 'other' } });
  const r = await m.send(
    pageMessage('PAGE_ACTION', {
      action: 'UPDATE_AUTHOR',
      id: 'other',
      patch: { favorite: false, region: 'CA' },
    }),
    pageSender(),
  );
  assert.equal(r.ok, true);
  assert.equal(r.authors.find((a) => a.uniqueId === 'sample').favorite, false);
  assert.equal(r.authors.find((a) => a.uniqueId === 'other').favorite, true);
  assert.equal(r.authors.find((a) => a.uniqueId === 'sample').region, null);
  let state = await m.send(pageMessage('PAGE_STATE'), pageSender());
  assert.equal(state.savedAuthors.find((a) => a.uniqueId === 'sample').favorite, false);
  await m.send(pageMessage('PAGE_ACTION', { action: 'SAVE_AUTHOR' }), pageSender());
  state = await m.send(pageMessage('PAGE_STATE'), pageSender());
  assert.equal(state.savedAuthors.find((a) => a.uniqueId === 'sample').favorite, true);
});
test('inline saved library actions work without adding arbitrary items to the page', async () => {
  const m = mock();
  await seedPage(m);
  await m.send({ type: 'SAVE_ITEMS', items: [raw] });
  m.data.local.pages[1].items = [];
  const r = await m.send(
    pageMessage('PAGE_ACTION', {
      action: 'UPDATE_ITEM',
      ids: [raw.id],
      patch: { note: 'library note' },
    }),
    pageSender(),
  );
  assert.equal(r.ok, true);
  assert.equal(r.items[0].note, 'library note');
  const lib = await m.send(pageMessage('PAGE_LIBRARY'), pageSender());
  assert.equal(lib.items[0].id, raw.id);
  assert.equal(lib.synced, false);
  assert.equal(lib.settings, undefined);
});
test('inline job batches reject excess IDs without partially enqueueing', async () => {
  const m = mock();
  await seedPage(m);
  const r = await m.send(
    pageMessage('PAGE_ACTION', { action: 'DOWNLOAD', ids: Array(101).fill(raw.id) }),
    pageSender(),
  );
  assert.equal(r.ok, false);
  assert.match(r.error, /100/);
  assert.equal(m.calls.downloads.length, 0);
});
test('inline asset previews require a known saved or job result path', async () => {
  let assets = 0;
  const m = mock({
    fetch: async (input) => {
      const pathname = new URL(input).pathname;
      if (pathname === '/health')
        return {
          ok: true,
          json: async () => ({ libraryPath: '/private/library', tools: { ffmpeg: true } }),
        };
      if (pathname === '/library')
        return { ok: true, json: async () => ({ items: [], authors: [] }) };
      if (pathname === '/jobs')
        return {
          ok: true,
          json: async () => ({
            jobs: [
              {
                id: 'j1',
                status: 'done',
                result: { path: '/private/library/media/7678882894642810133/first-frame.jpg' },
              },
            ],
          }),
        };
      if (pathname.startsWith('/assets/')) {
        assets++;
        return new Response(new Uint8Array([255, 216, 255]), {
          headers: { 'Content-Type': 'image/jpeg' },
        });
      }
      throw Error('unexpected fetch');
    },
  });
  await seedPage(m);
  let r = await m.send(
    pageMessage('PAGE_ASSET', { path: 'media/99999/first-frame.jpg' }),
    pageSender(),
  );
  assert.equal(r.ok, false);
  assert.equal(assets, 0);
  r = await m.send(
    pageMessage('PAGE_ASSET', {
      path: '/private/library/media/7678882894642810133/first-frame.jpg',
    }),
    pageSender(),
  );
  assert.equal(r.ok, true);
  assert.equal(r.filename, 'first-frame.jpg');
  assert.match(r.dataUrl, /^data:image\/jpeg;base64,/);
  assert.equal(assets, 1);
});
test('toolbar and context menu reveal inline tools without creating tabs', async () => {
  const m = mock();
  m.handlers.action({ id: 1, url, windowId: 4 });
  m.handlers.menu({ menuItemId: 'open-canzhao' }, { id: 1, url });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(m.calls.created.length, 0);
  assert.equal(m.calls.sent.length, 2);
  assert.equal(m.calls.sent[0][1].type, 'SHOW_INLINE');
  const r = await m.send({ type: 'OPEN_DESK' }, pageSender());
  assert.equal(r.ok, true);
  assert.equal(m.calls.created.length, 0);
  m.chrome.tabs.sendMessage = async () => {
    throw Error('not loaded');
  };
  m.handlers.action({ id: 1, url, windowId: 4 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(m.calls.created.length, 0);
  assert.equal(m.calls.badges.at(-1).text, '!');
});

test('profile region survives sparse item authors and later ingestion without crossing stable IDs', async () => {
  const m = mock(),
    sender = pageSender();
  const profile = {
    id: '7101234567890123456',
    uniqueId: 'sample',
    nickname: 'Profile name',
    region: 'MX',
    regionSource: 'userInfo.user.region',
  };
  const sparse = { ...raw, author: { id: profile.id, uniqueId: 'sample' } };
  await m.send({ type: 'INGEST', items: [sparse], author: profile, pageUrl: url }, sender);
  let saved = m.data.local.pages[1].authors.find((a) => a.uniqueId === 'sample');
  assert.equal(saved.region, 'MX');
  assert.equal(saved.regionSource, 'userInfo.user.region');
  assert.equal(saved.nickname, 'Profile name');
  await m.send({ type: 'INGEST', items: [sparse], author: sparse.author, pageUrl: url }, sender);
  saved = m.data.local.pages[1].authors.find((a) => a.uniqueId === 'sample');
  assert.equal(saved.region, 'MX');
  const result = await m.send(pageMessage('PAGE_ACTION', { action: 'SAVE_AUTHOR' }), sender);
  assert.equal(result.ok, true);
  assert.equal(result.authors[0].region, 'MX');
  // A replaced handle must not inherit a different numeric account's country.
  const replacement = { id: '7101234567890123457', uniqueId: 'sample' };
  await m.send({ type: 'INGEST', items: [], author: replacement, pageUrl: url }, sender);
  assert.equal(m.data.local.pages[1].authors.find((a) => a.uniqueId === 'sample').region, null);
});

test('page region lookup uses canonical current-account detail and caches it without setting author.region', async () => {
  const requests = [];
  const fixture =
    '<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">' +
    JSON.stringify({
      __DEFAULT_SCOPE__: {
        'webapp.app-context': { region: 'US' },
        'webapp.video-detail': {
          itemInfo: {
            itemStruct: {
              id: raw.id,
              author: { uniqueId: 'sample' },
              locationCreated: 'MX',
              createTime: 1786850000,
            },
          },
        },
      },
    }) +
    '</script>';
  const m = mock({
    fetch: async (input, init) => {
      requests.push({ url: String(input), init });
      return { ok: true, headers: { get: () => null }, text: async () => fixture };
    },
  });
  await seedPage(m);
  const result = await m.send(
    pageMessage('PAGE_REGION', { url: 'https://evil.test/arbitrary' }),
    pageSender(),
  );
  assert.equal(result.ok, true);
  assert.equal(result.reference.code, 'MX');
  assert.equal(result.reference.itemId, raw.id);
  assert.equal(result.reference.source, 'video-locationCreated');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, raw.url);
  assert.equal(requests[0].init.credentials, 'omit');
  assert.equal(requests[0].init.headers, undefined);
  assert.equal(m.data.local.pages[1].authors[0].region, null);
  const again = await m.send(pageMessage('PAGE_REGION'), pageSender());
  assert.equal(again.cached, true);
  assert.equal(requests.length, 1);
});

test('page region rejects non-current senders and ignores unbound response countries', async () => {
  let requests = 0;
  const other =
    '<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">' +
    JSON.stringify({
      __DEFAULT_SCOPE__: {
        'webapp.video-detail': {
          itemInfo: {
            itemStruct: { id: raw.id, author: { uniqueId: 'someone-else' }, locationCreated: 'CA' },
          },
        },
      },
    }) +
    '</script>';
  const m = mock({
    fetch: async () => {
      requests++;
      return { ok: true, headers: { get: () => null }, text: async () => other };
    },
  });
  await seedPage(m);
  const bad = await m.send(pageMessage('PAGE_REGION'), { ...pageSender(), id: 'b'.repeat(32) });
  assert.equal(bad.ok, false);
  assert.equal(requests, 0);
  const result = await m.send(pageMessage('PAGE_REGION'), pageSender());
  assert.equal(result.ok, true);
  assert.equal(result.status, 'unavailable');
  assert.equal(result.reference, null);
  const before = requests;
  await m.send(pageMessage('PAGE_REGION'), pageSender());
  assert.equal(requests, before);
  const cooling = await m.send(pageMessage('PAGE_REGION', { force: true }), pageSender());
  assert.equal(cooling.cached, true);
  assert.equal(requests, before);
  assert.match(cooling.message, /10 秒/);
  for (const cached of Object.values(m.data.local.regionReferences)) cached.updatedAt -= 11000;
  const retry = await m.send(pageMessage('PAGE_REGION', { force: true }), pageSender());
  assert.equal(retry.ok, true);
  assert.equal(retry.cached, undefined);
  assert.equal(requests, before); // Recent successful HTML is shared even during an explicit region rescan.
});

test('download fills exact photo and video media before enqueuing local jobs', async () => {
  const photo = {
    ...raw,
    id: '7679980605391654164',
    url: url + '/photo/7679980605391654164',
    kind: 'photo',
  };
  const details = new Map([
    [
      raw.id,
      {
        id: raw.id,
        author: { uniqueId: 'sample' },
        video: {
          downloadAddr: { urlList: [] },
          playAddr: 'https://v16-webapp-prime.us.tiktok.com/video.mp4',
        },
      },
    ],
    [
      photo.id,
      {
        id: photo.id,
        author: { uniqueId: 'sample' },
        imagePost: {
          images: [
            { imageURL: { urlList: ['https://p16-common-sign.tiktokcdn-us.com/one.webp'] } },
            { imageURL: { urlList: ['https://p16-common-sign.tiktokcdn-us.com/two.webp'] } },
          ],
        },
      },
    ],
  ]);
  const requests = [],
    enqueued = [];
  const m = mock({
    fetch: async (input, init) => {
      const u = new URL(input);
      requests.push({ url: String(input), init });
      if (u.hostname === 'www.tiktok.com') {
        const detail = details.get(u.pathname.split('/').pop());
        return {
          ok: true,
          headers: { get: () => null },
          text: async () =>
            '<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">' +
            JSON.stringify({
              __DEFAULT_SCOPE__: { 'webapp.video-detail': { itemInfo: { itemStruct: detail } } },
            }) +
            '</script>',
        };
      }
      if (u.pathname === '/jobs') {
        const body = JSON.parse(init.body);
        enqueued.push(body);
        return {
          ok: true,
          json: async () => ({
            jobs: body.items.map((i) => ({
              id: i.id,
              itemId: i.id,
              type: 'download',
              status: 'queued',
            })),
          }),
        };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  await seedPage(m, [raw, photo]);
  const result = await m.send(
    pageMessage('PAGE_ACTION', { action: 'DOWNLOAD', ids: [raw.id, photo.id] }),
    pageSender(),
  );
  assert.equal(result.ok, true);
  assert.equal(result.jobs.length, 2);
  assert.equal(enqueued.length, 1);
  assert.equal(enqueued[0].items[0].downloadUrl, details.get(raw.id).video.playAddr);
  assert.equal(enqueued[0].items[1].images.length, 2);
  assert.equal(enqueued[0].items[1].url, photo.url);
  const lookups = requests.filter((r) => new URL(r.url).hostname === 'www.tiktok.com');
  assert.equal(lookups.length, 2);
  assert.ok(
    lookups.every(
      (r) => r.init.credentials === 'omit' && r.init.redirect === 'error' && !r.init.headers,
    ),
  );
  assert.equal(lookups[1].url, url + '/video/' + photo.id);
});

test('unrelated detail cannot replace captured media and unavailable detail does not block a valid fallback', async () => {
  const captured = { ...raw, downloadUrl: 'https://v16.tiktokv.com/already-captured.mp4' };
  const m = mock({
    fetch: async (input) => {
      if (new URL(input).hostname === 'www.tiktok.com')
        return {
          ok: true,
          headers: { get: () => null },
          text: async () =>
            '<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">' +
            JSON.stringify({
              __DEFAULT_SCOPE__: {
                'webapp.video-detail': {
                  itemInfo: {
                    itemStruct: {
                      id: raw.id,
                      author: { uniqueId: 'other' },
                      video: { downloadAddr: 'https://v16.tiktokv.com/wrong.mp4' },
                    },
                  },
                },
              },
            }) +
            '</script>',
        };
      throw Error('offline');
    },
  });
  await seedPage(m, [captured]);
  const result = await m.send(
    pageMessage('PAGE_ACTION', { action: 'DOWNLOAD', ids: [raw.id] }),
    pageSender(),
  );
  assert.equal(result.ok, true);
  assert.equal(m.calls.downloads.length, 0);
  assert.deepEqual(plain(result.pageDownloads), [{ id: raw.id, urls: [captured.downloadUrl] }]);
});

test('traffic permits reject untrusted senders and expose no proxy capability', async () => {
  const m = mock();
  for (const sender of [
    { ...pageSender(), frameId: 1 },
    { ...pageSender(), id: 'b'.repeat(32) },
    { ...pageSender(), url: 'https://evil.test/' },
  ]) {
    assert.equal(
      (
        await m.send(
          pageMessage('PAGE_TRAFFIC_ACQUIRE', { requestId: 'a', endpoint: 'posts' }),
          sender,
        )
      ).ok,
      false,
    );
  }
  for (const fields of [
    { requestId: 'a', endpoint: 'comments' },
    { requestId: 'bad id', endpoint: 'posts' },
    { requestId: 7, endpoint: 'posts' },
  ])
    assert.equal(
      (await m.send(pageMessage('PAGE_TRAFFIC_ACQUIRE', fields), pageSender())).ok,
      false,
    );
  const permit = await m.send(
    pageMessage('PAGE_TRAFFIC_ACQUIRE', {
      requestId: 'a',
      endpoint: 'posts',
      url: 'https://evil.test/proxy',
      headers: { Cookie: 'forged' },
    }),
    pageSender(),
  );
  assert.equal(permit.ok, true);
  assert.ok(permit.permitId);
  const status = await m.send(pageMessage('PAGE_TRAFFIC_STATUS'), pageSender());
  assert.equal(status.active, 1);
  assert.equal(status.blockedUntil, status.cooldownUntil);
  assert.equal(m.calls.downloads.length, 0);
  assert.equal(m.calls.created.length, 0);
  assert.equal(
    (
      await m.send(
        pageMessage('PAGE_TRAFFIC_RELEASE', { permitId: permit.permitId, status: 200 }),
        pageSender(),
      )
    ).active,
    0,
  );
});

test('traffic renew release and cancel remain bound to original tab document and route after SPA navigation', async () => {
  const m = mock(),
    sender = { ...pageSender(), documentId: 'original-doc' };
  const first = await m.send(
    pageMessage('PAGE_TRAFFIC_ACQUIRE', { requestId: 'request-a', endpoint: 'posts' }),
    sender,
  );
  // One permit at a time: the second request of the same page waits in the queue.
  const second = m.send(
    pageMessage('PAGE_TRAFFIC_ACQUIRE', { requestId: 'request-b', endpoint: 'posts' }),
    sender,
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(first.ok, true);
  assert.equal((await m.send(pageMessage('PAGE_TRAFFIC_STATUS'), sender)).queued, 1);
  m.chrome.tabs.get = async (id) => ({ id, url: 'https://www.tiktok.com/@changed' });
  assert.equal(
    (
      await m.send(
        pageMessage('PAGE_TRAFFIC_ACQUIRE', { requestId: 'new', endpoint: 'posts' }),
        sender,
      )
    ).ok,
    false,
  );
  for (const forged of [
    { ...sender, documentId: 'another-doc' },
    { ...sender, tab: { id: 2 } },
  ])
    assert.equal(
      (await m.send(pageMessage('PAGE_TRAFFIC_RENEW', { permitId: first.permitId }), forged)).ok,
      false,
    );
  assert.equal(
    (await m.send(pageMessage('PAGE_TRAFFIC_RENEW', { permitId: first.permitId }), sender)).ok,
    true,
  );
  assert.equal(
    (
      await m.send(
        pageMessage('PAGE_TRAFFIC_RELEASE', { permitId: first.permitId, status: 200 }),
        sender,
      )
    ).ok,
    true,
  );
  assert.equal((await second).ok, false, 'a queued request from the old route is not granted');
  assert.equal(
    (await m.send(pageMessage('PAGE_TRAFFIC_CANCEL', { requestId: 'request-b' }), sender)).active,
    0,
  );
});

test('traffic 429 is shared across tabs and rejects waiting native signatures', async () => {
  const m = mock();
  const a = await m.send(
    pageMessage('PAGE_TRAFFIC_ACQUIRE', { requestId: 'a', endpoint: 'posts' }),
    pageSender(1),
  );
  const other = m.send(
    pageMessage('PAGE_TRAFFIC_ACQUIRE', { requestId: 'b', endpoint: 'posts' }),
    pageSender(2),
  );
  const waiting = m.send(
    pageMessage('PAGE_TRAFFIC_ACQUIRE', { requestId: 'c', endpoint: 'posts' }),
    pageSender(3),
  );
  await new Promise((resolve) => setImmediate(resolve));
  const status = await m.send(pageMessage('PAGE_TRAFFIC_STATUS'), pageSender());
  assert.equal(status.active, 1);
  assert.equal(status.queued, 2, 'only one TikTok request runs at a time across tabs');
  const result = await m.send(
    pageMessage('PAGE_TRAFFIC_RELEASE', { permitId: a.permitId, status: 429, retryAfter: '7200' }),
    pageSender(1),
  );
  assert.equal(result.ok, true);
  assert.ok(result.retryAfterMs > 7199000);
  assert.equal((await waiting).ok, false);
  assert.equal((await other).ok, false);
  assert.equal(
    (
      await m.send(
        pageMessage('PAGE_TRAFFIC_ACQUIRE', { requestId: 'd', endpoint: 'posts' }),
        pageSender(4),
      )
    ).ok,
    false,
  );
  assert.equal(m.data.local.trafficState.cooldownUntil, result.cooldownUntil);
});
test('traffic: a soft-limited post list from any tab starts the shared cooldown; plain 200 does not', async () => {
  const m = mock();
  let permit = await m.send(
    pageMessage('PAGE_TRAFFIC_ACQUIRE', { requestId: 'ok', endpoint: 'posts' }),
    pageSender(1),
  );
  let result = await m.send(
    pageMessage('PAGE_TRAFFIC_RELEASE', { permitId: permit.permitId, status: 200 }),
    pageSender(1),
  );
  assert.equal(result.retryAfterMs, 0);
  permit = await m.send(
    pageMessage('PAGE_TRAFFIC_ACQUIRE', { requestId: 'soft', endpoint: 'posts' }),
    pageSender(1),
  );
  result = await m.send(
    pageMessage('PAGE_TRAFFIC_RELEASE', {
      permitId: permit.permitId,
      status: 'soft-limit',
      retryAfter: '1',
    }),
    pageSender(1),
  );
  assert.ok(
    result.retryAfterMs >= 29000 && result.retryAfterMs <= 30000,
    'soft limit waits 30 s and ignores any Retry-After',
  );
  assert.equal(
    (
      await m.send(
        pageMessage('PAGE_TRAFFIC_ACQUIRE', { requestId: 'next', endpoint: 'posts' }),
        pageSender(2),
      )
    ).ok,
    false,
  );
  assert.equal(m.data.local.trafficState.rateStrikes, 1);
});

test('fresh identity-matched safe captured media avoids detail lookups', async () => {
  let lookups = 0;
  const m = mock({
    fetch: async (input) => {
      if (new URL(input).hostname === 'www.tiktok.com') lookups++;
      throw Error('offline');
    },
  });
  const fresh = {
    ...raw,
    downloadUrl: 'https://v16.tiktokv.com/current.mp4',
    capturedAt: new Date().toISOString(),
  };
  await seedPage(m, [fresh]);
  const result = await m.send(
    pageMessage('PAGE_ACTION', { action: 'DOWNLOAD', ids: [fresh.id] }),
    pageSender(),
  );
  assert.equal(result.ok, true);
  assert.equal(lookups, 0);
  // A video is planned for the page to fetch; Chrome never requests its address directly.
  assert.deepEqual(plain(result.pageDownloads), [{ id: fresh.id, urls: [fresh.downloadUrl] }]);
  assert.equal(m.calls.downloads.length, 0);
});

test('stale or explicitly expired captured media still performs a canonical detail check', async () => {
  for (const extra of [
    { capturedAt: new Date(Date.now() - 121000).toISOString() },
    { downloadUrl: 'https://v16.tiktokv.com/expired.mp4?x-expires=123' },
  ]) {
    let lookups = 0;
    const m = mock({
      fetch: async (input) => {
        if (new URL(input).hostname === 'www.tiktok.com') {
          lookups++;
          return {
            ok: true,
            status: 200,
            headers: { get: () => null },
            text: async () => '<html>public</html>',
          };
        }
        throw Error('offline');
      },
    });
    const captured = {
      ...raw,
      downloadUrl: 'https://v16.tiktokv.com/old.mp4',
      capturedAt: new Date().toISOString(),
      ...extra,
    };
    await seedPage(m, [captured]);
    assert.equal(
      (
        await m.send(
          pageMessage('PAGE_ACTION', { action: 'DOWNLOAD', ids: [raw.id] }),
          pageSender(),
        )
      ).ok,
      true,
    );
    assert.equal(lookups, 1);
  }
});

test('valid positive creator region cache survives older or initially empty posts', async () => {
  let lookups = 0;
  const m = mock({
    fetch: async () => {
      lookups++;
      throw Error('unexpected lookup');
    },
  });
  const author = { ...raw.author, id: '7101234567890123456' };
  const second = {
    ...raw,
    id: '7678882894642810001',
    url: url + '/video/7678882894642810001',
    author,
  };
  await m.send(pageMessage('INGEST', { items: [second], author }), pageSender());
  m.data.local.regionReferences = {
    ['sample:' + author.id]: {
      status: 'found',
      reference: {
        code: 'MX',
        source: 'video-locationCreated',
        sourceUrl: raw.url,
        itemId: raw.id,
      },
      candidateId: raw.id,
      updatedAt: Date.now() - 20000,
      expiresAt: Date.now() + 60000,
    },
  };
  const result = await m.send(pageMessage('PAGE_REGION'), pageSender());
  assert.equal(result.cached, true);
  assert.equal(result.reference.itemId, raw.id);
  assert.equal(lookups, 0);
  await m.send(pageMessage('INGEST', { items: [], author, reset: true }), pageSender());
  assert.equal((await m.send(pageMessage('PAGE_REGION'), pageSender())).cached, true);
  assert.equal(lookups, 0);
});

test('extension-only install: saving and editing a favorite does not ask for the local library', async () => {
  const m = mock({ token: '' });
  await seedPage(m);
  let r = await m.send(
    pageMessage('PAGE_ACTION', { action: 'SAVE_ITEMS', ids: [raw.id] }),
    pageSender(),
  );
  assert.equal(r.ok, true);
  assert.equal(r.items[0].favorite, true);
  assert.equal(r.warning, undefined);
  r = await m.send(
    pageMessage('PAGE_ACTION', {
      action: 'UPDATE_ITEM',
      ids: [raw.id],
      patch: { category: '卡片分类' },
    }),
    pageSender(),
  );
  assert.equal(r.ok, true);
  assert.equal(r.items[0].category, '卡片分类');
  assert.equal(r.warning, undefined);
});

test('card category picker: offline PAGE_ACTION save plus manual category survives cancel, re-save and later sync', async () => {
  let online = false;
  const remote = { items: [], authors: [] },
    patches = [];
  const m = mock({
    fetch: async (input, init = {}) => {
      if (!online) throw Error('offline');
      const path = new URL(input).pathname,
        body = init.body ? JSON.parse(init.body) : null;
      if (path === '/items' && init.method === 'POST') remote.items = body.items;
      if (path.startsWith('/items/') && init.method === 'PATCH') {
        patches.push(body);
        Object.assign(remote.items[0], body);
      }
      return { ok: true, json: async () => structuredClone(remote) };
    },
  });
  await seedPage(m);
  let r = await m.send(
    pageMessage('PAGE_ACTION', { action: 'SAVE_ITEMS', ids: [raw.id] }),
    pageSender(),
  );
  assert.equal(r.ok, true);
  assert.equal(r.items[0].favorite, true);
  r = await m.send(
    pageMessage('PAGE_ACTION', {
      action: 'UPDATE_ITEM',
      ids: [raw.id],
      patch: { category: '  卡片分类  ' },
    }),
    pageSender(),
  );
  assert.equal(r.ok, true);
  assert.match(r.warning, /等待本地连接同步/);
  assert.equal(r.items[0].category, '卡片分类');
  assert.equal(r.items[0].aiCategory, undefined);
  assert.equal(
    (
      await m.send(
        pageMessage('PAGE_ACTION', {
          action: 'UPDATE_ITEM',
          ids: [raw.id],
          patch: { category: 'x'.repeat(81) },
        }),
        pageSender(),
      )
    ).ok,
    false,
  );
  r = await m.send(
    pageMessage('PAGE_ACTION', {
      action: 'UPDATE_ITEM',
      ids: [raw.id],
      patch: { favorite: false },
    }),
    pageSender(),
  );
  assert.equal(r.items[0].favorite, false);
  assert.equal(r.items[0].category, '卡片分类');
  r = await m.send(pageMessage('PAGE_STATE'), pageSender());
  assert.deepEqual(Array.from(r.favoriteIds), []);
  r = await m.send(
    pageMessage('PAGE_ACTION', { action: 'SAVE_ITEMS', ids: [raw.id] }),
    pageSender(),
  );
  assert.equal(r.items[0].favorite, true);
  assert.equal(r.items[0].category, '卡片分类');
  r = await m.send(pageMessage('PAGE_STATE'), pageSender());
  assert.equal(r.items.find((x) => x.id === raw.id).category, '卡片分类');
  online = true;
  r = await m.send(pageMessage('PAGE_LIBRARY'), pageSender());
  assert.equal(r.synced, true);
  assert.equal(remote.items[0].category, '卡片分类');
  assert.equal(remote.items[0].favorite, true);
});

test('batch save with a manual category writes it to every selected work and keeps others untouched', async () => {
  const m = mock(),
    second = { ...raw, id: '7678882894642810134', url: url + '/video/7678882894642810134' };
  await seedPage(m, [raw, second]);
  let r = await m.send(
    pageMessage('PAGE_ACTION', { action: 'SAVE_ITEMS', ids: [raw.id], category: '先有分类' }),
    pageSender(),
  );
  assert.equal(r.items.find((x) => x.id === raw.id).category, '先有分类');
  r = await m.send(
    pageMessage('PAGE_ACTION', { action: 'SAVE_ITEMS', ids: [second.id] }),
    pageSender(),
  );
  assert.equal(r.items.find((x) => x.id === raw.id).category, '先有分类');
  assert.equal(r.items.find((x) => x.id === second.id).category, undefined);
  r = await m.send(
    pageMessage('PAGE_ACTION', {
      action: 'SAVE_ITEMS',
      ids: [raw.id, second.id],
      category: '  批量  ',
    }),
    pageSender(),
  );
  assert.equal(
    JSON.stringify(r.items.map((x) => [x.favorite, x.category])),
    JSON.stringify([
      [true, '批量'],
      [true, '批量'],
    ]),
  );
  assert.equal(
    (
      await m.send(
        pageMessage('PAGE_ACTION', {
          action: 'SAVE_ITEMS',
          ids: [raw.id],
          category: 'x'.repeat(81),
        }),
        pageSender(),
      )
    ).ok,
    false,
  );
  assert.equal(
    (
      await m.send(
        pageMessage('PAGE_ACTION', { action: 'SAVE_ITEMS', ids: [raw.id], category: 3 }),
        pageSender(),
      )
    ).ok,
    false,
  );
  r = await m.send(
    pageMessage('PAGE_ACTION', {
      action: 'UPDATE_ITEM',
      ids: [raw.id],
      patch: { favorite: false },
    }),
    pageSender(),
  );
  r = await m.send(
    pageMessage('PAGE_ACTION', { action: 'SAVE_ITEMS', ids: [raw.id] }),
    pageSender(),
  );
  assert.equal(
    r.items.find((x) => x.id === raw.id).category,
    '批量',
    'plain re-save keeps the category',
  );
});

const regionFixture = (id, code) =>
  '<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">' +
  JSON.stringify({
    __DEFAULT_SCOPE__: {
      'webapp.video-detail': {
        itemInfo: {
          itemStruct: {
            id,
            author: { uniqueId: 'sample' },
            ...(code ? { locationCreated: code } : {}),
            createTime: 1786850000,
          },
        },
      },
    },
  }) +
  '</script>';
const regionSeed = async (m, items, cachedFrom) => {
  const author = { ...raw.author, id: '7101234567890123456' };
  await m.send(
    pageMessage('INGEST', { items: items.map((x) => ({ ...x, author })), author }),
    pageSender(),
  );
  if (cachedFrom)
    m.data.local.regionReferences = {
      ['sample:' + author.id]: {
        status: 'found',
        reference: {
          code: 'JP',
          source: 'video-locationCreated',
          sourceUrl: cachedFrom.url,
          itemId: cachedFrom.id,
        },
        candidateId: cachedFrom.id,
        updatedAt: Date.now() - 20000,
        expiresAt: Date.now() + 60000,
      },
    };
};
const newerWork = {
  ...raw,
  id: '7678882894642810999',
  url: url + '/video/7678882894642810999',
  createTime: 200,
};
const olderWork = { ...raw, createTime: 100 };

test('region follows the newest work: a newer post replaces the cached result', async () => {
  const requests = [];
  const m = mock({
    fetch: async (input) => {
      requests.push(String(input));
      return {
        ok: true,
        headers: { get: () => null },
        text: async () => regionFixture(newerWork.id, 'US'),
      };
    },
  });
  await regionSeed(m, [olderWork, newerWork], olderWork);
  const result = await m.send(pageMessage('PAGE_REGION'), pageSender());
  assert.equal(result.cached, undefined);
  assert.equal(result.reference.code, 'US');
  assert.equal(result.reference.itemId, newerWork.id);
  assert.deepEqual(requests, [newerWork.url]);
  const again = await m.send(pageMessage('PAGE_REGION'), pageSender());
  assert.equal(again.cached, true);
  assert.equal(again.reference.code, 'US');
  assert.equal(requests.length, 1);
});

test('region never falls back to an older work when the newest detail cannot be read', async () => {
  const requests = [];
  const m = mock({
    fetch: async (input) => {
      requests.push(String(input));
      return {
        ok: true,
        headers: { get: () => null },
        text: async () =>
          String(input) === newerWork.url
            ? '<html>blocked</html>'
            : regionFixture(olderWork.id, 'JP'),
      };
    },
  });
  await regionSeed(m, [olderWork, newerWork]);
  const result = await m.send(pageMessage('PAGE_REGION'), pageSender());
  assert.equal(result.status, 'unavailable');
  assert.equal(result.reference, null);
  assert.deepEqual(requests, [newerWork.url]);
});

test('region keeps the previous result when the newest detail cannot be read', async () => {
  const m = mock({
    fetch: async () => ({
      ok: true,
      headers: { get: () => null },
      text: async () => '<html>blocked</html>',
    }),
  });
  await regionSeed(m, [olderWork, newerWork], olderWork);
  const result = await m.send(pageMessage('PAGE_REGION'), pageSender());
  assert.equal(result.cached, true);
  assert.equal(result.reference.code, 'JP');
  assert.match(result.message, /上次结果/);
});

test('region uses the next work only when the newest detail has no location field', async () => {
  const requests = [];
  const m = mock({
    fetch: async (input) => {
      requests.push(String(input));
      return {
        ok: true,
        headers: { get: () => null },
        text: async () =>
          String(input) === newerWork.url
            ? regionFixture(newerWork.id, null)
            : regionFixture(olderWork.id, 'JP'),
      };
    },
  });
  await regionSeed(m, [olderWork, newerWork]);
  const result = await m.send(pageMessage('PAGE_REGION'), pageSender());
  assert.equal(result.reference.code, 'JP');
  assert.equal(result.reference.itemId, olderWork.id);
  assert.deepEqual(requests, [newerWork.url, olderWork.url]);
  const again = await m.send(pageMessage('PAGE_REGION'), pageSender());
  assert.equal(again.cached, true);
  assert.equal(requests.length, 2);
});

test('per-work publish locations: found values are kept, unreadable ones retried later, unknown works left pending', async () => {
  const requests = [];
  const m = mock({
    fetch: async (input) => {
      requests.push(String(input));
      return {
        ok: true,
        headers: { get: () => null },
        text: async () =>
          String(input) === newerWork.url
            ? regionFixture(newerWork.id, 'JP')
            : '<html>blocked</html>',
      };
    },
  });
  await regionSeed(m, [olderWork, newerWork]);
  const result = await m.send(
    pageMessage('PAGE_ITEM_REGIONS', {
      ids: [newerWork.id, olderWork.id, '7000000000000000001', 'bad', newerWork.id],
    }),
    pageSender(),
  );
  assert.equal(result.ok, true);
  const plain = (value) => JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(result.regions[newerWork.id]), { code: 'JP', status: 'found' });
  assert.deepEqual(plain(result.regions[olderWork.id]), { code: null, status: 'failed' });
  assert.deepEqual(plain(result.regions['7000000000000000001']), { code: null, status: 'pending' });
  assert.equal(result.regions.bad, undefined);
  assert.deepEqual(requests, [newerWork.url, olderWork.url]);
  const again = await m.send(
    pageMessage('PAGE_ITEM_REGIONS', { ids: [newerWork.id, olderWork.id] }),
    pageSender(),
  );
  assert.equal(again.regions[newerWork.id].code, 'JP');
  assert.equal(requests.length, 2);
  assert.equal(m.data.local.itemRegions[newerWork.id].code, 'JP');
  assert.equal(m.data.local.itemRegions['7000000000000000001'], undefined);
});

test('per-work publish locations look up at most five works per request', async () => {
  const requests = [];
  const m = mock({
    fetch: async (input) => {
      requests.push(String(input));
      const id = String(input).split('/').pop();
      return { ok: true, headers: { get: () => null }, text: async () => regionFixture(id, 'US') };
    },
  });
  const works = Array.from({ length: 7 }, (_, i) => ({
    ...raw,
    id: '767888289464281020' + i,
    url: url + '/video/767888289464281020' + i,
    createTime: 300 + i,
  }));
  await regionSeed(m, works);
  const result = await m.send(
    pageMessage('PAGE_ITEM_REGIONS', { ids: works.map((x) => x.id) }),
    pageSender(),
  );
  assert.equal(Object.keys(result.regions).length, 5);
  assert.equal(requests.length, 5);
});

test('offline video download returns an in-page plan with the re-signable address first', async () => {
  const m = mock();
  const aweme = 'https://www.tiktok.com/aweme/v1/play/?video_id=v1&tk=tt_chain_token';
  const signed = 'https://v16-webapp-prime.tiktok.com/video/tos/a.mp4';
  const video = {
    ...raw,
    downloadUrl: signed,
    downloadUrls: [signed, 'https://evil.test/x.mp4', aweme, signed],
    capturedAt: new Date().toISOString(),
  };
  const missing = { ...raw, id: '7678882894642810002', url: url + '/video/7678882894642810002' };
  await seedPage(m, [video, missing]);
  const result = await m.send(
    pageMessage('PAGE_ACTION', { action: 'DOWNLOAD', ids: [video.id, missing.id] }),
    pageSender(),
  );
  assert.equal(result.ok, true);
  assert.deepEqual(plain(result.pageDownloads), [{ id: video.id, urls: [aweme, signed] }]);
  assert.equal(m.calls.downloads.length, 0);
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0].itemId, missing.id);
  assert.equal(result.jobs[0].status, 'error');
  assert.match(result.jobs[0].message, /没有读到这条视频的地址/);
});

test('a media refresh re-reads the public page even for fresh addresses and puts the re-signable one first', async () => {
  const aweme = 'https://www.tiktok.com/aweme/v1/play/?video_id=v1&tk=tt_chain_token';
  const direct = 'https://v16-webapp-prime.us.tiktok.com/video/tos/best.mp4';
  let lookups = 0;
  const m = mock({
    fetch: async (input) => {
      if (new URL(input).hostname !== 'www.tiktok.com') throw Error('offline');
      lookups++;
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () =>
          '<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">' +
          JSON.stringify({
            __DEFAULT_SCOPE__: {
              'webapp.video-detail': {
                itemInfo: {
                  itemStruct: {
                    id: raw.id,
                    author: { uniqueId: 'sample' },
                    video: {
                      playAddr: 'https://v16-webapp-prime.us.tiktok.com/video/tos/stub.mp4',
                      bitrateInfo: [{ QualityType: 10, PlayAddr: { UrlList: [direct, aweme] } }],
                    },
                  },
                },
              },
            },
          }) +
          '</script>',
      };
    },
  });
  const fresh = {
    ...raw,
    downloadUrl: 'https://v16-webapp-prime.us.tiktok.com/video/tos/stub.mp4',
    capturedAt: new Date().toISOString(),
  };
  await seedPage(m, [fresh]);
  const result = await m.send(pageMessage('PAGE_MEDIA_REFRESH', { id: fresh.id }), pageSender());
  assert.equal(result.ok, true);
  assert.equal(lookups, 1);
  assert.deepEqual(plain(result.urls), [
    aweme,
    direct,
    'https://v16-webapp-prime.us.tiktok.com/video/tos/stub.mp4',
  ]);
  // Only a video this page has read can be refreshed.
  const unknown = await m.send(
    pageMessage('PAGE_MEDIA_REFRESH', { id: '7000000000000000001' }),
    pageSender(),
  );
  assert.equal(unknown.ok, false);
});

test('a page-fetched video is saved only from the page own blob and recorded as a task', async () => {
  const m = mock();
  await seedPage(m);
  const blobUrl = 'blob:https://www.tiktok.com/0b1c2d3e-aaaa-bbbb-cccc-1234567890ab';
  for (const fields of [
    { id: raw.id, blobUrl: 'blob:https://evil.test/0b1c2d3e-aaaa-bbbb-cccc-1234567890ab' },
    { id: raw.id, blobUrl: 'https://www.tiktok.com/video.mp4' },
    { id: raw.id, blobUrl: blobUrl + '/../x' },
    { id: raw.id },
    { id: '7678882894642810999', blobUrl },
  ]) {
    const refused = await m.send(pageMessage('PAGE_SAVE_MEDIA', fields), pageSender());
    assert.equal(refused.ok, false, JSON.stringify(fields));
  }
  assert.equal(m.calls.downloads.length, 0);
  assert.equal(
    (
      await m.send(pageMessage('PAGE_SAVE_MEDIA', { id: raw.id, blobUrl }), {
        ...pageSender(),
        frameId: 1,
      })
    ).ok,
    false,
  );
  const saved = await m.send(pageMessage('PAGE_SAVE_MEDIA', { id: raw.id, blobUrl }), pageSender());
  assert.equal(saved.ok, true);
  assert.equal(saved.filename, `参照/sample/${raw.id}.mp4`);
  assert.deepEqual(plain(m.calls.downloads), [
    {
      url: blobUrl,
      filename: `参照/sample/${raw.id}.mp4`,
      conflictAction: 'uniquify',
      saveAs: false,
    },
  ]);
  const [job] = m.data.local.downloadJobs;
  assert.equal(job.status, 'done');
  assert.equal(job.itemId, raw.id);
  assert.equal(job.downloadId, 10);
  // The page reports a failed fetch, or that it fell back to a link download.
  assert.equal(
    (
      await m.send(
        pageMessage('PAGE_SAVE_MEDIA', { id: raw.id, error: 'TikTok 返回 HTTP 403' }),
        pageSender(),
      )
    ).ok,
    true,
  );
  assert.equal(
    (await m.send(pageMessage('PAGE_SAVE_MEDIA', { id: raw.id, linked: true }), pageSender())).ok,
    true,
  );
  assert.deepEqual(plain(m.data.local.downloadJobs.map((entry) => [entry.status, entry.message])), [
    ['done', '已由浏览器保存到下载目录'],
    ['error', 'TikTok 返回 HTTP 403'],
    ['done', `已保存到下载目录：参照/sample/${raw.id}.mp4`],
  ]);
  assert.equal(m.calls.downloads.length, 1);
});

test('an interrupted blob download is reported so the page can fall back to a link', async () => {
  const m = mock({ downloadState: 'interrupted' });
  await seedPage(m);
  const blobUrl = 'blob:https://www.tiktok.com/0b1c2d3e-aaaa-bbbb-cccc-1234567890ab';
  const result = await m.send(
    pageMessage('PAGE_SAVE_MEDIA', { id: raw.id, blobUrl }),
    pageSender(),
  );
  assert.equal(result.ok, false);
  assert.match(result.error, /未能保存/);
  assert.equal(m.data.local.downloadJobs, undefined);
});

test('photo posts still download their signed image addresses directly when offline', async () => {
  const m = mock();
  const photo = {
    ...raw,
    id: '7679980605391654164',
    kind: 'photo',
    url: url + '/photo/7679980605391654164',
    images: [
      'https://p16-common-sign.tiktokcdn-us.com/1.webp',
      'https://p16-common-sign.tiktokcdn-us.com/2.webp',
    ],
    capturedAt: new Date().toISOString(),
  };
  await seedPage(m, [photo]);
  const result = await m.send(
    pageMessage('PAGE_ACTION', { action: 'DOWNLOAD', ids: [photo.id] }),
    pageSender(),
  );
  assert.equal(result.ok, true);
  assert.deepEqual(plain(result.pageDownloads), []);
  assert.deepEqual(
    plain(m.calls.downloads.map((entry) => [entry.url, entry.filename])),
    photo.images.map((image, index) => [image, `参照/sample/${photo.id}_${index + 1}.jpg`]),
  );
});
