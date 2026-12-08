'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const C = require('../extension/collection-ui.js');
const ITEM = '7410624923157916971',
  CID = '7410624923157916973',
  RID = '7410624923157916974';
const author = { uniqueId: 'demo.creator' };
const pageUrl = 'https://www.tiktok.com/@demo.creator';
const page = (scope) => ({ scope, verifiedTarget: true, hasMore: false });
function harness(html = '', url = pageUrl) {
  const dom = new JSDOM(html, { url }),
    win = dom.window;
  win.HTMLElement.prototype.getClientRects = function () {
    return this.hidden ? [] : [{}];
  };
  win.HTMLElement.prototype.scrollTo = function ({ top, left }) {
    const changed = this.scrollTop !== top || this.scrollLeft !== left;
    this.scrollTop = top;
    this.scrollLeft = left;
    if (changed) this.dispatchEvent(new win.Event('scroll'));
  };
  let clock = 0;
  const api = C.create(win, {
    now: () => clock,
    pause: async (ms) => {
      clock += ms;
    },
  });
  return { dom, win, api };
}

test('coverage requires same scope end-of-pagination; a stalled sample or hydration is never complete', () => {
  const items = [{ id: ITEM }];
  assert.equal(C.coverage({ items, pagination: page('posts') }, 'posts', 3000).complete, true);
  assert.equal(C.coverage({ items, pagination: page('comments') }, 'posts', 3000).complete, false);
  assert.equal(
    C.coverage({ items, pagination: { ...page('posts'), verifiedTarget: false } }, 'posts', 3000)
      .complete,
    false,
  );
  assert.equal(
    C.coverage({ items, truncated: true, pagination: page('posts') }, 'posts', 3000).complete,
    false,
  );
  assert.equal(C.coverage({ items }, 'posts', 3000).complete, false);
});

test('comment completion includes every declared reply and remains partial when reply counts are missing', () => {
  const comments = [{ id: CID, parentId: '', replyCount: 1 }];
  const base = { comments, pagination: page('comments') };
  assert.equal(C.coverage(base, 'comments', 1000).topLevelComplete, true);
  assert.equal(C.coverage(base, 'comments', 1000).complete, false);
  comments.push({ id: RID, parentId: CID, replyCount: 0 });
  assert.equal(C.coverage(base, 'comments', 1000).complete, true);
  comments[0].replyCount = null;
  assert.equal(C.coverage(base, 'comments', 1000).complete, false);
});

test('post collection selects Videos, not Liked, and restores original scroll position', async () => {
  const h = harness(
    '<button role="tab" data-e2e="videos-tab" aria-selected="false">Videos</button><button role="tab" aria-selected="true">Liked</button><div data-e2e="user-post-item-list"></div>',
  );
  const tabs = h.win.document.querySelectorAll('[role="tab"]');
  let clicked = 0;
  tabs[0].addEventListener('click', () => {
    clicked++;
    tabs[0].setAttribute('aria-selected', 'true');
    tabs[1].setAttribute('aria-selected', 'false');
  });
  h.win.document.documentElement.scrollTop = 333;
  const result = await h.api.collect({
    kind: 'posts',
    author,
    getSnapshot: () => ({ items: [{ id: ITEM }], pagination: page('posts') }),
  });
  assert.equal(clicked, 1);
  assert.equal(result.status, 'complete');
  assert.equal(result.collected, 1);
  assert.equal(h.win.document.documentElement.scrollTop, 333);
  h.dom.window.close();
});

test('stalled native loading produces partial coverage, while hitting sample limit is explicit', async () => {
  const h = harness('<div data-e2e="user-post-item-list"></div>');
  const result = await h.api.collect({
    kind: 'posts',
    author,
    getSnapshot: () => ({ items: [{ id: ITEM }] }),
  });
  assert.equal(result.status, 'partial');
  assert.match(result.reason, /未取得完整分页结束证据/);
  const capped = await h.api.collect({
    kind: 'posts',
    author,
    limit: 1,
    getSnapshot: () => ({ items: [{ id: ITEM }], pagination: { ...page('posts'), hasMore: true } }),
  });
  assert.equal(capped.status, 'partial');
  assert.match(capped.reason, /达到本次 1 条上限/);
  h.dom.window.close();
});

