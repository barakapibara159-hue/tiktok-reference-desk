'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  { JSDOM } = require('jsdom');
const Main = require('../extension/traffic-main.js'),
  Client = require('../extension/traffic-client.js');
const endpoint = '/api/post/item_list/?secUid=DO_NOT_FORWARD&signature=PRIVATE';
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
};
async function flush() {
  for (let i = 0; i < 15; i++) await Promise.resolve();
}
function setup({ client = true, path = '/@sample', backend, native } = {}) {
  const dom = new JSDOM('<body></body>', { url: 'https://www.tiktok.com' + path }),
    win = dom.window,
    tasks = new Map(),
    calls = [],
    messages = [],
    wire = [];
  let time = 0,
    serial = 0,
    permit = 0;
  const set = (fn, delay, interval) => {
    const id = ++serial;
    tasks.set(id, { fn, at: time + delay, interval });
    return id;
  };
  win.setTimeout = (fn, ms) => set(fn, ms, 0);
  win.setInterval = (fn, ms) => set(fn, ms, ms);
  win.clearTimeout = win.clearInterval = (id) => tasks.delete(id);
  win.postMessage = (data) => {
    wire.push(data);
    win.dispatchEvent(
      new win.MessageEvent('message', { data, source: win, origin: win.location.origin }),
    );
  };
  win.fetch = function (...args) {
    calls.push({ args, context: this });
    return native ? native(...args) : Promise.resolve(new Response('ok', { status: 200 }));
  };
  const runtime = {
    id: 'test-extension',
    sendMessage: async (message) => {
      messages.push(message);
      if (backend) return backend(message);
      if (message.type === 'PAGE_TRAFFIC_ACQUIRE')
        return { ok: true, permitId: `permit-${++permit}` };
      return { ok: true, cooldownUntil: 0, queued: 0, active: 0, message: '' };
    },
  };
  const c = client ? Client.create(win, { runtime, now: () => time }) : null,
    m = Main.install(win, { now: () => time });
  async function advance(ms) {
    const end = time + ms;
    await flush();
    for (;;) {
      let picked = null;
      for (const [id, task] of tasks)
        if (task.at <= end && (!picked || task.at < picked[1].at)) picked = [id, task];
      if (!picked) break;
      const [id, task] = picked;
      time = task.at;
      if (task.interval) task.at += task.interval;
      else tasks.delete(id);
      task.fn();
      await flush();
    }
    time = end;
    await flush();
  }
  const post = (data) =>
    win.dispatchEvent(
      new win.MessageEvent('message', { source: win, origin: win.location.origin, data }),
    );
  return {
    win,
    c,
    m,
    calls,
    messages,
    wire,
    advance,
    post,
    now: () => time,
    close() {
      m.disconnect();
      c?.disconnect();
      dom.window.close();
    },
  };
}
test('only exact same-origin GET posts on top-level profile routes are eligible', () => {
  const location = new URL('https://www.tiktok.com/@sample'),
    win = { location };
  win.top = win;
  assert.equal(Main.eligible(win, endpoint).pageUrl, 'https://www.tiktok.com/@sample');
  for (const [url, init] of [
    ['/api/post/item_list', {}],
    ['/api/post/item_list/other', {}],
    ['/api/recommend/item_list/', {}],
    ['https://cdn.tiktok.com/api/post/item_list/', {}],
    [endpoint, { method: 'POST' }],
  ])
    assert.equal(Main.eligible(win, url, init), null);
  for (const path of ['/explore', '/@sample/video/123', '/login']) {
    win.location = new URL('https://www.tiktok.com' + path);
    assert.equal(Main.eligible(win, endpoint), null);
  }
  win.location = location;
  win.top = {};
  assert.equal(Main.eligible(win, endpoint), null);
});
test('unrelated fetch passes through immediately with identical arguments and this', async (t) => {
  const f = setup();
  t.after(f.close);
  const context = { custom: true },
    init = { method: 'POST', body: 'unchanged' },
    result = f.win.fetch.call(context, '/api/post/item_list/', init);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].context, context);
  assert.equal(f.calls[0].args[1], init);
  await result;
  assert.equal(f.messages.length, 0);
});
test('permit precedes native fetch, original Request/init and Response identities are retained, and only safe metadata crosses bridge', async (t) => {
  const grant = deferred(),
    response = new Response('body', { status: 200 }),
    f = setup({
      native: () => Promise.resolve(response),
      backend: (m) => (m.type === 'PAGE_TRAFFIC_ACQUIRE' ? grant.promise : { ok: true }),
    });
  t.after(f.close);
  const controller = new AbortController(),
    request = new Request('https://www.tiktok.com' + endpoint, {
      headers: { Authorization: 'PRIVATE' },
    }),
    init = { signal: controller.signal, credentials: 'include' },
    context = { native: true };
  const result = f.win.fetch.call(context, request, init);
  await flush();
  assert.equal(f.calls.length, 0);
  assert.equal(f.c.read().pending, 1);
  grant.resolve({ ok: true, permitId: 'permit-one' });
  assert.equal(await result, response);
  await flush();
  assert.equal(f.calls[0].args[0], request);
  assert.equal(f.calls[0].args[1], init);
  assert.equal(f.calls[0].context, context);
  assert.equal(f.messages.filter((m) => m.type === 'PAGE_TRAFFIC_RELEASE').length, 1);
  assert.equal(f.c.read().pending, 0);
  assert.doesNotMatch(
    JSON.stringify(f.wire) + JSON.stringify(f.messages),
    /PRIVATE|signature|secUid|Authorization|credentials/,
  );
});
test('absent bridge allows startup fallback only after handshake deadline', async (t) => {
  const f = setup({ client: false });
  t.after(f.close);
  const response = f.win.fetch(endpoint);
  await f.advance(749);
  assert.equal(f.calls.length, 0);
  await f.advance(1);
  await response;
  assert.equal(f.calls.length, 1);
  assert.equal(f.m.read().bridge, 'absent');
});
test('present client with slow worker cannot bypass a persisted cooldown during initial handshake', async (t) => {
  const status = deferred(),
    f = setup({
      backend: (m) =>
        m.type === 'PAGE_TRAFFIC_STATUS' ? status.promise : { ok: false, error: 'cooldown' },
    });
  t.after(f.close);
  const result = f.win.fetch(endpoint),
    rejected = assert.rejects(result, /queue is unavailable/);
  await f.advance(1000);
  assert.equal(f.calls.length, 0);
  assert.equal(f.m.read().bridge, 'connected');
  status.resolve({ ok: true, cooldownUntil: 61000, message: '等待冷却' });
  await rejected;
  assert.equal(f.calls.length, 0);
  assert.equal(f.c.read().cooldownUntil, 61000);
});
test('queued signal abort rejects the exact reason, cancels backend, and releases a late permit without native fetch', async (t) => {
  const grant = deferred(),
    f = setup({
      backend: (m) => (m.type === 'PAGE_TRAFFIC_ACQUIRE' ? grant.promise : { ok: true }),
    });
  t.after(f.close);
  const controller = new AbortController(),
    reason = new Error('user aborted'),
    result = f.win.fetch(endpoint, { signal: controller.signal }),
    rejected = assert.rejects(result, (error) => error === reason);
  await flush();
  controller.abort(reason);
  await rejected;
  grant.resolve({ ok: true, permitId: 'late-permit' });
  await flush();
  assert.equal(f.calls.length, 0);
  assert.equal(f.messages.filter((m) => m.type === 'PAGE_TRAFFIC_CANCEL').length, 1);
  assert.equal(f.messages.find((m) => m.type === 'PAGE_TRAFFIC_RELEASE').status, 'cancelled');
});
test('changing creator while queued rejects and cancels using original query-free route', async (t) => {
  const grant = deferred(),
    f = setup({
      backend: (m) => (m.type === 'PAGE_TRAFFIC_ACQUIRE' ? grant.promise : { ok: true }),
    });
  t.after(f.close);
  const result = f.win.fetch(endpoint),
    rejected = assert.rejects(
      result,
      (error) => error.name === 'AbortError' || error.name === 'TypeError',
    );
  await flush();
  f.win.history.pushState({}, '', '/@different');
  await f.advance(500);
  await rejected;
  grant.resolve({ ok: true, permitId: 'old-permit' });
  await flush();
  assert.equal(f.calls.length, 0);
  assert.equal(
    f.messages.find((m) => m.type === 'PAGE_TRAFFIC_CANCEL').pageUrl,
    'https://www.tiktok.com/@sample',
  );
  assert.equal(
    f.messages.find((m) => m.type === 'PAGE_TRAFFIC_RELEASE').pageUrl,
    'https://www.tiktok.com/@sample',
  );
});
test('429 returns the original response, forwards Retry-After once and never retries', async (t) => {
  const response = new Response('limited', { status: 429, headers: { 'Retry-After': '120' } }),
    f = setup({ native: () => Promise.resolve(response) });
  t.after(f.close);
  assert.equal(await f.win.fetch(endpoint), response);
  await f.advance(40000);
  assert.equal(f.calls.length, 1);
  const release = f.messages.filter((m) => m.type === 'PAGE_TRAFFIC_RELEASE');
  assert.equal(release.length, 1);
  assert.equal(release[0].status, 429);
  assert.equal(release[0].retryAfter, '120');
});
test('network failure is released as 0; AbortError as cancelled, retaining original errors', async (t) => {
  for (const [error, status] of [
    [new TypeError('network'), 0],
    [Object.assign(new Error('abort'), { name: 'AbortError' }), 'cancelled'],
  ]) {
    const f = setup({ native: () => Promise.reject(error) });
    t.after(f.close);
    await assert.rejects(f.win.fetch(endpoint), (value) => value === error);
    await flush();
    assert.equal(f.messages.find((m) => m.type === 'PAGE_TRAFFIC_RELEASE').status, status);
  }
});
test('confirmed bridge disconnection rejects instead of bypassing and late cleanup remains possible', async (t) => {
  const grant = deferred(),
    f = setup({
      backend: (m) => (m.type === 'PAGE_TRAFFIC_ACQUIRE' ? grant.promise : { ok: true }),
    });
  t.after(f.close);
  const result = f.win.fetch(endpoint),
    rejected = assert.rejects(result);
  await flush();
  f.c.disconnect();
  await rejected;
  assert.equal(f.calls.length, 0);
  grant.resolve({ ok: true, permitId: 'after-disconnect' });
  await flush();
  assert.equal(f.messages.find((m) => m.type === 'PAGE_TRAFFIC_RELEASE').status, 'cancelled');
});
test('unresponsive confirmed worker has bounded queue wait with no hidden send', async (t) => {
  const grant = deferred(),
    f = setup({
      backend: (m) => (m.type === 'PAGE_TRAFFIC_ACQUIRE' ? grant.promise : { ok: true }),
    });
  t.after(f.close);
  const rejected = assert.rejects(f.win.fetch(endpoint));
  await f.advance(35000);
  await rejected;
  assert.equal(f.calls.length, 0);
  assert.equal(f.c.read().pending, 0);
});
test('BFCache pagehide cancels queued work but does not disable future gating', async (t) => {
  const grant = deferred();
  let count = 0;
  const f = setup({
    backend: (m) =>
      m.type === 'PAGE_TRAFFIC_ACQUIRE'
        ? ++count === 1
          ? grant.promise
          : Promise.resolve({ ok: true, permitId: 'new-permit' })
        : { ok: true },
  });
  t.after(f.close);
  const first = assert.rejects(f.win.fetch(endpoint));
  await flush();
  f.win.dispatchEvent(new f.win.PageTransitionEvent('pagehide', { persisted: true }));
  await first;
  f.win.dispatchEvent(new f.win.PageTransitionEvent('pageshow', { persisted: true }));
  await f.win.fetch(endpoint);
  assert.equal(count, 2);
  assert.equal(f.calls.length, 1);
  grant.resolve({ ok: true, permitId: 'old-permit' });
  await flush();
  assert.equal(f.messages.filter((m) => m.type === 'PAGE_TRAFFIC_RELEASE').length, 2);
});
test('page messages cannot call arbitrary backend methods, claim another route, or release a foreign permit', async (t) => {
  const grant = deferred(),
    f = setup({
      backend: (m) => (m.type === 'PAGE_TRAFFIC_ACQUIRE' ? grant.promise : { ok: true }),
    });
  t.after(f.close);
  const request = f.win.fetch(endpoint);
  await flush();
  const session = f.wire.find((m) => m.type === 'HELLO').session,
    id = f.wire.find((m) => m.type === 'ACQUIRE').requestId;
  for (const value of [
    { type: 'DELETE_LIBRARY' },
    {
      type: 'ACQUIRE',
      requestId: 'bad-route',
      endpoint: 'posts',
      pageUrl: 'https://www.tiktok.com/@other',
    },
    {
      type: 'ACQUIRE',
      requestId: 'bad-endpoint',
      endpoint: 'login',
      pageUrl: 'https://www.tiktok.com/@sample',
    },
    { type: 'RELEASE', requestId: id, permitId: 'foreign', status: 429 },
  ])
    f.post({ channel: Main.CHANNEL, direction: 'main', session, ...value });
  assert.equal(f.messages.filter((m) => m.type === 'PAGE_TRAFFIC_ACQUIRE').length, 1);
  assert.equal(f.messages.filter((m) => m.type === 'PAGE_TRAFFIC_RELEASE').length, 0);
  assert.ok(f.messages.every((m) => /^PAGE_TRAFFIC_(STATUS|ACQUIRE|CANCEL|RELEASE)$/.test(m.type)));
  grant.resolve({ ok: true, permitId: 'real' });
  await request;
});
test('an already-aborted Request never gets a permit or invokes native fetch', async (t) => {
  const f = setup();
  t.after(f.close);
  const controller = new AbortController();
  controller.abort();
  const request = new Request('https://www.tiktok.com' + endpoint, { signal: controller.signal });
  await assert.rejects(f.win.fetch(request), (error) => error.name === 'AbortError');
  assert.equal(f.calls.length, 0);
  assert.equal(f.messages.length, 0);
});
test('in-flight native request keeps its original signal and lease across SPA navigation until it settles', async (t) => {
  const response = deferred(),
    f = setup({ native: () => response.promise });
  t.after(f.close);
  const controller = new AbortController(),
    init = { signal: controller.signal },
    result = f.win.fetch(endpoint, init);
  await flush();
  assert.equal(f.calls.length, 1);
  f.win.history.pushState({}, '', '/@other');
  await f.advance(1000);
  assert.equal(controller.signal.aborted, false);
  assert.equal(
    f.messages.filter((m) => m.type === 'PAGE_TRAFFIC_CANCEL' || m.type === 'PAGE_TRAFFIC_RELEASE')
      .length,
    0,
  );
  response.resolve(new Response('done'));
  await result;
  await flush();
  assert.equal(
    f.messages.find((m) => m.type === 'PAGE_TRAFFIC_RELEASE').pageUrl,
    'https://www.tiktok.com/@sample',
  );
});
test('state subscribers get pending/cooldown updates and idle pages do not continually poll the worker', async (t) => {
  let grant = deferred(),
    cooldown = 0;
  const f = setup({
    backend: (m) =>
      m.type === 'PAGE_TRAFFIC_ACQUIRE'
        ? grant.promise
        : { ok: true, cooldownUntil: cooldown, queued: 0, active: 0 },
  });
  t.after(f.close);
  const seen = [],
    off = f.c.subscribe((value) => seen.push(value)),
    result = f.win.fetch(endpoint);
  await flush();
  assert.equal(seen.at(-1).pending, 1);
  await f.advance(6500);
  assert.ok(f.messages.filter((m) => m.type === 'PAGE_TRAFFIC_STATUS').length <= 4);
  grant.resolve({ ok: true, permitId: 'state-permit' });
  await result;
  await flush();
  const statuses = f.messages.filter((m) => m.type === 'PAGE_TRAFFIC_STATUS').length;
  await f.advance(10000);
  assert.equal(f.messages.filter((m) => m.type === 'PAGE_TRAFFIC_STATUS').length, statuses);
  cooldown = f.now() + 6000;
  await f.c.refresh();
  assert.equal(f.c.read().cooldownUntil, cooldown);
  await f.advance(3000);
  assert.ok(f.messages.filter((m) => m.type === 'PAGE_TRAFFIC_STATUS').length > statuses);
  off();
  const count = seen.length;
  await f.c.refresh();
  assert.equal(seen.length, count);
});
test('failed release preserves a known cooldown while status refresh is unavailable', async (t) => {
  const native = deferred();
  let statuses = 0;
  const f = setup({
    native: () => native.promise,
    backend: (m) =>
      m.type === 'PAGE_TRAFFIC_ACQUIRE'
        ? { ok: true, permitId: 'old' }
        : m.type === 'PAGE_TRAFFIC_STATUS'
          ? ++statuses === 1
            ? { ok: true, cooldownUntil: 60000 }
            : { ok: false }
          : m.type === 'PAGE_TRAFFIC_RELEASE'
            ? { ok: false, error: 'expired' }
            : { ok: true },
  });
  t.after(f.close);
  const result = f.win.fetch(endpoint);
  await flush();
  assert.equal(f.c.read().cooldownUntil, 60000);
  native.resolve(new Response('done'));
  await result;
  await flush();
  assert.equal(f.c.read().cooldownUntil, 60000);
  assert.ok(statuses >= 2);
});
test('new acquires wait for already reported release to apply cooldown', async (t) => {
  const release = deferred();
  let acquisitions = 0;
  const f = setup({
    native: () => Promise.resolve(new Response('limited', { status: 429 })),
    backend: (m) =>
      m.type === 'PAGE_TRAFFIC_ACQUIRE'
        ? ++acquisitions === 1
          ? { ok: true, permitId: 'limited' }
          : { ok: false }
        : m.type === 'PAGE_TRAFFIC_RELEASE'
          ? release.promise
          : { ok: true, cooldownUntil: acquisitions > 1 ? 60000 : 0 },
  });
  t.after(f.close);
  await f.win.fetch(endpoint);
  const second = assert.rejects(f.win.fetch(endpoint));
  await flush();
  assert.equal(acquisitions, 1);
  release.resolve({ ok: true, cooldownUntil: 60000 });
  await second;
  assert.equal(acquisitions, 2);
  assert.equal(f.calls.length, 1);
});
test('only actual in-flight fetch renews its own lease every ten seconds and stops when settled', async (t) => {
  const response = deferred(),
    f = setup({ native: () => response.promise });
  t.after(f.close);
  const result = f.win.fetch(endpoint);
  await flush();
  f.win.history.pushState({}, '', '/@next');
  await f.advance(25000);
  const renews = f.messages.filter((m) => m.type === 'PAGE_TRAFFIC_RENEW');
  assert.equal(renews.length, 2);
  assert.ok(
    renews.every(
      (m) => m.pageUrl === 'https://www.tiktok.com/@sample' && m.permitId === 'permit-1',
    ),
  );
  response.resolve(new Response('done'));
  await result;
  await f.advance(20000);
  assert.equal(f.messages.filter((m) => m.type === 'PAGE_TRAFFIC_RENEW').length, 2);
});
const json = (value) => JSON.stringify(value);
for (const [name, body, expected] of [
  ['empty body', ' ', 'soft-limit'],
  ['non-zero status code', json({ statusCode: 10201, itemList: [{ id: '1' }] }), 'soft-limit'],
  ['snake-case status code', json({ status_code: '10000' }), 'soft-limit'],
  [
    'no items without an end marker',
    json({ statusCode: 0, itemList: [], hasMore: true }),
    'soft-limit',
  ],
  ['missing list and end marker', json({ statusCode: 0 }), 'soft-limit'],
  ['normal page', json({ statusCode: 0, itemList: [{ id: '1' }], hasMore: true }), 200],
  ['real end of list', json({ statusCode: 0, itemList: [], hasMore: false }), 200],
  ['account without posts', json({ status_code: 0, has_more: 0 }), 200],
  ['non-JSON body is not guessed', 'ok', 200],
])
  test(`200 post list: ${name} releases as ${expected} while the page reads the original body`, async (t) => {
    const response = new Response(body, { status: 200 }),
      f = setup({ native: () => Promise.resolve(response) });
    t.after(f.close);
    const result = await f.win.fetch(endpoint);
    assert.equal(result, response);
    assert.equal(await result.text(), body);
    await f.advance(0);
    const releases = f.messages.filter((m) => m.type === 'PAGE_TRAFFIC_RELEASE');
    assert.equal(releases.length, 1);
    assert.equal(releases[0].status, expected);
    assert.doesNotMatch(
      JSON.stringify(f.wire) + JSON.stringify(f.messages),
      /itemList|statusCode|10201/,
    );
  });
