'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const Search = require('../extension/search-users.js');
const fs = require('node:fs'),
  path = require('node:path'),
  { JSDOM } = require('jsdom');
const wait = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const rowHTML = (handle, count = '1.2K', nickname = 'Same nickname') =>
  `<article data-e2e="search-user-container"><a href="/@${handle}"><img src="https://p16.tiktokcdn.com/avatar.jpg"><h3 data-e2e="search-user-title">${handle}</h3><p data-e2e="search-user-subtitle">${nickname}</p></a><span data-e2e="search-user-followers">${count}</span><button class="native-follow">Follow</button></article>`;
function fixture(
  t,
  {
    rows = [
      ['alice', '1.2K'],
      ['bob', '3万'],
      ['unknown', 'unknown'],
    ],
    handler,
  } = {},
) {
  const dom = new JSDOM(
      `<main><div class="list">${rows.map((row) => rowHTML(...row)).join('')}<p class="native-loader">Loading more…</p></div></main>`,
      { url: 'https://www.tiktok.com/search/user?q=game&t=1', runScripts: 'outside-only' },
    ),
    win = dom.window,
    shadows = [],
    messages = [],
    timers = new Map();
  let serial = 0,
    known = [],
    favorites = new Map(),
    opened = new Map(),
    observerCallback,
    observed;
  win.Element.prototype.getClientRects = function () {
    return this.hidden ? [] : [{}];
  };
  const originalAttach = win.Element.prototype.attachShadow;
  win.Element.prototype.attachShadow = function (options) {
    const shadow = originalAttach.call(this, options);
    shadows.push(shadow);
    return shadow;
  };
  win.setTimeout = (fn, ms) => {
    const id = ++serial;
    timers.set(id, fn);
    return id;
  };
  win.clearTimeout = (id) => timers.delete(id);
  win.MutationObserver = class {
    constructor(fn) {
      observerCallback = fn;
    }
    observe(target, options) {
      observed = options;
    }
    disconnect() {}
  };
  win.chrome = { runtime: { id: 'synthetic-extension' } };
  function normal(message) {
    if (message.type === 'PAGE_SEARCH_SYNC') known = message.authors;
    if (message.type === 'PAGE_SEARCH_FAVORITE') {
      favorites.set(message.handle, message.favorite);
      return { ok: true, uniqueId: message.handle, favorite: message.favorite, synced: true };
    }
    if (message.type === 'PAGE_SEARCH_OPEN') {
      opened.set(message.handle, 12345);
      return { ok: true, uniqueId: message.handle, lastOpenedAt: 12345 };
    }
    return {
      ok: true,
      authors: known.map((author) => ({
        ...author,
        favorite: favorites.get(author.uniqueId) === true,
      })),
      opened: [...opened].map(([uniqueId, lastOpenedAt]) => ({ uniqueId, lastOpenedAt })),
    };
  }
  const send = async (message) => {
    messages.push(JSON.parse(JSON.stringify(message)));
    return handler ? handler(message, normal) : normal(message);
  };
  const source = fs
    .readFileSync(path.resolve(__dirname, '../extension/search-users.js'), 'utf8')
    .replace('if (event.isTrusted) action(event);', 'action(event);');
  win.eval(source);
  const api = win.CanzhaoSearchUsers.create({ window: win, send });
  api.scan();
  async function flush() {
    for (let count = 0; count < 12; count++) {
      await wait();
      if (!timers.size) return;
      const batch = [...timers.values()];
      timers.clear();
      for (const fn of batch) fn();
    }
    throw Error('search scan loop');
  }
  const roots = () => shadows.filter((shadow) => shadow.host.isConnected),
    find = (selector) =>
      roots()
        .map((root) => root.querySelector(selector))
        .find(Boolean),
    control = (label) =>
      roots()
        .flatMap((root) => [...root.querySelectorAll('button')])
        .find(
          (button) => button.textContent === label || button.getAttribute('aria-label') === label,
        );
  const order = () =>
    [...win.document.querySelectorAll('.list > article')].map((row) =>
      row.querySelector('a').getAttribute('href').slice(2),
    );
  const sort = (mode) => {
    const select = find('select');
    select.value = mode;
    select.dispatchEvent(new win.Event('change'));
  };
  t.after(() => {
    api.destroy();
    dom.window.close();
  });
  return {
    win,
    api,
    messages,
    flush,
    find,
    control,
    order,
    sort,
    roots,
    normal,
    observed: () => observed,
    mutate: (mutations) => observerCallback(mutations),
    list: win.document.querySelector('.list'),
  };
}