test('followers do not click Follow; missing public list returns an actionable unavailable result', async () => {
  const h = harness('<button data-e2e="follow-button">Follow</button>');
  let clicks = 0;
  h.win.document.querySelector('button').addEventListener('click', () => clicks++);
  const result = await h.api.collect({ kind: 'followers', author });
  assert.equal(result.status, 'unavailable');
  assert.match(result.reason, /未提供可打开的公开粉丝列表/);
  assert.equal(clicks, 0);
  h.dom.window.close();
});

test('stop and route changes cancel without claiming completion or restoring another page position', async () => {
  const h = harness('<div data-e2e="user-post-item-list"></div>');
  const controller = new AbortController();
  const stopped = await h.api.collect({
    kind: 'posts',
    author,
    signal: controller.signal,
    getSnapshot: () => ({ items: [{ id: ITEM }] }),
    onProgress: () => controller.abort(),
  });
  assert.equal(stopped.status, 'cancelled');
  assert.equal(stopped.complete, false);
  const routed = await h.api.collect({
    kind: 'posts',
    author,
    getSnapshot: () => ({ items: [{ id: ITEM }] }),
    onProgress: () => {
      h.win.history.pushState({}, '', '/@another.creator');
      h.win.document.documentElement.scrollTop = 999;
    },
  });
  assert.equal(routed.status, 'cancelled');
  assert.equal(h.win.document.documentElement.scrollTop, 999);
  h.dom.window.close();
});

test('detail comment capture expands only replies and preserves partial when hidden replies remain', async () => {
  const h = harness(
    '<div data-e2e="comment-list"><button>Like</button><button data-e2e="view-more-1">View 2 replies</button></div>',
    `${pageUrl}/video/${ITEM}`,
  );
  let likes = 0,
    replies = 0;
  const buttons = h.win.document.querySelectorAll('button');
  buttons[0].addEventListener('click', () => likes++);
  buttons[1].addEventListener('click', () => replies++);
  const result = await h.api.collect({
    kind: 'comments',
    author,
    itemId: ITEM,
    getSnapshot: () => ({
      comments: [{ id: CID, replyCount: 2, parentId: '' }],
      pagination: page('comments'),
    }),
  });
  assert.equal(likes, 0);
  assert.equal(replies, 1);
  assert.equal(result.status, 'partial');
  assert.match(result.reason, /部分回复未公开或未能加载/);
  h.dom.window.close();
});

function dimensions(element, height, viewport) {
  Object.defineProperties(element, {
    scrollHeight: { configurable: true, get: () => height },
    clientHeight: { configurable: true, get: () => viewport },
  });
}

test('followers scroll the last account row container, not an earlier overflow shell; long lists do not stop before the bottom', async () => {
  const h = harness(
    '<div role="dialog"><h2>Followers</h2><button aria-label="Close">×</button><div id="wrong" style="overflow-y:auto">Unrelated tab strip</div><div id="list" style="overflow-y:auto"><a href="/@reader.one">Reader one</a><a href="/@reader.last">Reader last</a></div></div>',
  );
  const doc = h.win.document,
    wrong = doc.getElementById('wrong'),
    list = doc.getElementById('list');
  dimensions(wrong, 1200, 200);
  dimensions(list, 14000, 400);
  let captured = 30,
    listScrolls = 0,
    wrongScrolls = 0,
    closed = 0;
  list.addEventListener('scroll', () => {
    listScrolls++;
    if (list.scrollTop >= 13600) captured = 200;
  });
  wrong.addEventListener('scroll', () => wrongScrolls++);
  doc.querySelector('[aria-label="Close"]').addEventListener('click', () => closed++);
  const result = await h.api.collect({
    kind: 'followers',
    author,
    getSnapshot: () => ({
      count: captured,
      expected: 7130,
      pagination: { ...page('followers'), hasMore: true },
    }),
  });
  assert.equal(result.status, 'partial');
  assert.equal(result.collected, 200);
  assert.match(result.reason, /200 条上限/);
  assert.ok(listScrolls > 12);
  assert.equal(wrongScrolls, 0);
  assert.equal(wrong.scrollTop, 0);
  assert.equal(list.scrollTop, 0, 'original list position restored');
  assert.equal(closed, 0, 'manually opened follower dialog stays open');
  h.dom.window.close();
});

