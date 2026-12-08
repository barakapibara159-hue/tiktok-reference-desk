'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { harness } = require('./helpers/content-harness.cjs');
const errorHTML =
  '<div class="native-error"><h2>Something went wrong</h2><p>Sorry about that! Please try again later.</p><button>Refresh</button></div>';
const toolbar = (h) =>
  h.shadows.find((s) => s.host.id === 'canzhao-desk-helper' && s.host.isConnected);

test('traffic: pending state is transient inline text and preserves loaded cards and controls', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  const count = h.all('[data-canzhao-badge]').length;
  h.setTraffic({ pending: 1 });
  await h.flush();
  assert.match(toolbar(h).querySelector('.message').textContent, /排队载入/);
  assert.equal(h.all('[data-canzhao-badge]').length, count);
  assert.ok(h.control('灵感库'));
  h.setTraffic({ pending: 0 });
  await h.flush();
  assert.doesNotMatch(toolbar(h).querySelector('.message').textContent, /排队载入/);
});

test('traffic: no-grid pending notice stays next to profile metadata without a floating panel', async (t) => {
  const h = harness({ items: [] });
  t.after(h.close);
  await h.flush();
  h.document.querySelector('[data-e2e="user-post-item-list"]').remove();
  h.setTraffic({ pending: 1 });
  h.rescan();
  await h.flush();
  assert.equal(h.document.querySelector('#canzhao-desk-helper'), null);
  const meta = h.shadows.find((s) => s.host.id === 'canzhao-profile-meta' && s.host.isConnected);
  assert.match(meta.querySelector('.traffic-status').textContent, /排队载入/);
  h.setTraffic({ pending: 0 });
  await h.flush();
  assert.equal(meta.querySelector('.traffic-status').hidden, true);
});

test('traffic: known cooldown blocks automatic and manual error retry until it expires', async (t) => {
  const h = harness({ items: [] });
  t.after(h.close);
  await h.flush();
  h.document.querySelector('[data-e2e="user-post-item-list"]').innerHTML = errorHTML;
  let clicks = 0;
  h.document.querySelector('.native-error button').addEventListener('click', () => clicks++);
  h.setTraffic({ cooldownUntil: h.window.Date.now() + 60000 });
  h.rescan();
  await h.flush();
  h.advance(5000);
  await h.tickIntervals();
  assert.equal(clicks, 0);
  assert.match(h.snapshot(), /暂缓加载/);
  const retry = h.control('重试载入作品');
  assert.ok(retry.disabled);
  retry.click();
  assert.equal(clicks, 0);
  h.advance(55000);
  await h.tickIntervals();
  assert.equal(clicks, 0);
  h.advance(2000);
  await h.tickIntervals();
  assert.equal(clicks, 1);
});

test('traffic: pending original request prevents duplicate automatic retry and does not claim recovery', async (t) => {
  const h = harness({ items: [] });
  t.after(h.close);
  await h.flush();
  h.document.querySelector('[data-e2e="user-post-item-list"]').innerHTML = errorHTML;
  let clicks = 0;
  h.document.querySelector('.native-error button').addEventListener('click', () => clicks++);
  h.setTraffic({ pending: 1 });
  h.rescan();
  await h.flush();
  h.advance(10000);
  await h.tickIntervals();
  assert.equal(clicks, 0);
  assert.doesNotMatch(h.snapshot(), /作品已载入/);
  h.setTraffic({ pending: 0 });
  await h.flush();
  h.advance(2000);
  await h.tickIntervals();
  assert.equal(clicks, 1);
});
