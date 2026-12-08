'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

function sample() {
  return {
    ok: true,
    synced: true,
    items: [
      {
        id: '7410624923157916971',
        kind: 'video',
        url: 'https://www.tiktok.com/@alpha/video/7410624923157916971',
        author: { uniqueId: 'alpha' },
        description: 'City camera movement',
        category: '旅行',
        favorite: true,
        cover: 'https://p16.tiktokcdn.com/cover.jpg',
        createTime: 1700000000,
        tags: ['镜头'],
        note: '值得拆解',
        firstFrame: 'media/one/first.jpg',
        analysisPath: 'jobs/one/report.md',
      },
      {
        id: '7410624923157916972',
        kind: 'photo',
        url: 'https://www.tiktok.com/@beta/photo/7410624923157916972',
        author: { uniqueId: 'beta' },
        description: 'Product photo album',
        category: '',
        favorite: true,
      },
      {
        id: '7410624923157916973',
        kind: 'video',
        url: 'https://www.tiktok.com/@alpha/video/7410624923157916973',
        author: { uniqueId: 'alpha' },
        description: 'Unfavorited reference',
        category: '已取消',
        favorite: false,
      },
    ],
    authors: [
      {
        id: '7001234567890123456',
        uniqueId: 'alpha',
        nickname: '阿尔法',
        avatar: 'https://p16.tiktokcdn.com/avatar-alpha.jpg',
        region: 'JP',
        category: '旅行',
        favorite: true,
      },
      {
        id: '7001234567890123457',
        uniqueId: 'beta',
        nickname: 'Beta creator',
        avatar: '',
        region: null,
        category: '产品',
        favorite: true,
      },
      {
        id: '7001234567890123458',
        uniqueId: 'removed',
        nickname: 'Removed',
        avatar: '',
        category: '已取消',
        favorite: false,
      },
    ],
  };
}
function fixture({ data = sample() } = {}) {
  const dom = new JSDOM('<!doctype html><body><main id="native">TikTok page</main></body>', {
    url: 'https://www.tiktok.com/@current.creator',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const win = dom.window,
    doc = win.document,
    calls = [],
    actions = [],
    notes = [],
    assets = [];
  let current = null;
  const state = { data: structuredClone(data), fail: false, wait: null };
  function node(tag, text, attrs = {}) {
    const el = doc.createElement(tag);
    if (text !== undefined) el.textContent = text;
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
    return el;
  }
  function button(text, fn, attrs = {}) {
    const el = node('button', text, attrs);
    el.addEventListener('click', (event) => {
      event.preventDefault();
      return fn(event);
    });
    return el;
  }
  const ctx = {
    node,
    button,
    createDrawer(title, view) {
      current?.host.remove();
      const host = node('div'),
        shadow = host.attachShadow({ mode: 'closed' }),
        body = node('div');
      shadow.append(node('h2', title), body);
      doc.body.append(host);
      current = { host, shadow, body, view };
      return current;
    },
    isCurrent: (panel) => current === panel,
    async send(message) {
      calls.push(structuredClone(message));
      if (state.wait) await state.wait;
      if (message.type === 'PAGE_LIBRARY') return structuredClone(state.data);
      if (state.fail) return { ok: false, error: 'Synthetic category failure' };
      assert.equal(message.type, 'PAGE_LIBRARY_UPDATE');
      const group = message.kind === 'item' ? 'items' : 'authors',
        entry = state.data[group].find(
          (value) => (message.kind === 'item' ? value.id : value.uniqueId) === message.id,
        );
      assert.ok(entry?.favorite);
      entry.category = message.patch.category;
      return structuredClone(state.data);
    },
    runAction: (action, ids) => actions.push({ action, ids: Array.from(ids) }),
    openNote: (item) => notes.push(item),
    openAsset: (file) => assets.push(file),
    formatDate: () => '测试日期',
  };
  win.eval(fs.readFileSync(path.join(__dirname, '../extension/library-ui.js'), 'utf8'));
  return {
    win,
    doc,
    state,
    calls,
    actions,
    notes,
    assets,
    ctx,
    open: () => win.CanzhaoLibraryUI.open(ctx),
    panel: () => current,
    find: (selector) => current.shadow.querySelector(selector),
    all: (selector) => [...current.shadow.querySelectorAll(selector)],
    button: (label) =>
      [...current.shadow.querySelectorAll('button')].find(
        (el) => el.textContent === label || el.getAttribute('aria-label') === label,
      ),
    rows: () => [...current.shadow.querySelectorAll('[data-library-id]')],
    dismiss: () => {
      current?.host.remove();
      current = null;
    },
    flush: async () => {
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
    },
    close: () => {
      current?.host.remove();
      dom.window.close();
    },
  };
}
function choose(f, text) {
  const select = f.find('[aria-label="筛选收藏分类"]'),
    option = [...select.options].find((value) => value.textContent === text);
  assert.ok(option, `Missing category ${text}`);
  select.value = option.value;
  select.dispatchEvent(new f.win.Event('change'));
}
async function saveCategory(f, kind, id, value) {
  f.button(`分类${kind === 'author' ? '达人' : '作品'} ${id}`).click();
  f.find('[aria-label="分类名称"]').value = value;
  f.button('保存分类').click();
  await f.flush();
}

test('library keeps in-page tabs, search, source links and original work actions', async (t) => {
  const f = fixture();
  t.after(f.close);
  await f.open();
  assert.deepEqual(f.calls, [{ type: 'PAGE_LIBRARY' }]);
  assert.equal(f.panel().view, 'library');
  assert.equal(f.rows().length, 2);
  assert.equal(f.button('作品 2').getAttribute('aria-selected'), 'true');
  assert.equal(f.button('达人 2').getAttribute('aria-selected'), 'false');
  const first = f.rows()[0];
  assert.match(first.textContent, /测试日期/);
  assert.equal(first.querySelector('a').href, sample().items[0].url);
  for (const label of ['下载', '标签 / 备注', '查看首帧', '报告'])
    [...first.querySelectorAll('button')].find((el) => el.textContent === label).click();
  assert.deepEqual(f.actions, [{ action: 'DOWNLOAD', ids: [sample().items[0].id] }]);
  assert.equal(f.notes[0].note, '值得拆解');
  assert.deepEqual(f.assets, ['media/one/first.jpg', 'jobs/one/report.md']);
  f.button('达人 2').click();
  assert.equal(f.button('达人 2').getAttribute('aria-selected'), 'true');
  assert.equal(f.button('作品 2').getAttribute('aria-selected'), 'false');
  assert.equal(f.rows().length, 2);
  assert.equal(f.rows()[0].querySelector('a').href, 'https://www.tiktok.com/@alpha');
  const search = f.find('[aria-label="搜索灵感库"]');
  search.value = 'beta';
  search.dispatchEvent(new f.win.Event('input'));
  assert.equal(f.rows().length, 1);
  assert.equal(f.rows()[0].dataset.libraryId, 'beta');
  assert.equal(f.win.location.href, 'https://www.tiktok.com/@current.creator');
  assert.equal(f.doc.querySelector('#native').textContent, 'TikTok page');
});

test('shared category filtering works across work and author tabs and includes uncategorized', async (t) => {
  const f = fixture();
  t.after(f.close);
  await f.open();
  const labels = [...f.find('[aria-label="筛选收藏分类"]').options].map(
    (option) => option.textContent,
  );
  assert.ok(labels.includes('旅行'));
  assert.ok(labels.includes('产品'));
  assert.ok(!labels.includes('已取消'));
  choose(f, '旅行');
  assert.deepEqual(
    f.rows().map((row) => row.dataset.libraryId),
    [sample().items[0].id],
  );
  f.button('达人 2').click();
  assert.deepEqual(
    f.rows().map((row) => row.dataset.libraryId),
    ['alpha'],
  );
  choose(f, '产品');
  assert.deepEqual(
    f.rows().map((row) => row.dataset.libraryId),
    ['beta'],
  );
  f.button('作品 2').click();
  assert.equal(f.rows().length, 0);
  assert.match(f.find('.library-empty').textContent, /没有匹配/);
  choose(f, '未分类');
  assert.deepEqual(
    f.rows().map((row) => row.dataset.libraryId),
    [sample().items[1].id],
  );
  choose(f, '所有分类');
  assert.equal(f.rows().length, 2);
});

test('work category editor offers both kinds of suggestions, trims and saves only the category patch', async (t) => {
  const f = fixture();
  t.after(f.close);
  await f.open();
  const id = sample().items[1].id;
  f.button(`分类作品 ${id}`).click();
  const input = f.find('[aria-label="分类名称"]');
  assert.equal(input.getAttribute('maxlength'), '80');
  assert.equal(input.getAttribute('list'), f.find('datalist').id);
  assert.deepEqual(
    new Set(f.all('datalist option').map((option) => option.value)),
    new Set(['旅行', '产品']),
  );
  input.value = '  新灵感  ';
  f.button('保存分类').click();
  await f.flush();
  assert.deepEqual(f.calls.at(-1), {
    type: 'PAGE_LIBRARY_UPDATE',
    kind: 'item',
    id,
    patch: { category: '新灵感' },
  });
  assert.equal(f.state.data.items[1].category, '新灵感');
  assert.equal(f.find('[aria-label="分类名称"]'), null);
  assert.match(f.find('.library-status').textContent, /新灵感/);
  choose(f, '新灵感');
  assert.equal(f.rows().length, 1);
  assert.ok(f.all('datalist option').some((option) => option.value === '新灵感'));
});

test('author category saves by handle and a blank value moves the favorite to uncategorized', async (t) => {
  const f = fixture();
  t.after(f.close);
  await f.open();
  f.button('达人 2').click();
  await saveCategory(f, 'author', 'alpha', '产品');
  assert.deepEqual(f.calls.at(-1), {
    type: 'PAGE_LIBRARY_UPDATE',
    kind: 'author',
    id: 'alpha',
    patch: { category: '产品' },
  });
  choose(f, '产品');
  assert.equal(f.rows().length, 2);
  await saveCategory(f, 'author', 'alpha', '   ');
  assert.equal(f.calls.at(-1).patch.category, '');
  assert.equal(f.rows().length, 1);
  assert.equal(f.rows()[0].dataset.libraryId, 'beta');
  choose(f, '未分类');
  assert.deepEqual(
    f.rows().map((row) => row.dataset.libraryId),
    ['alpha'],
  );
});

test('category length is bounded and cancel never mutates the saved library', async (t) => {
  const f = fixture();
  t.after(f.close);
  await f.open();
  const id = sample().items[1].id;
  f.button(`分类作品 ${id}`).click();
  f.find('[aria-label="分类名称"]').value = 'Discard this';
  f.button('取消').click();
  assert.equal(f.calls.length, 1);
  assert.equal(f.state.data.items[1].category, '');
  assert.equal(f.find('[aria-label="分类名称"]'), null);
  await saveCategory(f, 'item', id, '  ' + '字'.repeat(120) + '  ');
  assert.equal(f.calls.at(-1).patch.category, '字'.repeat(80));
});

test('failed category save preserves the old value, leaves an editable error and never claims success', async (t) => {
  const f = fixture();
  t.after(f.close);
  await f.open();
  f.state.fail = true;
  const id = sample().items[0].id;
  await saveCategory(f, 'item', id, 'Should not save');
  assert.equal(f.state.data.items[0].category, '旅行');
  assert.equal(f.rows()[0].querySelector('.library-category').textContent, '旅行');
  assert.match(f.find('[role="alert"]').textContent, /Synthetic category failure/);
  assert.doesNotMatch(f.find('.library-status').textContent, /已移到/);
  assert.equal(f.find('[aria-label="分类名称"]').value, 'Should not save');
  assert.equal(f.button('保存分类').disabled, false);
  f.state.fail = false;
  f.button('保存分类').click();
  await f.flush();
  assert.equal(f.state.data.items[0].category, 'Should not save');
});

test('offline successful category changes are reported as locally saved rather than synchronized', async (t) => {
  const data = sample();
  data.synced = false;
  const f = fixture({ data });
  t.after(f.close);
  await f.open();
  await saveCategory(f, 'item', data.items[1].id, '离线分类');
  assert.match(f.find('.library-status').textContent, /保存在浏览器/);
  assert.doesNotMatch(f.find('.library-status').textContent, /已与本地素材库同步/);
});

test('author avatars show a circle initial until valid load, then fall back cleanly on error', async (t) => {
  const f = fixture();
  t.after(f.close);
  await f.open();
  f.button('达人 2').click();
  const alpha = f.rows()[0],
    beta = f.rows()[1],
    image = alpha.querySelector('.library-avatar img'),
    fallback = alpha.querySelector('.library-avatar-fallback');
  assert.equal(fallback.textContent, '阿');
  assert.equal(fallback.hidden, false);
  assert.equal(image.style.opacity, '');
  assert.equal(beta.querySelector('.library-avatar img'), null);
  assert.equal(beta.querySelector('.library-avatar-fallback').textContent, 'B');
  Object.defineProperty(image, 'naturalWidth', { value: 100, configurable: true });
  image.dispatchEvent(new f.win.Event('load'));
  assert.equal(image.style.opacity, '1');
  assert.equal(fallback.hidden, true);
  image.dispatchEvent(new f.win.Event('error'));
  assert.equal(alpha.querySelector('.library-avatar img'), null);
  assert.equal(fallback.hidden, false);
  choose(f, '所有分类');
  assert.equal(f.rows()[0].querySelector('.library-avatar img'), null);
  assert.match(
    f.panel().shadow.querySelector('style').textContent,
    /var\(--canzhao-surface|var\(--canzhao-raised/,
  );
});

test('unsafe avatar URLs and missing nicknames use the handle initial without a broken image', async (t) => {
  const data = sample();
  data.authors[0] = { ...data.authors[0], nickname: '', avatar: 'javascript:alert(1)' };
  const f = fixture({ data });
  t.after(f.close);
  await f.open();
  f.button('达人 2').click();
  const tile = f.rows()[0];
  assert.equal(tile.querySelector('.library-avatar img'), null);
  assert.equal(tile.querySelector('.library-avatar-fallback').textContent, 'a');
  assert.match(tile.querySelector('.library-author-name').textContent, /@alpha/);
});

test('a dismissed drawer is not overwritten when an in-flight category save returns', async (t) => {
  const f = fixture();
  t.after(f.close);
  await f.open();
  let release;
  f.state.wait = new Promise((resolve) => {
    release = resolve;
  });
  f.button(`分类作品 ${sample().items[0].id}`).click();
  f.find('[aria-label="分类名称"]').value = 'Late change';
  f.button('保存分类').click();
  assert.equal(f.button('保存分类').disabled, true);
  assert.equal(f.button('达人 2').disabled, true);
  f.dismiss();
  release();
  await f.flush();
  assert.equal(f.doc.querySelectorAll('.library-ui').length, 0);
  assert.equal(f.panel(), null);
});

test('library thumbnails skip expired signed covers and fall back to a fresh page cover, a local image, or a placeholder', async (t) => {
  const past = Math.floor(Date.now() / 1000) - 3600,
    future = Math.floor(Date.now() / 1000) + 3600,
    data = sample();
  data.items = [
    {
      ...data.items[0],
      id: '7410624923157916981',
      cover: `https://p16.tiktokcdn.com/old.jpg?x-expires=${past}&x-signature=a`,
      firstFrame: '',
    },
    {
      ...data.items[0],
      id: '7410624923157916982',
      cover: `https://p16.tiktokcdn.com/old2.jpg?x-expires=${past}`,
      firstFrame: '',
      localFiles: ['media/x/video.mp4', 'media/x/image-001.jpg'],
    },
    {
      ...data.items[0],
      id: '7410624923157916983',
      cover: `https://p16.tiktokcdn.com/old3.jpg?x-expires=${past}`,
      firstFrame: '',
      localFiles: ['media/y/video.mp4'],
    },
    {
      ...data.items[0],
      id: '7410624923157916984',
      cover: `https://p16.tiktokcdn.com/valid.jpg?x-expires=${future}`,
      firstFrame: '',
    },
  ];
  const f = fixture({ data });
  t.after(f.close);
  const assetReads = [];
  f.ctx.freshCover = (id) =>
    id === '7410624923157916981' ? `https://p16.tiktokcdn.com/fresh.jpg?x-expires=${future}` : '';
  f.ctx.assetImage = async (file) => {
    assetReads.push(file);
    return 'data:image/jpeg;base64,AAAA';
  };
  await f.open();
  await f.flush();
  const thumb = (id) =>
    f
      .rows()
      .find((row) => row.dataset.libraryId === id)
      .querySelector('.library-thumb');
  assert.match(thumb('7410624923157916981').querySelector('img').src, /fresh\.jpg/);
  assert.equal(
    thumb('7410624923157916982').querySelector('img').src,
    'data:image/jpeg;base64,AAAA',
  );
  assert.deepEqual(
    assetReads,
    ['media/x/image-001.jpg'],
    'only image files are read, never videos',
  );
  assert.equal(thumb('7410624923157916983').querySelector('img'), null);
  assert.equal(thumb('7410624923157916983').textContent, '无封面');
  assert.match(thumb('7410624923157916984').querySelector('img').src, /valid\.jpg/);
  // A cover that still fails to load moves on to the next source.
  const img = thumb('7410624923157916984').querySelector('img');
  img.dispatchEvent(new f.win.Event('error'));
  await f.flush();
  assert.equal(thumb('7410624923157916984').querySelector('img'), null);
  assert.equal(thumb('7410624923157916984').textContent, '无封面');
});
