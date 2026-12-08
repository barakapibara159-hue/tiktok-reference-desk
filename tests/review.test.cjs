'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../extension/common.js');
const base = 'https://www.tiktok.com/@sample';
const pageSender = (url = base, id = 1) => ({
  id: 'a'.repeat(32),
  frameId: 0,
  url,
  tab: { id, url },
  documentLifecycle: 'active',
});
const fixture = {
  id: '7678882894642810133',
  url: base + '/video/7678882894642810133',
  author: { id: 'sample', uniqueId: 'sample' },
  stats: { views: 123, likes: 5 },
  source: 'page-json',
};
function items(count) {
  return Array.from({ length: count }, (_, i) => {
    const id = String(7678882894642810000n + BigInt(i));
    return { ...fixture, id, url: base + '/video/' + id };
  });
}
function harness({ online = false } = {}) {
  const data = {
    local: {
      settings: { bridgeUrl: 'http://127.0.0.1:18765', bridgeToken: 'synthetic-review-token' },
    },
    session: {},
  };
  const remote = { items: [], authors: [] },
    batches = [];
  let listener,
    active = { id: 1, url: base };
  const tabs = new Map([[active.id, active]]);
  const events = { addListener() {} },
    storage = {};
  for (const kind of ['local', 'session'])
    storage[kind] = {
      async get(keys) {
        keys = typeof keys === 'string' ? [keys] : keys;
        return Object.fromEntries(
          keys
            .filter((key) => key in data[kind])
            .map((key) => [key, structuredClone(data[kind][key])]),
        );
      },
      async set(patch) {
        Object.assign(data[kind], structuredClone(patch));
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
      query: async () => [active],
      get: async (id) => tabs.get(id),
      create: async ({ url }) => {
        active = { id: 99, url };
        tabs.set(active.id, active);
        return active;
      },
      sendMessage: async (id) => ({ tabId: id }),
      onRemoved: events,
    },
    downloads: { onChanged: events },
    action: { onClicked: events },
    sidePanel: {},
    contextMenus: { onClicked: events },
  };
  const fetch = async (url, options = {}) => {
    if (!online) throw Error('offline');
    const endpoint = new URL(url).pathname,
      body = options.body && JSON.parse(options.body);
    if (endpoint === '/items' && options.method === 'POST') {
      batches.push(body.items.length);
      if (body.items.length > 2000 || Buffer.byteLength(options.body) > 4 * 1024 * 1024)
        return { ok: false, json: async () => ({ error: 'payload limit' }) };
      const m = new Map(remote.items.map((item) => [item.id, item]));
      for (const item of body.items) m.set(item.id, item);
      remote.items = [...m.values()];
      return { ok: true, json: async () => ({ items: remote.items }) };
    }
    if (endpoint === '/authors' && options.method === 'POST') remote.authors.push(body.author);
    const value =
      endpoint === '/health'
        ? { ok: true, libraryPath: '/synthetic/library', tools: {} }
        : endpoint === '/library'
          ? remote
          : endpoint === '/jobs'
            ? {
                jobs:
                  options.method === 'POST'
                    ? body.items.map((item) => ({
                        id: 'synthetic-' + item.id,
                        itemId: item.id,
                        type: body.type,
                        status: 'queued',
                      }))
                    : [],
              }
            : { ok: true };
    return { ok: true, json: async () => structuredClone(value) };
  };
  const context = vm.createContext({
    chrome,
    console,
    URL,
    AbortSignal,
    crypto: globalThis.crypto,
    fetch,
    setTimeout,
    TextEncoder,
    TextDecoder,
    Buffer,
  });
  context.importScripts = (...names) =>
    names.forEach((name) =>
      vm.runInContext(fs.readFileSync(path.join(__dirname, '../extension', name), 'utf8'), context),
    );
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, '../extension/background.js'), 'utf8'),
    context,
  );
  const send = (
    message,
    sender = {
      url: active.url.startsWith(chrome.runtime.getURL(''))
        ? active.url
        : chrome.runtime.getURL('app.html'),
    },
  ) => new Promise((resolve) => listener(message, sender, resolve));
  return {
    data,
    remote,
    batches,
    send,
    setActive: (tab) => {
      active = tab;
      tabs.set(tab.id, tab);
    },
  };
}

test('review: active TikTok tab without cached content is the rescan target', async () => {
  const h = harness();
  await h.send({ type: 'INGEST', items: [fixture], pageUrl: base }, pageSender());
  h.setActive({ id: 2, url: 'https://www.tiktok.com/@new.creator' });
  const state = await h.send({ type: 'GET_STATE' });
  assert.equal(state.tabId, 2);
  assert.equal(state.items.length, 0);
});

test('review: opening workbench binds source to the clicked TikTok tab', async () => {
  const h = harness();
  const other = 'https://www.tiktok.com/@other.creator';
  await h.send({ type: 'INGEST', items: [fixture], pageUrl: base }, pageSender());
  h.setActive({ id: 2, url: other });
  await h.send({ type: 'INGEST', items: [], pageUrl: other }, pageSender(other, 2));
  h.setActive({ id: 1, url: base });
  await h.send({ type: 'OPEN_DESK' }, pageSender());
  const state = await h.send({ type: 'GET_STATE' });
  assert.equal(state.pageUrl, base);
});

test('review: all 3000 content records survive ingestion', async () => {
  const h = harness();
  const response = await h.send(
    { type: 'INGEST', items: items(3000), pageUrl: base },
    pageSender(),
  );
  assert.equal(response.ok, true);
  assert.equal(h.data.local.pages[1].items.length, 3000);
});

test('review: offline library larger than one bridge batch syncs fully', async () => {
  const h = harness({ online: true });
  h.data.local.library = { items: items(2001), authors: [], dirty: true };
  const result = await h.send({ type: 'GET_LIBRARY' });
  assert.equal(result.synced, true);
  assert.equal(h.remote.items.length, 2001);
  assert.ok(h.batches.every((count) => count <= 2000));
});

test('review: valid import does not silently truncate after 1000 items', async () => {
  const h = harness();
  const result = await h.send({ type: 'IMPORT', data: { items: items(1001), authors: [] } });
  assert.equal(result.ok, true);
  assert.equal(h.data.local.library.items.length, 1001);
});

test('review: creator-only exported library can be imported', async () => {
  const h = harness();
  const result = await h.send({ type: 'IMPORT', data: { items: [], authors: [fixture.author] } });
  assert.equal(result.ok, true);
  assert.equal(h.data.local.library.authors.length, 1);
});

test('review: invalid metrics remain unknown and canonical URL determines post kind', () => {
  assert.equal(C.num(false), null);
  assert.equal(C.num([]), null);
  assert.equal(
    C.item({ ...fixture, url: fixture.url.replace('/video/', '/photo/'), kind: undefined }).kind,
    'photo',
  );
});

test('review: selecting over one job batch either queues all or gives an explicit limit error', async () => {
  const h = harness({ online: true });
  const result = await h.send({ type: 'DOWNLOAD', items: items(101) });
  if (result.ok) assert.equal(result.jobs.length, 101);
  else assert.match(result.error, /100|单批|最多|限制/);
});