test('search users: follower counts accept display units and grouping without confusing likes or usernames', () => {
  for (const [text, value] of [
    ['1.2K', 1200],
    ['9.8M', 9800000],
    ['1,234', 1234],
    ['12,345,678', 12345678],
    ['3.5万', 35000],
    ['2千', 2000],
    ['1.1亿', 110000000],
    ['０', 0],
    ['25.3KFollowers', 25300],
    ['粉丝： 1.2万', 12000],
    ['12,500 粉丝', 12500],
  ])
    assert.equal(Search.followers(text), value, text);
  for (const text of [
    '',
    null,
    'unknown',
    '-123',
    '12 likes',
    'user1234',
    '1,23',
    '1.2.3',
    'Infinity',
  ])
    assert.equal(Search.followers(text), null, String(text));
});
test('search users: unknown counts stay last in either direction and ties retain native order', () => {
  const rows = [
    { order: 0, author: { followers: null } },
    { order: 1, author: { followers: 1200 } },
    { order: 2, author: { followers: 0 } },
    { order: 3, author: { followers: 1200 } },
    { order: 4, author: { followers: null } },
  ];
  assert.deepEqual(
    [...rows].sort((a, b) => Search.compare(a, b, 'desc')).map((x) => x.order),
    [1, 3, 2, 0, 4],
  );
  assert.deepEqual(
    [...rows].sort((a, b) => Search.compare(a, b, 'asc')).map((x) => x.order),
    [2, 1, 3, 0, 4],
  );
  assert.deepEqual(
    [...rows]
      .reverse()
      .sort((a, b) => Search.compare(a, b, 'original'))
      .map((x) => x.order),
    [0, 1, 2, 3, 4],
  );
});
test('search users: query identity excludes tracking values and rejects wrong surfaces or ambiguous q', () => {
  const win = { location: new URL('https://www.tiktok.com/search/user?q=game&t=1') };
  win.top = win;
  const first = Search.route(win);
  assert.equal(first.key, 'https://www.tiktok.com/search/user?q=game');
  win.location = new URL('https://www.tiktok.com/search/user?t=2&q=game');
  assert.equal(Search.route(win).key, first.key);
  for (const path of [
    '/search?q=game',
    '/search/video?q=game',
    '/search/user',
    '/search/user?q=',
    '/search/user?q=a&q=b',
    '/@creator',
  ]) {
    win.location = new URL('https://www.tiktok.com' + path);
    assert.equal(Search.route(win), null, path);
  }
});
test('search users: profile identity comes from the exact native profile link, never a display nickname', () => {
  assert.deepEqual(Search.profile('/@UPPER.Name?source=search', 'https://www.tiktok.com'), {
    handle: 'upper.name',
    url: 'https://www.tiktok.com/@upper.name',
  });
  for (const path of [
    'https://evil.example/@person',
    '/@person/video/123',
    '/search/user?q=person',
    '/login',
    'https://www.tiktok.com@evil.example/@person',
  ])
    assert.equal(Search.profile(path, 'https://www.tiktok.com'), null, path);
});

