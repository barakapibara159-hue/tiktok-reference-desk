'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, HANDLE, ORIGIN } = require('./helpers/content-harness.cjs');

test('Users search takes over the inline surface and suppresses video ingest/state', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  assert.ok(h.document.querySelector('#canzhao-desk-helper'));
  h.window.history.pushState({}, '', ORIGIN + '/search/user?q=one');
  h.document.querySelector('[data-e2e="user-page"]').hidden = true;
  const before = h.messages.length;
  h.rescan();
  await h.flush();
  assert.equal(h.document.querySelector('#canzhao-desk-helper'), null);
  assert.equal(h.document.querySelector('#canzhao-profile-meta'), null);
  await h.capture();
  await h.tickIntervals();
  assert.equal(h.document.querySelector('#canzhao-desk-helper'), null);
  assert.equal(
    h.messages.slice(before).some((m) => m.type === 'INGEST' || m.type === 'PAGE_STATE'),
    false,
  );
  await h.navigate(HANDLE, h.items);
  assert.ok(h.document.querySelector('#canzhao-desk-helper'));
  assert.ok(h.messages.slice(before).some((m) => m.type === 'INGEST'));
});

test('same-path search query changes trigger an inline rescan without video state requests', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  // Exercise the real content route watcher via DOM results instead of replacing it.
  h.window.history.pushState({}, '', ORIGIN + '/search/user?q=one');
  const parent = h.document.createElement('main');
  parent.innerHTML =
    '<div data-e2e="search-user-container"><a href="/@first"><img><p data-e2e="search-user-subtitle">Same name</p></a><span data-e2e="search-user-followers">2 Followers</span><button>Follow</button></div>';
  h.document.body.append(parent);
  h.rescan();
  await h.flush();
  assert.equal(
    h.messages.filter((m) => m.type === 'PAGE_SEARCH_SYNC').at(-1)?.authors[0].uniqueId,
    'first',
  );
  h.window.history.pushState({}, '', ORIGIN + '/search/user?q=two');
  parent.querySelector('a').href = '/@second';
  const before = h.messages.length;
  await h.tickIntervals();
  assert.match(
    h.messages.slice(before).find((m) => m.type === 'PAGE_SEARCH_SYNC').pageUrl,
    /q=two/,
  );
  assert.equal(
    h.messages.slice(before).find((m) => m.type === 'PAGE_SEARCH_SYNC').authors[0].uniqueId,
    'second',
  );
  assert.equal(h.document.querySelector('#canzhao-desk-helper'), null);
});
