'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const {
  createScheduler,
  createHtmlReader,
  publicHtmlUrl,
  retryDelay,
} = require('../extension/traffic.js');
const flush = async () => {
  for (let i = 0; i < 25; i++) await Promise.resolve();
};
function clock() {
  let now = 1000000,
    seq = 0;
  const timers = new Map();
  return {
    now: () => now,
    setTimer: (fn, ms) => {
      const id = ++seq;
      timers.set(id, { fn, at: now + ms });
      return id;
    },
    clearTimer: (id) => timers.delete(id),
    async advance(ms) {
      now += ms;
      for (let run = 0; run < 100; run++) {
        const due = [...timers].filter(([, t]) => t.at <= now);
        if (!due.length) break;
        for (const [id, t] of due) {
          timers.delete(id);
          t.fn();
        }
        await flush();
      }
      await flush();
    },
  };
}
const owner = (id = 1, request = 'req') => ({
  tabId: id,
  documentId: `doc${id}`,
  route: `https://www.tiktok.com/@person${id}`,
  requestId: request,
});
function setup(options = {}) {
  const time = clock(),
    saved = [],
    scheduler = createScheduler({
      ...time,
      randomId: (() => {
        let i = 0;
        return () => `permit-${++i}`;
      })(),
      save: async (state) => saved.push(structuredClone(state)),
      ...options,
    });
  return { time, saved, scheduler };
}

