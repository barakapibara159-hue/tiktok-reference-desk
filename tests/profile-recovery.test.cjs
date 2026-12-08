'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const R = require('../extension/profile-recovery.js');
const { harness, item } = require('./helpers/content-harness.cjs');
const errorHTML =
  '<div class="native-error"><h2>Something went wrong</h2><p>Sorry about that! Please try again later.</p><button>Refresh</button></div>';
const postHTML =
  '<div data-e2e="user-post-item"><a href="https://www.tiktok.com/@sample/video/7410624923157916971"><img alt="Native post"></a></div>';
function fixture({ error = errorHTML, tab = 'Videos', path = '/@sample' } = {}) {
  const dom = new JSDOM(
    `<body><main><section data-e2e="user-page"><h1 data-e2e="user-title">sample</h1><div role="tablist"><button role="tab" aria-selected="true">${tab}</button></div><div class="posts">${error}</div></section></main></body>`,
    { url: 'https://www.tiktok.com' + path, pretendToBeVisual: true },
  );
  const win = dom.window,
    doc = win.document;
  let clock = 0,
    hidden = false,
    focused = true,
    busy = false,
    clicks = 0,
    recovered = 0,
    scans = 0;
  win.Element.prototype.getClientRects = function () {
    for (let e = this; e?.nodeType === 1; e = e.parentElement)
      if (e.hidden || e.getAttribute('aria-hidden') === 'true' || e.style.display === 'none')
        return [];
    return [{}];
  };
  Object.defineProperty(doc, 'hidden', { get: () => hidden });
  doc.hasFocus = () => focused;
  win.setInterval = () => 1;
  win.clearInterval = () => {};
  const query = doc.querySelectorAll.bind(doc);
  doc.querySelectorAll = (...args) => {
    scans++;
    return query(...args);
  };
  doc.addEventListener('click', (event) => {
    if (event.target.matches('.native-error button')) clicks++;
  });
  const changes = [],
    retries = [];
  const recovery = R.create(win, {
    now: () => clock,
    isResearchActive: () => busy,
    onRecovered: () => recovered++,
    onRetry: (kind) => retries.push(kind),
    onChange: (state) => changes.push(state),
  });
  return {
    win,
    doc,
    recovery,
    changes,
    retries,
    check: () => recovery.check(),
    tick: (ms) => {
      clock += ms;
      return recovery.check();
    },
    hidden: (value) => {
      hidden = value;
    },
    focus: (value) => {
      focused = value;
    },
    busy: (value) => {
      busy = value;
    },
    counts: () => ({ clicks, recovered, scans }),
    addPost: () => doc.querySelector('.posts').insertAdjacentHTML('beforeend', postHTML),
    close: () => {
      recovery.disconnect();
      dom.window.close();
    },
  };
}