test('search users: sorting moves the original rows, preserves Follow/title/avatar and restores native order', async (t) => {
  const f = fixture(t);
  await f.flush();
  const rows = [...f.list.querySelectorAll('article')],
    follow = rows.map((row) => row.querySelector('.native-follow'));
  let clicks = 0;
  follow.forEach((button) => button.addEventListener('click', () => clicks++));
  f.sort('desc');
  assert.deepEqual(f.order(), ['bob', 'alice', 'unknown']);
  assert.equal(f.list.querySelector('article'), rows[1]);
  f.sort('asc');
  assert.deepEqual(f.order(), ['alice', 'bob', 'unknown']);
  f.sort('original');
  assert.deepEqual(f.order(), ['alice', 'bob', 'unknown']);
  assert.ok(
    rows.every(
      (row, index) =>
        row.querySelector('.native-follow') === follow[index] &&
        row.querySelector('img') &&
        row.querySelector('h3'),
    ),
  );
  assert.equal(clicks, 0);
  assert.equal(f.list.lastElementChild.className, 'native-loader');
  f.sort('desc');
  f.api.destroy();
  assert.deepEqual(f.order(), ['alice', 'bob', 'unknown']);
  assert.equal(f.win.document.querySelector('[data-canzhao-search]'), null);
});
test('search users: infinite rows are sorted and synced as a complete deduplicated handle snapshot', async (t) => {
  const f = fixture(t);
  await f.flush();
  f.sort('desc');
  f.list.insertAdjacentHTML('beforeend', rowHTML('alice', '1.2K') + rowHTML('charlie', '6M'));
  f.api.scan();
  await f.flush();
  assert.deepEqual(f.order(), ['charlie', 'bob', 'alice', 'alice', 'unknown']);
  const sync = f.messages.filter((message) => message.type === 'PAGE_SEARCH_SYNC').at(-1);
  assert.deepEqual(sync.authors.map((author) => author.uniqueId).sort(), [
    'alice',
    'bob',
    'charlie',
    'unknown',
  ]);
  f.control('收藏达人 alice').click();
  await f.flush();
  const saves = f
    .roots()
    .flatMap((root) => [...root.querySelectorAll('[aria-label="收藏达人 alice"]')]);
  assert.equal(saves.length, 2);
  assert.ok(saves.every((button) => button.getAttribute('aria-pressed') === 'true'));
});
test('search users: only successful explicit open marks opened; native links and Follow are untouched', async (t) => {
  const reply = deferred(),
    f = fixture(t, {
      handler: (message, normal) =>
        message.type === 'PAGE_SEARCH_OPEN' ? reply.promise : normal(message),
    });
  await f.flush();
  f.control('新开主页 alice').click();
  f.control('新开主页 alice').click();
  await f.flush();
  assert.equal(f.messages.filter((message) => message.type === 'PAGE_SEARCH_OPEN').length, 1);
  assert.equal(f.control('新开主页 alice').disabled, true);
  assert.equal(f.find('.opened').hidden, true);
  reply.resolve({ ok: true, uniqueId: 'alice', lastOpenedAt: 12345 });
  await f.flush();
  assert.equal(f.find('.opened').hidden, false);
  assert.equal(f.control('新开主页 alice').disabled, false);
});
test('search users: pending favorite disables duplicates, supports cancellation and does not mark failed opens', async (t) => {
  const reply = deferred();
  let delay = true;
  const f = fixture(t, {
    handler: (message, normal) =>
      message.type === 'PAGE_SEARCH_OPEN'
        ? { ok: false, error: 'Open failed' }
        : message.type === 'PAGE_SEARCH_FAVORITE' && delay
          ? reply.promise
          : normal(message),
  });
  await f.flush();
  f.control('收藏达人 alice').click();
  f.control('收藏达人 alice').click();
  await f.flush();
  assert.equal(f.control('收藏达人 alice').disabled, true);
  assert.equal(f.messages.filter((message) => message.type === 'PAGE_SEARCH_FAVORITE').length, 1);
  f.normal({ type: 'PAGE_SEARCH_FAVORITE', handle: 'alice', favorite: true });
  reply.resolve({ ok: true, uniqueId: 'alice', favorite: true });
  await f.flush();
  delay = false;
  assert.equal(f.control('收藏达人 alice').getAttribute('aria-pressed'), 'true');
  f.control('收藏达人 alice').click();
  await f.flush();
  assert.equal(f.control('收藏达人 alice').getAttribute('aria-pressed'), 'false');
  f.control('新开主页 alice').click();
  await f.flush();
  assert.equal(f.find('.opened').hidden, true);
  assert.match(f.find('.message').textContent, /Open failed/);
});
test('search users: q changes discard old callbacks and old unchanged rows, while tracking-only changes keep the same generation', async (t) => {
  const old = deferred();
  let first = true;
  const f = fixture(t, {
    handler: (message, normal) =>
      message.type === 'PAGE_SEARCH_SYNC' && first
        ? ((first = false), old.promise)
        : normal(message),
  });
  await f.flush();
  f.win.history.pushState({}, '', '/search/user?q=new');
  f.api.scan();
  assert.equal(f.win.document.querySelector('[data-canzhao-search]'), null);
  f.list.innerHTML = rowHTML('newperson', '9K');
  f.api.scan();
  await f.flush();
  old.resolve({
    ok: true,
    authors: [{ uniqueId: 'newperson', favorite: true }],
    opened: [{ uniqueId: 'newperson', lastOpenedAt: 999 }],
  });
  await f.flush();
  assert.equal(f.control('收藏达人 newperson').getAttribute('aria-pressed'), 'false');
  assert.equal(f.find('.opened').hidden, true);
  const calls = f.messages.length;
  f.win.history.pushState({}, '', '/search/user?q=new&t=2');
  f.api.scan();
  await f.flush();
  assert.equal(f.messages.length, calls);
  assert.ok(f.control('收藏达人 newperson'));
});
test('search users: reused native row is re-read and cannot submit the previous handle between scans', async (t) => {
  const f = fixture(t);
  await f.flush();
  const row = f.list.querySelector('article'),
    oldSave = f.control('收藏达人 alice');
  row.querySelector('a').setAttribute('href', '/@replacement');
  row.querySelector('h3').textContent = 'replacement';
  oldSave.click();
  await f.flush();
  assert.equal(f.messages.filter((message) => message.type === 'PAGE_SEARCH_FAVORITE').length, 0);
  assert.ok(f.control('收藏达人 replacement'));
  assert.ok(f.observed().characterData);
  assert.deepEqual([...f.observed().attributeFilter], ['href', 'src']);
});
test('search users: stale same-query state cannot undo a confirmed favorite', async (t) => {
  const old = deferred();
  let stateCalls = 0;
  const f = fixture(t, {
    handler: (message, normal) =>
      message.type === 'PAGE_SEARCH_STATE' && ++stateCalls === 1 ? old.promise : normal(message),
  });
  await f.flush();
  f.win.dispatchEvent(new f.win.Event('focus'));
  await f.flush();
  f.control('收藏达人 alice').click();
  await f.flush();
  assert.equal(f.control('收藏达人 alice').getAttribute('aria-pressed'), 'true');
  old.resolve({ ok: true, authors: [{ uniqueId: 'alice', favorite: false }], opened: [] });
  await f.flush();
  assert.equal(f.control('收藏达人 alice').getAttribute('aria-pressed'), 'true');
  assert.ok(stateCalls >= 2);
});
test('search users: zero rows remove stale controls; failed sync can be retried without a native DOM change', async (t) => {
  let failed = true;
  const f = fixture(t, {
    handler: (message, normal) =>
      message.type === 'PAGE_SEARCH_SYNC' && failed
        ? { ok: false, error: 'Try later' }
        : normal(message),
  });
  await f.flush();
  assert.equal(f.control('收藏达人 alice').disabled, true);
  assert.equal(f.control('重试').hidden, false);
  failed = false;
  f.control('重试').click();
  await f.flush();
  assert.equal(f.control('收藏达人 alice').disabled, false);
  f.list.replaceChildren();
  f.api.scan();
  assert.equal(f.win.document.querySelector('[data-canzhao-search]'), null);
  assert.equal(f.api.active(), true);
});
test('search users: invalid extension visibly offers manual page refresh and does not claim favorite success', async (t) => {
  const f = fixture(t, {
    handler: (message, normal) =>
      message.type === 'PAGE_SEARCH_FAVORITE'
        ? { ok: false, error: 'Extension context invalidated.' }
        : normal(message),
  });
  await f.flush();
  f.control('收藏达人 alice').click();
  await f.flush();
  assert.equal(f.control('收藏达人 alice').getAttribute('aria-pressed'), 'false');
  assert.equal(f.control('收藏达人 alice').disabled, true);
  assert.equal(f.control('刷新页面').hidden, false);
  assert.match(f.find('.message').textContent, /刷新/);
});