test('global concurrency and start spacing share one scheduler across tabs', async () => {
  const { time, scheduler: s } = setup();
  const one = await s.acquire(owner(1));
  let two, three;
  const p2 = s.acquire(owner(2)).then((p) => (two = p)),
    p3 = s.acquire(owner(3)).then((p) => (three = p));
  await flush();
  assert.equal(two, undefined);
  assert.equal((await s.status()).queued, 2);
  await time.advance(999);
  assert.equal(two, undefined);
  await time.advance(1);
  await p2;
  assert.equal((await s.status()).active, 2);
  await time.advance(1000);
  assert.equal(three, undefined);
  await s.release(owner(1), one.permitId, 200);
  await p3;
  assert.equal((await s.status()).active, 2);
  await s.close();
});
test('queued duplicate request receives one lease and bounded queues reject overflow', async () => {
  const { scheduler: s } = setup({ maxActive: 1, maxQueue: 1, minInterval: 0 });
  const one = await s.acquire(owner(1));
  const p2 = s.acquire(owner(2)),
    duplicate = s.acquire(owner(2));
  await assert.rejects(s.acquire(owner(3)), /排队已满/);
  await s.release(owner(1), one.permitId, 200);
  assert.equal((await p2).permitId, (await duplicate).permitId);
  assert.equal((await s.status()).active, 1);
  await s.close();
});
test('aged background request is served before newer foreground requests', async () => {
  const { time, scheduler: s } = setup({ maxActive: 1, minInterval: 0 });
  const one = await s.acquire(owner(1));
  let foreground;
  const background = s.acquire(owner(2));
  await flush();
  await time.advance(6000);
  const newer = s.acquire(owner(3), { priority: true }).then((p) => (foreground = p));
  await s.release(owner(1), one.permitId, 200);
  const next = await background;
  assert.equal(foreground, undefined);
  await s.release(owner(2), next.permitId, 200);
  await newer;
  await s.close();
});
test('429 rejects queued signed requests, honors Retry-After and persists cooldown', async () => {
  const { time, scheduler: s, saved } = setup({ minInterval: 0 });
  const one = await s.acquire(owner(1)),
    two = await s.acquire(owner(2));
  const rejected = assert.rejects(s.acquire(owner(3)), /限流/);
  const state = await s.release(owner(1), one.permitId, 429, '7200');
  await rejected;
  assert.equal(state.retryAfterMs, 7200000);
  assert.equal(state.blockedUntil, time.now() + 7200000);
  await assert.rejects(s.acquire(owner(4)), /暂缓/);
  assert.equal(saved.at(-1).cooldownUntil, state.cooldownUntil);
  await s.release(owner(2), two.permitId, 200);
  assert.equal((await s.status()).retryAfterMs, 7200000);
  await s.close();
});
test('default 429 doubles and network/5xx failures briefly back off', async () => {
  const { time, scheduler: s } = setup({ minInterval: 0 });
  let permit = await s.acquire(owner(1));
  assert.equal((await s.release(owner(1), permit.permitId, 429)).retryAfterMs, 60000);
  await time.advance(60000);
  permit = await s.acquire(owner(1, 'second'));
  assert.equal((await s.release(owner(1), permit.permitId, 429)).retryAfterMs, 120000);
  await time.advance(120000);
  permit = await s.acquire(owner(1, 'third'));
  assert.equal((await s.release(owner(1), permit.permitId, 0)).retryAfterMs, 3000);
  await time.advance(3000);
  permit = await s.acquire(owner(1, 'fourth'));
  assert.equal((await s.release(owner(1), permit.permitId, 503)).retryAfterMs, 6000);
  await s.close();
});
test('restored lease and start time prevent worker restart bypass', async () => {
  const time = clock();
  let state;
  const s = createScheduler({
    ...time,
    maxActive: 1,
    randomId: () => 'persisted',
    save: async (value) => (state = structuredClone(value)),
  });
  const original = await s.acquire(owner(1));
  await s.close();
  const restored = createScheduler({
    ...time,
    maxActive: 1,
    randomId: () => 'new',
    load: async () => state,
  });
  let newLease;
  const queued = restored.acquire(owner(2)).then((p) => (newLease = p));
  await flush();
  assert.equal(newLease, undefined);
  assert.equal((await restored.status()).active, 1);
  await time.advance(1000);
  await restored.release(owner(1), original.permitId, 200);
  await queued;
  assert.equal(newLease.permitId, 'new');
  await restored.close();
});
test('native heartbeat renewal holds its slot beyond the original lease', async () => {
  const { time, scheduler: s } = setup({ maxActive: 1, minInterval: 0 });
  const one = await s.acquire(owner(1));
  await time.advance(20000);
  const renewed = await s.renew(owner(1), one.permitId);
  assert.equal(renewed.expiresAt, time.now() + 30000);
  await time.advance(15000);
  assert.equal((await s.status()).active, 1);
  await assert.rejects(s.renew(owner(2), one.permitId), /不属于/);
  await s.release(owner(1), one.permitId, 200);
  await s.close();
});
test('expired lease accepts a bound late 429 without releasing another current lease', async () => {
  const { time, scheduler: s } = setup({ maxActive: 1, minInterval: 0 });
  const old = await s.acquire(owner(1));
  await time.advance(31000);
  const next = await s.acquire(owner(2));
  await assert.rejects(s.release(owner(3), old.permitId, 429), /不属于/);
  const state = await s.release(owner(1), old.permitId, 429, '120');
  assert.equal(state.active, 1);
  assert.equal(state.retryAfterMs, 120000);
  await assert.rejects(s.release(owner(1), old.permitId, 429), /不存在/);
  await s.release(owner(2), next.permitId, 200);
  await s.close();
});
test('cancel and release cannot affect another tab, route or document', async () => {
  const { scheduler: s } = setup({ maxActive: 1, minInterval: 0 });
  const one = await s.acquire(owner(1));
  for (const forged of [
    owner(2),
    { ...owner(1), route: 'https://www.tiktok.com/@other' },
    { ...owner(1), documentId: 'other' },
  ]) {
    await assert.rejects(s.release(forged, one.permitId, 200), /不属于/);
    await s.cancel(forged);
    assert.equal((await s.status()).active, 1);
  }
  await s.cancel(owner(1));
  assert.equal((await s.status()).active, 0);
  await s.close();
});
test('route updates drop queued requests but retain native requests already in flight', async () => {
  const { scheduler: s } = setup({ maxActive: 1, minInterval: 0 });
  const one = await s.acquire(owner(1));
  const queued = assert.rejects(s.acquire(owner(1, 'queued')), /取消/);
  await s.cancelTab(1, 'https://www.tiktok.com/@different', false);
  await queued;
  assert.equal((await s.status()).active, 1);
  await s.release(owner(1), one.permitId, 200);
  await s.close();
});
test('queue requests expire after a short bounded wait', async () => {
  const { time, scheduler: s } = setup({ maxActive: 1, ttl: 60000 });
  await s.acquire(owner(1));
  const queued = assert.rejects(s.acquire(owner(2)), /超时/);
  await flush();
  await time.advance(30000);
  await queued;
  await s.close();
});
test('429 during async owner validation prevents a late permit grant', async () => {
  let allow;
  const gate = new Promise((resolve) => (allow = resolve));
  const { scheduler: s } = setup({
    minInterval: 0,
    validate: async (o) => (o.tabId === 2 ? gate : true),
  });
  const first = await s.acquire(owner(1));
  const queued = assert.rejects(s.acquire(owner(2)), /限流/);
  await flush();
  await s.release(owner(1), first.permitId, 429);
  allow(true);
  await queued;
  await flush();
  assert.equal((await s.status()).active, 0);
  await s.close();
});
test('public URL scope excludes APIs, redirects, arbitrary hosts and credentials', () => {
  for (const value of [
    'https://evil.test/@person',
    'https://www.tiktok.com/api/post/item_list/',
    'https://www.tiktok.com/@person?cookie=1',
    'https://u:p@www.tiktok.com/@person',
    'https://www.tiktok.com:444/@person',
    'https://www.tiktok.com/embed/@person/video/12345',
  ])
    assert.equal(publicHtmlUrl(value), '');
  assert.equal(
    publicHtmlUrl('https://tiktok.com/embed/@person/'),
    'https://www.tiktok.com/embed/@person',
  );
  assert.equal(
    retryDelay('Wed, 14 Sep 2026 12:00:00 GMT', Date.parse('2026-09-13T12:00:00Z')),
    86400000,
  );
});