test('long post captions are traversed to the load sentinel before stall counting starts', async () => {
  const h = harness('<div data-e2e="user-post-item-list"></div>'),
    doc = h.win.document;
  dimensions(doc.documentElement, 19000, 600);
  let captured = 1,
    scrolls = 0;
  doc.documentElement.addEventListener('scroll', () => {
    scrolls++;
    if (doc.documentElement.scrollTop >= 18400) captured = 2;
  });
  const result = await h.api.collect({
    kind: 'posts',
    author,
    getSnapshot: () => ({
      count: captured,
      pagination: { ...page('posts'), hasMore: captured === 1 },
    }),
  });
  assert.equal(result.status, 'complete');
  assert.equal(result.collected, 2);
  assert.ok(scrolls > 12);
  assert.equal(doc.documentElement.scrollTop, 0);
  h.dom.window.close();
});

test('only the follower dialog opened by this run closes, before the page scroll position is restored', async () => {
  const h = harness('<span data-e2e="followers">Followers</span>'),
    doc = h.win.document;
  doc.documentElement.scrollTop = 777;
  let opened = 0,
    closed = 0;
  doc.querySelector('[data-e2e="followers"]').addEventListener('click', () => {
    opened++;
    const dialog = doc.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.innerHTML =
      '<h2>Followers</h2><button data-e2e="close-icon" aria-label="Close">×</button><a href="/@reader">Reader</a>';
    dialog.querySelector('button').addEventListener('click', () => {
      closed++;
      dialog.remove();
      doc.documentElement.scrollTop = 0;
    });
    doc.body.append(dialog);
  });
  const result = await h.api.collect({
    kind: 'followers',
    author,
    getSnapshot: () => ({ count: 1, pagination: page('followers') }),
  });
  assert.equal(result.status, 'complete');
  assert.equal(opened, 1);
  assert.equal(closed, 1);
  assert.equal(doc.querySelector('[role="dialog"]'), null);
  assert.equal(doc.documentElement.scrollTop, 777);
  h.dom.window.close();
});

test('followers without their own scroll container never scroll an outside ancestor or the profile behind the dialog', async () => {
  const h = harness(
      '<div id="outside" style="overflow-y:auto"><div role="dialog"><h2>Followers</h2><a href="/@reader">Reader</a></div></div>',
    ),
    doc = h.win.document;
  const outside = doc.getElementById('outside');
  dimensions(outside, 8000, 400);
  dimensions(doc.documentElement, 16000, 700);
  let outsideScrolls = 0;
  outside.addEventListener('scroll', (event) => {
    if (event.target === outside) outsideScrolls++;
  });
  const result = await h.api.collect({
    kind: 'followers',
    author,
    getSnapshot: () => ({ count: 30, pagination: { ...page('followers'), hasMore: true } }),
  });
  assert.equal(result.status, 'partial');
  assert.match(result.reason, /未取得完整分页结束证据/);
  assert.equal(outsideScrolls, 0);
  assert.equal(outside.scrollTop, 0);
  assert.equal(doc.documentElement.scrollTop, 0);
  h.dom.window.close();
});

test('TikTok native user-list container loads another page even when account rows are clickable divs rather than anchors', async () => {
  const h = harness(
      '<div role="dialog"><h2>Followers</h2><div id="shell" style="overflow-y:auto">Tabs</div><div id="native-list" class="css-fixture-DivUserListContainer" style="overflow-y:auto"><li><div role="link">Reader</div></li></div></div>',
    ),
    doc = h.win.document;
  const shell = doc.getElementById('shell'),
    list = doc.getElementById('native-list');
  dimensions(shell, 1000, 100);
  dimensions(list, 2600, 569);
  let captured = 30,
    listScrolls = 0;
  list.addEventListener('scroll', () => {
    listScrolls++;
    if (list.scrollTop >= 1831) captured = 60;
  });
  const result = await h.api.collect({
    kind: 'followers',
    author,
    getSnapshot: () => ({
      count: captured,
      expected: 7130,
      pagination: { ...page('followers'), hasMore: true },
    }),
    limit: 60,
  });
  assert.equal(result.status, 'partial');
  assert.equal(result.collected, 60);
  assert.ok(listScrolls > 0);
  assert.equal(shell.scrollTop, 0);
  h.dom.window.close();
});