test('search users: live-observed outer profile links remain whole sortable rows, with controls inside the info column', async (t) => {
  const f = fixture(t, { rows: [] });
  // Outer nesting and the class component name were inspected in live Chrome;
  // account values here are synthetic. Native numeric/Followers and Likes are siblings.
  f.list.className = 'css-skbq4n-5e6d46e3--DivPanelContainer';
  const native = (handle, count, likes) =>
    `<a class="link-a11y-focus" href="/@${handle}"><div class="DivSearchItemContainer"><div class="DivSearchUserItemContainer"><div><div class="user-avatar-container"><img class="user-avatar" alt="Avatar for ${handle}" src="https://p16.tiktokcdn.com/avatar.jpg"></div><div data-test-info><div><p style="font-weight:bold">Same nickname</p></div><div><p>${handle}</p></div><div><div><p>${count}</p><p>Followers</p></div><p>·</p><div><p>${likes}</p><p>Likes</p></div></div></div></div><div class="TUXFollowWrap"><button data-e2e="follow-back">Follow</button></div></div></div></a>`;
  f.list.innerHTML =
    native('first.creator', '800', '999K') + native('second.creator', '1.2K', '98K');
  const original = [...f.list.children];
  f.api.scan();
  await f.flush();
  const rows = Search.readRows(f.win);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.element.tagName === 'A'));
  assert.deepEqual(
    rows.map((row) => row.author.followers),
    [800, 1200],
  );
  assert.deepEqual(
    rows.map((row) => row.author.uniqueId),
    ['first.creator', 'second.creator'],
  );
  for (const row of original) {
    assert.ok(row.querySelector('[data-test-info] > [data-canzhao-search]'));
    assert.equal(row.querySelector('.DivSearchUserItemContainer').children.length, 2);
    assert.ok(row.querySelector('[data-e2e="follow-back"]'));
  }
  f.sort('desc');
  assert.equal(f.list.querySelector('a'), original[1]);
  f.sort('original');
  assert.equal(f.list.querySelector('a'), original[0]);
});
