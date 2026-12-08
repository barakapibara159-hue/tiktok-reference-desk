'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  S = require('../extension/search-state.js');
const url = 'https://www.tiktok.com/search/user?q=cat',
  owner = { tabId: 1, documentId: 'doc1', key: S.route(url).key };
const row = {
  uniqueId: 'Demo.Creator',
  id: '7101234567890123456',
  nickname: 'Same name',
  avatar: 'https://example.test/avatar.jpg',
  followers: 1200,
};
test('search route binds Users and exact decoded q while ignoring tracking parameters', () => {
  assert.equal(S.route(url + '&t=2').key, S.route(url + '&t=3&from=search').key);
  assert.equal(S.route(url.replace('cat', 'cat%20dog')).q, 'cat dog');
  assert.notEqual(S.route(url).key, S.route(url.replace('cat', 'Cat')).key);
  for (const bad of [
    'https://www.tiktok.com/search?q=cat',
    'https://evil.test/search/user?q=cat',
    url + '&q=cat',
    'http://www.tiktok.com/search/user?q=cat',
    url.replace('cat', '%00'),
    'https://x@www.tiktok.com/search/user?q=cat',
  ])
    assert.equal(S.route(bad), null);
  assert.equal(S.profileHandle('https://www.tiktok.com/@DEMO.Creator?x=1'), 'demo.creator');
  assert.equal(
    S.profileHandle('https://www.tiktok.com/@demo.creator/video/7101234567890123456'),
    '',
  );
});
test('search authors whitelist fields and reject malformed identities counts and text', () => {
  const r = S.author({
    ...row,
    favorite: true,
    category: 'injected',
    region: 'MX',
    token: 'secret',
  });
  assert.deepEqual(Object.keys(r).sort(), ['avatar', 'followers', 'id', 'nickname', 'uniqueId']);
  assert.equal(r.uniqueId, 'demo.creator');
  for (const value of [
    { ...row, uniqueId: 'https://evil.test' },
    { ...row, id: 7101234567890123456 },
    { ...row, nickname: 'x'.repeat(201) },
    { ...row, avatar: 'javascript:alert(1)' },
    { ...row, avatar: 'https://a:b@example.test/a' },
    { ...row, followers: -1 },
    { ...row, followers: '1K' },
  ])
    assert.throws(() => S.author(value));
});
test('known rows bind tab document and search query and snapshot replacement removes old rows', async () => {
  const s = S.create();
  s.sync(owner, [row]);
  assert.equal(s.known(owner, 'DEMO.Creator').id, row.id);
  for (const changed of [
    { ...owner, tabId: 2 },
    { ...owner, documentId: 'doc2' },
    { ...owner, key: S.route(url.replace('cat', 'dog')).key },
  ])
    assert.throws(() => s.known(changed, row.uniqueId));
  s.sync(owner, [{ ...row, uniqueId: 'other' }]);
  assert.throws(() => s.known(owner, row.uniqueId));
  assert.equal(s.known(owner, 'other').nickname, row.nickname);
  const state = await s.state(owner, [{ ...row, uniqueId: 'other', favorite: false }]);
  assert.equal(state.authors[0].favorite, false);
});
test('conflicting stable account IDs never inherit favorites and duplicate identities are rejected', async () => {
  const s = S.create();
  s.sync(owner, [row]);
  const state = await s.state(owner, [{ ...row, id: '7101234567890123457', favorite: true }]);
  assert.equal(state.authors[0].favorite, false);
  assert.throws(() => s.sync(owner, [row, { ...row, id: '7101234567890123457' }]));
  assert.throws(() => s.sync(owner, Array(1001).fill(row)));
  assert.equal(s.known(owner, row.uniqueId).id, row.id);
});
test('opened records are bounded persistent normalized and returned only for this search', async () => {
  let now = 1000,
    saved = [];
  const s = S.create({
    now: () => now,
    save: async (rows) => {
      saved = structuredClone(rows);
    },
    limits: { opened: 2 },
  });
  s.sync(owner, [row, { uniqueId: 'other' }]);
  await s.mark(['DEMO.Creator']);
  now = 2000;
  await s.mark(['other']);
  now = 3000;
  await s.mark(['third']);
  assert.deepEqual(
    saved.map((x) => x.uniqueId),
    ['third', 'other'],
  );
  const state = await s.state(owner);
  assert.deepEqual(state.opened, [{ uniqueId: 'other', lastOpenedAt: 2000 }]);
  const restored = S.create({ now: () => now, load: async () => saved });
  restored.sync(owner, [{ uniqueId: 'other' }]);
  assert.deepEqual((await restored.state(owner)).opened, state.opened);
  await restored.mark(['other'], { onlyNew: true });
  assert.equal((await restored.state(owner)).opened[0].lastOpenedAt, 2000);
});
test('restart asks the UI to resync and context TTL and tab cleanup remove stale authority', async () => {
  let now = 1000;
  const s = S.create({ now: () => now, limits: { contextTtl: 100, contexts: 2 } });
  assert.equal((await s.state(owner)).needsSync, true);
  s.sync(owner, [row]);
  assert.equal((await s.state(owner)).needsSync, false);
  now += 100;
  assert.throws(() => s.known(owner, row.uniqueId));
  s.sync(owner, [row]);
  s.clearTab(1, owner.key);
  assert.equal(s.known(owner, row.uniqueId).id, row.id);
  s.clearTab(1);
  assert.throws(() => s.known(owner, row.uniqueId));
  s.sync(owner, [row]);
  s.sync({ ...owner, tabId: 2 }, [row]);
  s.sync({ ...owner, tabId: 3 }, [row]);
  assert.throws(() => s.known(owner, row.uniqueId));
});
test('concurrent opened writes preserve both successful visits', async () => {
  let stored = [];
  const s = S.create({
    now: () => 1000,
    save: async (value) => {
      await Promise.resolve();
      stored = structuredClone(value);
    },
  });
  await Promise.all([s.mark(['first']), s.mark(['second'])]);
  assert.deepEqual(stored.map((x) => x.uniqueId).sort(), ['first', 'second']);
});
test('failed visit persistence cannot appear as a confirmed mark and oversized sync is atomic', async () => {
  const s = S.create({
    save: async () => {
      throw Error('storage unavailable');
    },
    limits: { rowBytes: 500 },
  });
  s.sync(owner, [row]);
  await assert.rejects(s.mark([row.uniqueId]));
  assert.deepEqual((await s.state(owner)).opened, []);
  assert.throws(() =>
    s.sync(owner, [{ ...row, avatar: 'https://example.test/' + 'a'.repeat(1000) }]),
  );
  assert.equal(s.known(owner, row.uniqueId).avatar, row.avatar);
});