test('a post-list copy that never finishes is released as 200 after the inspection limit', async (t) => {
  const stalled = new ReadableStream({ start() {} }),
    response = new Response(stalled, { status: 200 }),
    f = setup({ native: () => Promise.resolve(response) });
  t.after(f.close);
  assert.equal(await f.win.fetch(endpoint), response);
  await f.advance(7999);
  assert.equal(
    f.messages.filter((m) => m.type === 'PAGE_TRAFFIC_RELEASE').length,
    0,
    'the permit is held while checking',
  );
  await f.advance(1);
  const releases = f.messages.filter((m) => m.type === 'PAGE_TRAFFIC_RELEASE');
  assert.equal(releases.length, 1);
  assert.equal(releases[0].status, 200);
});
test('non-200 post lists are released with their status without reading the body', async (t) => {
  const response = new Response('', { status: 429, headers: { 'Retry-After': '60' } }),
    f = setup({ native: () => Promise.resolve(response) });
  t.after(f.close);
  await f.win.fetch(endpoint);
  await f.advance(0);
  const release = f.messages.find((m) => m.type === 'PAGE_TRAFFIC_RELEASE');
  assert.equal(release.status, 429);
  assert.equal(release.retryAfter, '60');
  assert.equal(response.bodyUsed, false);
});