test('native error must be stable for two seconds; one automatic retry per route/document', (t) => {
  const f = fixture();
  t.after(f.close);
  assert.equal(f.check().active, true);
  f.tick(1999);
  assert.equal(f.counts().clicks, 0);
  f.tick(1);
  assert.equal(f.counts().clicks, 1);
  f.tick(60000);
  assert.equal(f.counts().clicks, 1);
  assert.equal(f.counts().recovered, 0);
  assert.match(f.recovery.state().message, /暂未载入/);
});
test('adjacent text nodes and explicit Chinese error text both match', (t) => {
  for (const error of [
    errorHTML,
    '<div class="native-error"><h2>出错了</h2><p>抱歉，请稍后再试。</p><button>刷新</button></div>',
  ]) {
    const f = fixture({ error });
    t.after(f.close);
    f.check();
    f.tick(2000);
    assert.equal(f.counts().clicks, 1);
  }
});
test('wrong routes, selected non-Videos tabs, dialogs, hidden errors and unrelated sidebar errors are excluded', (t) => {
  for (const config of [
    { tab: 'Liked' },
    { tab: 'Reposts' },
    { path: '/explore' },
    { path: '/ @sample'.replace(' ', '') + '/video/7410624923157916971' },
  ]) {
    const f = fixture(config);
    t.after(f.close);
    f.check();
    f.tick(3000);
    assert.equal(f.counts().clicks, 0);
    assert.equal(f.recovery.state().active, false);
  }
  for (const where of ['hidden', 'dialog', 'sidebar']) {
    const f = fixture();
    t.after(f.close);
    const error = f.doc.querySelector('.native-error');
    if (where === 'hidden') error.hidden = true;
    if (where === 'dialog') error.setAttribute('role', 'dialog');
    if (where === 'sidebar') {
      const aside = f.doc.createElement('aside');
      f.doc.body.append(aside);
      aside.append(error);
    }
    f.check();
    f.tick(3000);
    assert.equal(f.counts().clicks, 0);
  }
});
test('title, explanation and Refresh must be visible together inside one compact block', (t) => {
  for (const error of [
    '<div><h2>Something went wrong</h2><button>Refresh</button></div>',
    `<div>${'unrelated '.repeat(40)}${errorHTML}</div>`,
    '<div class="native-error"><h2 hidden>Something went wrong</h2><p>Please try again later.</p><button>Refresh</button></div>',
  ]) {
    const f = fixture({ error });
    t.after(f.close);
    // The long outer container may contain a valid small native block; only test the ambiguous outer text without that small boundary.
    if (error.includes('unrelated'))
      f.doc
        .querySelector('.native-error')
        .replaceWith(...f.doc.querySelector('.native-error').childNodes);
    f.check();
    f.tick(3000);
    assert.equal(f.counts().clicks, 0);
  }
});
test('background checks avoid DOM inspection and foreground stability starts again; collecting blocks retries', (t) => {
  const f = fixture();
  t.after(f.close);
  f.hidden(true);
  const before = f.counts().scans;
  f.check();
  f.tick(5000);
  assert.equal(f.counts().scans, before);
  assert.equal(f.counts().clicks, 0);
  f.hidden(false);
  f.check();
  f.tick(1000);
  f.focus(false);
  f.tick(5000);
  f.focus(true);
  f.check();
  f.tick(1999);
  assert.equal(f.counts().clicks, 0);
  f.busy(true);
  f.tick(1);
  assert.equal(f.counts().clicks, 0);
  assert.equal(f.recovery.retry(), false);
  f.busy(false);
  f.check();
  f.tick(2000);
  assert.equal(f.counts().clicks, 1);
});
test('visible and extension-filtered native posts suppress retries, even when cached data/error coexist', (t) => {
  for (const filtered of [false, true]) {
    const f = fixture();
    t.after(f.close);
    f.addPost();
    if (filtered) {
      const post = f.doc.querySelector('[data-e2e="user-post-item"]');
      post.setAttribute('data-canzhao-filtered', '');
      post.style.display = 'none';
    }
    f.check();
    f.tick(3000);
    assert.equal(f.counts().clicks, 0);
    assert.equal(f.counts().recovered, 0);
    assert.equal(f.recovery.state().active, false);
  }
});
test('manual and direct native retries observe cooldown and suppress future automatic retry', (t) => {
  const f = fixture();
  t.after(f.close);
  f.check();
  assert.equal(f.recovery.retry(), true);
  assert.equal(f.counts().clicks, 1);
  assert.equal(f.recovery.retry(), false);
  f.tick(29999);
  assert.equal(f.recovery.retry(), false);
  f.tick(1);
  assert.equal(f.counts().clicks, 1);
  assert.equal(f.recovery.retry(), true);
  assert.equal(f.counts().clicks, 2);
  const g = fixture();
  t.after(g.close);
  g.check();
  g.doc.querySelector('.native-error button').click();
  g.tick(60000);
  assert.equal(g.counts().clicks, 1);
  assert.deepEqual(g.retries, ['native']);
});
test('only real visible posts with the error gone confirm recovery; a disappearing error or partial list does not', (t) => {
  const f = fixture();
  t.after(f.close);
  f.check();
  f.tick(2000);
  const error = f.doc.querySelector('.native-error');
  error.remove();
  f.tick(5000);
  assert.equal(f.counts().recovered, 0);
  f.doc.querySelector('.posts').append(error);
  f.addPost();
  f.check();
  assert.equal(f.counts().recovered, 0);
  error.remove();
  f.check();
  assert.equal(f.counts().recovered, 1);
  assert.equal(f.doc.querySelector('#canzhao-profile-recovery'), null);
  f.check();
  assert.equal(f.counts().recovered, 1);
});
test('SPA cleanup preserves once-per-route history and disconnect removes notice/listeners', (t) => {
  const f = fixture();
  t.after(f.close);
  f.check();
  f.tick(2000);
  f.win.history.pushState({}, '', '/@another');
  f.check();
  f.tick(2000);
  assert.equal(f.counts().clicks, 2);
  f.win.history.pushState({}, '', '/@sample');
  f.check();
  f.tick(60000);
  assert.equal(f.counts().clicks, 2);
  f.win.history.pushState({}, '', '/explore');
  f.check();
  assert.equal(f.doc.querySelector('#canzhao-profile-recovery'), null);
  f.win.history.pushState({}, '', '/@sample');
  f.check();
  f.recovery.disconnect();
  assert.equal(f.doc.querySelector('#canzhao-profile-recovery'), null);
  f.tick(30000);
  assert.equal(f.counts().clicks, 2);
});

test('inline recovery handles no-grid errors without a large fallback panel and keeps cached records from faking success', async (t) => {
  const h = harness({ items: [] });
  t.after(h.close);
  await h.capture([item(0)]);
  const grid = h.document.querySelector('[data-e2e="user-post-item-list"]');
  grid.insertAdjacentHTML('beforebegin', errorHTML);
  grid.remove();
  let clicks = 0;
  h.document.querySelector('.native-error button').addEventListener('click', () => clicks++);
  h.rescan();
  await h.flush();
  assert.ok(h.document.querySelector('#canzhao-profile-recovery'));
  assert.equal(h.document.querySelector('#canzhao-desk-helper'), null);
  h.advance(2000);
  await h.tickIntervals();
  assert.equal(clicks, 1);
  assert.doesNotMatch(h.snapshot(), /作品已载入/);
  assert.equal(h.stored.items.length, 0);
});
test('inline toolbar refresh retries the native error while healthy refresh only refreshes captured state', async (t) => {
  const h = harness({ items: [] });
  t.after(h.close);
  await h.flush();
  h.document.querySelector('[data-e2e="user-post-item-list"]').innerHTML = errorHTML;
  let clicks = 0;
  h.document.querySelector('.native-error button').addEventListener('click', () => clicks++);
  h.rescan();
  await h.flush();
  h.control('刷新').click();
  await h.flush();
  assert.equal(clicks, 1);
  assert.doesNotMatch(h.snapshot(), /已刷新|作品已载入/);
  const g = harness();
  t.after(g.close);
  await g.capture();
  g.messages.length = 0;
  g.control('刷新').click();
  await g.flush();
  assert.ok(g.messages.some((message) => message.type === 'PAGE_STATE'));
  assert.doesNotMatch(g.snapshot(), /作品已载入/);
});