test('HTML reads deduplicate live requests, reuse short TTL cache and send no cookies', async () => {
  const { time, scheduler: s } = setup({ minInterval: 0 });
  let calls = 0,
    finish;
  const reader = createHtmlReader({
    scheduler: s,
    now: time.now,
    randomId: () => String(++calls),
    fetch: async (url, init) => {
      assert.equal(init.credentials, 'omit');
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers, undefined);
      await new Promise((resolve) => (finish = resolve));
      return { ok: true, status: 200, text: async () => '<html>public</html>' };
    },
  });
  const a = reader.read('https://www.tiktok.com/@person', owner(1)),
    b = reader.read('https://www.tiktok.com/@person', owner(2));
  await flush();
  assert.equal(calls, 1);
  finish();
  assert.equal(await a, await b);
  await reader.read('https://www.tiktok.com/@person');
  assert.equal(calls, 1);
  await time.advance(30001);
  const c = reader.read('https://www.tiktok.com/@person');
  await flush();
  assert.equal(calls, 2);
  finish();
  await c;
  await s.close();
});
test('HTML cache is bounded by UTF-8 bytes and rejects oversize responses', async () => {
  const { scheduler: s } = setup({ minInterval: 0 });
  let text = '中'.repeat(3);
  const reader = createHtmlReader({
    scheduler: s,
    maxBytes: 10,
    totalBytes: 12,
    maxEntries: 2,
    fetch: async () => ({ ok: true, status: 200, text: async () => text }),
  });
  await reader.read('https://www.tiktok.com/@one');
  await reader.read('https://www.tiktok.com/@two');
  assert.equal(reader.inspect().cached, 1);
  assert.equal(reader.inspect().bytes, 9);
  text = '中'.repeat(4);
  await assert.rejects(reader.read('https://www.tiktok.com/@three'), /过大/);
  assert.equal(reader.inspect().cached, 1);
  await s.close();
});
test('HTML 429 applies shared cooldown before caller sees error and is not cached', async () => {
  const { time, scheduler: s } = setup({ minInterval: 0 });
  let calls = 0;
  const reader = createHtmlReader({
    scheduler: s,
    now: time.now,
    fetch: async () => {
      calls++;
      return { ok: false, status: 429, headers: { get: () => '90' } };
    },
  });
  await assert.rejects(reader.read('https://www.tiktok.com/@person'), /限流/);
  assert.equal((await s.status()).retryAfterMs, 90000);
  assert.equal(reader.inspect().cached, 0);
  await assert.rejects(reader.read('https://www.tiktok.com/@person'), /暂缓/);
  assert.equal(calls, 1);
  await s.close();
});
test('cancelling a shared HTML subscriber preserves other tabs and active network slot', async () => {
  const { scheduler: s } = setup({ minInterval: 0, maxActive: 1 });
  let finish;
  const reader = createHtmlReader({
    scheduler: s,
    fetch: async () => {
      await new Promise((resolve) => (finish = resolve));
      return { ok: true, status: 200, text: async () => 'public' };
    },
  });
  const cancelled = assert.rejects(reader.read('https://www.tiktok.com/@person', owner(1)), /取消/);
  const other = reader.read('https://www.tiktok.com/@person', owner(2));
  await flush();
  await reader.cancelTab(1);
  await cancelled;
  assert.equal((await s.status()).active, 1);
  finish();
  assert.equal(await other, 'public');
  assert.equal((await s.status()).active, 0);
  await s.close();
});
test('last HTML subscriber leaving keeps active slot until fetch settles', async () => {
  const { scheduler: s } = setup({ minInterval: 0, maxActive: 1 });
  let finish;
  const reader = createHtmlReader({
    scheduler: s,
    fetch: async () => {
      await new Promise((resolve) => (finish = resolve));
      return { ok: true, status: 200, text: async () => 'public' };
    },
  });
  const cancelled = assert.rejects(reader.read('https://www.tiktok.com/@person', owner(1)), /取消/);
  await flush();
  await reader.cancelTab(1);
  await cancelled;
  assert.equal((await s.status()).active, 1);
  let next;
  const request = s.acquire(owner(2)).then((value) => (next = value));
  await flush();
  assert.equal(next, undefined);
  finish();
  await request;
  assert.equal((await s.status()).active, 1);
  await s.close();
});
test('starts are spaced by a random interval between the minimum and maximum', async () => {
  const draws = [0, 1, 0.5];
  const { time, scheduler: s } = setup({
    maxActive: 1,
    minInterval: 2000,
    maxInterval: 3000,
    random: () => draws.shift() ?? 0,
  });
  const first = await s.acquire(owner(1));
  let second, third;
  const p2 = s.acquire(owner(2)).then((p) => (second = p));
  await s.release(owner(1), first.permitId, 200);
  await time.advance(1999);
  assert.equal(second, undefined, 'random 0 → 2000 ms');
  await time.advance(1);
  await p2;
  const p3 = s.acquire(owner(3)).then((p) => (third = p));
  await s.release(owner(2), second.permitId, 200);
  await time.advance(2999);
  assert.equal(third, undefined, 'random 1 → 3000 ms');
  await time.advance(1);
  await p3;
  await s.close();
});
test('soft limit cools down from 30 s, doubles on repeats, ignores Retry-After and keeps server-error strikes', async () => {
  const { time, scheduler: s, saved } = setup({ minInterval: 0 });
  let permit = await s.acquire(owner(1));
  await s.release(owner(1), permit.permitId, 503);
  assert.equal(saved.at(-1).errorStrikes, 1);
  await time.advance(3000);
  permit = await s.acquire(owner(1));
  let state = await s.release(owner(1), permit.permitId, 'soft-limit', '7200');
  assert.equal(state.retryAfterMs, 30000);
  assert.equal(saved.at(-1).errorStrikes, 1, 'a soft limit is not a success');
  await assert.rejects(s.acquire(owner(2)), /暂缓/);
  await time.advance(30000);
  permit = await s.acquire(owner(1));
  state = await s.release(owner(1), permit.permitId, 'soft-limit');
  assert.equal(state.retryAfterMs, 60000);
  await time.advance(60000);
  permit = await s.acquire(owner(1));
  await assert.rejects(s.release(owner(1), permit.permitId, 'throttled'), /状态无效/);
  await s.close();
});