test('native list bottom is re-entered after loading/throttle; synthetic events alone are not used for pagination', async () => {
  const h = harness(
      '<div role="dialog"><h2>Followers</h2><div id="native-list" class="css-fixture-DivUserListContainer" style="overflow-y:auto"><li>Reader</li></div></div>',
    ),
    list = h.win.document.getElementById('native-list');
  dimensions(list, 1800, 569);
  let captured = 30,
    bottomEntries = 0,
    outsideLoadingZone = true,
    wheelEvents = 0;
  list.addEventListener('wheel', () => wheelEvents++);
  list.addEventListener('scroll', () => {
    if (list.scrollTop < 1231 - 200) outsideLoadingZone = true;
    else if (outsideLoadingZone) {
      outsideLoadingZone = false;
      bottomEntries++;
      if (bottomEntries === 2) captured = 60;
    }
  });
  const result = await h.api.collect({
    kind: 'followers',
    author,
    limit: 60,
    getSnapshot: () => ({
      count: captured,
      expected: 7130,
      pagination: { ...page('followers'), hasMore: true },
    }),
  });
  assert.equal(result.status, 'partial');
  assert.equal(result.collected, 60);
  assert.equal(bottomEntries, 2);
  assert.equal(wheelEvents, 0);
  h.dom.window.close();
});

test('native followers list still limited to thirty remains partial after bounded bottom retries', async () => {
  const h = harness(
      '<div role="dialog"><h2>Followers</h2><div id="native-list" class="css-fixture-DivUserListContainer" style="overflow-y:auto"><li>Reader</li></div></div>',
    ),
    list = h.win.document.getElementById('native-list');
  dimensions(list, 2500, 569);
  let upwards = 0,
    previous = 0;
  list.addEventListener('scroll', () => {
    if (list.scrollTop < previous) upwards++;
    previous = list.scrollTop;
  });
  const result = await h.api.collect({
    kind: 'followers',
    author,
    getSnapshot: () => ({
      count: 30,
      expected: 7130,
      pagination: { ...page('followers'), hasMore: true },
    }),
  });
  assert.equal(result.status, 'partial');
  assert.equal(result.complete, false);
  assert.equal(result.collected, 30);
  assert.equal(result.expected, 7130);
  assert.equal(upwards, 3);
  assert.match(result.reason, /未取得完整分页结束证据/);
  h.dom.window.close();
});

test('end-of-list with thirty of 7130 followers is partial even when isTruncated is absent', async () => {
  const h = harness(
    '<div role="dialog"><h2>Followers</h2><div class="fixture-DivUserListContainer">Reader</div></div>',
  );
  const snapshot = { count: 30, expected: 7130, pagination: page('followers') };
  assert.equal(C.coverage(snapshot, 'followers', 200).complete, false);
  const result = await h.api.collect({ kind: 'followers', author, getSnapshot: () => snapshot });
  assert.equal(result.status, 'partial');
  assert.equal(result.complete, false);
  assert.match(result.reason, /只读取 30 \/ 7130/);
  h.dom.window.close();
});

test('server truncation and numeric errors produce specific partial reasons without claiming completion', async () => {
  const h = harness(
    '<div role="dialog"><h2>Followers</h2><div class="fixture-DivUserListContainer">Reader</div></div>',
  );
  const limited = await h.api.collect({
    kind: 'followers',
    author,
    getSnapshot: () => ({
      count: 30,
      pagination: { ...page('followers'), total: 7130, isTruncated: true },
    }),
  });
  assert.equal(limited.status, 'partial');
  assert.match(limited.reason, /平台限制.*30 \/ 7130/);
  assert.equal(limited.complete, false);
  const error = await h.api.collect({
    kind: 'followers',
    author,
    getSnapshot: () => ({
      count: 30,
      pagination: { ...page('followers'), hasMore: null, statusCode: 10204 },
    }),
  });
  assert.equal(error.status, 'partial');
  assert.match(error.reason, /错误码 10204/);
  assert.equal(error.complete, false);
  const noData = await h.api.collect({
    kind: 'followers',
    author,
    getSnapshot: () => ({ count: 0, pagination: { ...page('followers'), statusCode: 10204 } }),
  });
  assert.equal(noData.status, 'unavailable');
  assert.equal(noData.complete, false);
  h.dom.window.close();
});
