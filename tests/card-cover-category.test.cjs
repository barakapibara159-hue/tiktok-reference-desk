'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, item, IDS, HANDLE } = require('./helpers/content-harness.cjs');

function card(h, id) {
  return h.document.querySelector(`[data-fixture-id="${id}"]`);
}
function rowShadow(h, id) {
  const host = h.document.querySelector(`[data-canzhao-controls="${id}"]`);
  return h.shadows.find((root) => root.host === host);
}
function coverHost(h, id) {
  return h.document.querySelector(`[data-canzhao-multiple="${id}"]`);
}
function coverLabel(h, id) {
  return h.shadows.find((root) => root.host === coverHost(h, id)).querySelector('.m');
}
function menuHost(h) {
  return h.document.getElementById('canzhao-category-menu');
}
function menu(h) {
  return h.shadows.find((root) => root.host === menuHost(h) && root.host.isConnected);
}
function pick(h, id) {
  return rowShadow(h, id).querySelector('.pick');
}
function save(h, id) {
  return rowShadow(h, id).querySelector('.save');
}
function tag(h, id) {
  return rowShadow(h, id).querySelector('.cat').textContent;
}
function actions(h) {
  return h.messages.filter((message) => message.type === 'PAGE_ACTION');
}
function entry(h, label) {
  const found = [...menu(h).querySelectorAll('button')].find(
    (node) => node.getAttribute('aria-label') === label || node.textContent.trim() === label,
  );
  assert.ok(found, `menu entry ${label}`);
  return found;
}
async function openMenu(h, id) {
  pick(h, id).click();
  await h.flush();
  assert.ok(menu(h), 'category menu opens');
}

// Ten works with median 1000 views: 20× hot, 3× up, 1× plain.
function outliers() {
  const views = [1000, 1000, 1000, 1000, 1000, 1000, 1000, 3000, 1000, 20000];
  return views.map((v, i) => {
    const id = String(7410624923157918000n + BigInt(i));
    return item(i % 3, {
      id,
      url: `https://www.tiktok.com/@${HANDLE}/video/${id}`,
      stats: { views: v, likes: v / 10, comments: 1, shares: 1, saves: 1 },
    });
  });
}

test('cover badge: mounts on the native card at the top-left, outside the anchor, and ignores the pointer', async (t) => {
  const records = outliers(),
    h = harness({ items: records });
  t.after(h.close);
  await h.capture(records);
  for (const [index, text, level] of [
    [9, '20×', 'hot'],
    [7, '3.0×', 'up'],
    [0, '1.0×', ''],
  ]) {
    const id = records[index].id,
      host = coverHost(h, id),
      label = coverLabel(h, id);
    assert.equal(host.parentElement, card(h, id));
    assert.equal(host.closest('a'), null);
    assert.equal(host.style.position, 'absolute');
    assert.equal(host.style.top, '6px');
    assert.equal(host.style.left, '6px');
    assert.equal(host.style.pointerEvents, 'none');
    assert.equal(host.style.display, 'block');
    assert.equal(label.textContent, text);
    assert.deepEqual(
      [...label.classList].filter((name) => name !== 'm'),
      level ? [level] : [],
    );
    // Positioned relative to the card, so a static card becomes relative.
    assert.equal(card(h, id).style.position, 'relative');
  }
  const css = h.shadows
    .find((root) => root.host === coverHost(h, records[9].id))
    .querySelector('style').textContent;
  assert.match(css, /\.m\.hot\{color:#fff;background:#fe2c55\}/);
  assert.match(css, /\.m\.up\{color:#ff6b81;background:rgba\(0,0,0,\.67\)\}/);
  assert.match(css, /\.m\{[^}]*color:rgba\(255,255,255,\.8\);background:rgba\(0,0,0,\.53\)\}/);
  assert.match(css, /font:600 11px/);
  assert.match(css, /tabular-nums/);
  assert.match(css, /border-radius:4px/);
});

test('cover badge: its explanation moves to the like-rate text and the footer keeps check | rate | ☆▾ ↓', async (t) => {
  const records = outliers(),
    h = harness({ items: records });
  t.after(h.close);
  await h.capture(records);
  const shadow = rowShadow(h, records[9].id),
    perf = shadow.querySelector('.perf');
  assert.equal(perf.textContent, '赞 10%');
  assert.match(
    perf.title,
    /^封面角标 20×：播放是已读取 10 条作品中位数 .+ 的 20 倍；点赞率 = 点赞 ÷ 播放$/,
  );
  const row = shadow.querySelector('.row');
  assert.deepEqual(
    [...row.querySelectorAll('button,.perf')].map((node) =>
      node.classList.contains('perf') ? 'rate' : node.textContent,
    ),
    ['□', 'rate', '☆', '▾', '↓'],
  );
  assert.equal(shadow.querySelector('.x'), null);
});

test('cover badge: removing cards restores the exact original inline position, height and overflow', async (t) => {
  const records = outliers(),
    h = harness({ items: records });
  t.after(h.close);
  card(h, records[1].id).style.position = 'sticky';
  await h.capture(records);
  assert.equal(card(h, records[1].id).style.position, 'sticky');
  assert.equal(card(h, records[0].id).style.position, 'relative');
  const cards = records.map((record) => card(h, record.id));
  await h.navigate('other.creator');
  assert.equal(h.document.querySelectorAll('[data-canzhao-multiple]').length, 0);
  assert.equal(cards[1].style.position, 'sticky');
  for (const element of cards.filter((_, index) => index !== 1))
    assert.equal(element.style.position, '');
  for (const element of cards) {
    assert.equal(element.style.height, '320px');
    assert.equal(element.style.overflow, 'hidden');
  }
});

test('category menu: lists saved manual categories and saving into one sends SAVE_ITEMS then UPDATE_ITEM', async (t) => {
  const h = harness();
  t.after(h.close);
  h.stored.items = [
    item(2, { favorite: true, category: '剧情参考' }),
    { ...item(1), id: '7410624923157916999', favorite: false, category: '已取消的分类' },
  ];
  h.stored.authors = [{ ...item(0).author, favorite: true, category: '达人类' }];
  await h.capture();
  const navigations = [];
  h.document.addEventListener('click', (event) => navigations.push(event));
  await openMenu(h, IDS[0]);
  assert.equal(pick(h, IDS[0]).getAttribute('aria-expanded'), 'true');
  assert.equal(menuHost(h).parentElement, h.document.body);
  assert.equal(menuHost(h).closest('a'), null);
  assert.equal(menuHost(h).style.position, 'fixed');
  const labels = [...menu(h).querySelectorAll('[role=menuitem]')].map(
    (node) => node.getAttribute('aria-label') || node.textContent.trim(),
  );
  assert.deepEqual(
    labels,
    ['收藏到分类 达人类', '收藏到分类 剧情参考', '新建分类…'],
    'pinyin order, canceled categories excluded',
  );
  assert.equal(actions(h).length, 0, 'opening the menu never saves');
  entry(h, '收藏到分类 剧情参考').click();
  await h.flush();
  assert.deepEqual(
    actions(h).map((a) => [a.action, a.ids, a.patch]),
    [
      ['SAVE_ITEMS', [IDS[0]], undefined],
      ['UPDATE_ITEM', [IDS[0]], { category: '剧情参考' }],
    ],
  );
  assert.equal(menuHost(h), null);
  assert.equal(pick(h, IDS[0]).getAttribute('aria-expanded'), 'false');
  assert.equal(save(h, IDS[0]).textContent, '★');
  assert.equal(tag(h, IDS[0]), '# 剧情参考');
  assert.equal(h.stored.items.find((x) => x.id === IDS[0]).category, '剧情参考');
  assert.equal(h.stored.items.find((x) => x.id === IDS[0]).aiCategory, undefined);
  assert.equal(navigations.length, 0, 'menu clicks do not reach the page');
  assert.equal(h.window.location.pathname, `/@${HANDLE}`);
});

test('category menu: a new category is trimmed, limited to 80 characters and empty input is rejected', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  await openMenu(h, IDS[1]);
  entry(h, '新建分类…').click();
  await h.flush();
  const input = menu(h).querySelector('input');
  assert.equal(input.getAttribute('maxlength'), '80');
  input.value = '   ';
  entry(h, '收藏').click();
  await h.flush();
  assert.equal(menu(h).querySelector('.error').textContent, '请输入分类名称');
  assert.equal(actions(h).length, 0);
  input.value = '  开箱测评  ';
  input.form.dispatchEvent(new h.window.Event('submit', { bubbles: true, cancelable: true }));
  await h.flush();
  assert.deepEqual(
    actions(h).map((a) => [a.action, a.patch]),
    [
      ['SAVE_ITEMS', undefined],
      ['UPDATE_ITEM', { category: '开箱测评' }],
    ],
  );
  assert.equal(tag(h, IDS[1]), '# 开箱测评');
});

test('category menu: Escape, an outside press, the ▾ toggle and route changes close it without actions', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  await openMenu(h, IDS[0]);
  h.document.dispatchEvent(
    new h.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
  );
  assert.equal(menuHost(h), null);
  assert.equal(pick(h, IDS[0]).getAttribute('aria-expanded'), 'false');
  await openMenu(h, IDS[0]);
  card(h, IDS[2])
    .querySelector('a')
    .dispatchEvent(new h.window.Event('pointerdown', { bubbles: true, composed: true }));
  assert.equal(menuHost(h), null);
  await openMenu(h, IDS[0]);
  pick(h, IDS[0]).click();
  await h.flush();
  assert.equal(menuHost(h), null, 'second ▾ press closes');
  await openMenu(h, IDS[0]);
  h.window.dispatchEvent(new h.window.Event('scroll'));
  assert.equal(menuHost(h), null, 'page scroll closes the fixed menu');
  await openMenu(h, IDS[0]);
  await h.navigate('other.creator');
  assert.equal(menuHost(h), null);
  assert.equal(actions(h).length, 0);
});

test('category menu: cancel keeps the category hidden, re-favorite restores it, and it can move back to uncategorized', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  await openMenu(h, IDS[0]);
  entry(h, '新建分类…').click();
  await h.flush();
  menu(h).querySelector('input').value = '情绪短片';
  entry(h, '收藏').click();
  await h.flush();
  assert.equal(tag(h, IDS[0]), '# 情绪短片');
  assert.ok(
    rowShadow(h, IDS[0]).querySelector('.fav').classList.contains('on'),
    'saved capsule turns red',
  );
  assert.match(
    rowShadow(h, IDS[0]).querySelector('style').textContent,
    /\.cat\{margin:4px 0 0;height:15px/,
  );
  save(h, IDS[0]).click();
  await h.flush();
  assert.deepEqual(actions(h).at(-1).patch, { favorite: false });
  assert.equal(save(h, IDS[0]).textContent, '☆');
  assert.equal(tag(h, IDS[0]), '');
  assert.ok(!rowShadow(h, IDS[0]).querySelector('.fav').classList.contains('on'));
  assert.equal(h.stored.items[0].category, '情绪短片');
  save(h, IDS[0]).click();
  await h.flush();
  assert.equal(actions(h).at(-1).action, 'SAVE_ITEMS');
  assert.equal(tag(h, IDS[0]), '# 情绪短片');
  await openMenu(h, IDS[0]);
  assert.equal(entry(h, '收藏到分类 情绪短片').textContent, '✓情绪短片');
  entry(h, '移回未分类').click();
  await h.flush();
  assert.deepEqual(actions(h).at(-1).patch, { category: '' });
  assert.equal(
    actions(h).filter((a) => a.action === 'SAVE_ITEMS').length,
    2,
    'an already saved work is not saved again',
  );
  assert.equal(tag(h, IDS[0]), '');
});

test('category menu: offline saves keep the category and report that it waits for sync', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  h.stored.offline = true;
  await openMenu(h, IDS[2]);
  entry(h, '新建分类…').click();
  await h.flush();
  menu(h).querySelector('input').value = '离线分类';
  entry(h, '收藏').click();
  await h.flush();
  assert.equal(tag(h, IDS[2]), '# 离线分类');
  const status = h.shadows
    .find((root) => root.host.id === 'canzhao-desk-helper' && root.host.isConnected)
    .querySelector('.message');
  assert.match(status.textContent, /等待本地连接同步/);
});

test('category menu: a rejected save does not write the category', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  h.stored.failAction = 'SAVE_ITEMS';
  await openMenu(h, IDS[0]);
  entry(h, '新建分类…').click();
  await h.flush();
  menu(h).querySelector('input').value = '不会写入';
  entry(h, '收藏').click();
  await h.flush();
  assert.deepEqual(
    actions(h).map((a) => a.action),
    ['SAVE_ITEMS'],
  );
  assert.equal(save(h, IDS[0]).textContent, '☆');
  assert.equal(tag(h, IDS[0]), '');
});

function toolbarShadow(h) {
  return h.shadows.find((root) => root.host.id === 'canzhao-desk-helper' && root.host.isConnected);
}
function profileShadow(h) {
  return h.shadows.find((root) => root.host.id === 'canzhao-profile-meta' && root.host.isConnected);
}
function visible(h) {
  return [...h.document.querySelectorAll('[data-fixture-id]')]
    .filter((x) => x.style.display !== 'none')
    .map((x) => x.dataset.fixtureId);
}

test('batch ▾: selected works are saved into one category with a single SAVE_ITEMS', async (t) => {
  const h = harness();
  t.after(h.close);
  h.stored.items = [item(2, { favorite: true, category: '剧情参考' })];
  await h.capture();
  for (const id of [IDS[0], IDS[1]]) h.control(`勾选作品 ${id}`).click();
  await h.flush();
  const batchPick = toolbarShadow(h).querySelector('.batch-pick');
  assert.equal(batchPick.disabled, false);
  batchPick.click();
  await h.flush();
  assert.ok(menu(h));
  assert.equal(
    [...menu(h).querySelectorAll('[role=menuitem]')].some(
      (node) => node.textContent === '移回未分类',
    ),
    false,
    'batch has no current category',
  );
  entry(h, '收藏到分类 剧情参考').click();
  await h.flush();
  assert.deepEqual(
    actions(h).map((a) => [a.action, a.ids, a.category]),
    [['SAVE_ITEMS', [IDS[0], IDS[1]], '剧情参考']],
  );
  assert.equal(tag(h, IDS[0]), '# 剧情参考');
  assert.equal(tag(h, IDS[1]), '# 剧情参考');
  assert.equal(menuHost(h), null);
  assert.match(toolbarShadow(h).querySelector('.message').textContent, /已收藏 2 条到「剧情参考」/);
});

test('batch ▾: a new category name goes through the same 80-character input', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  h.control(`勾选作品 ${IDS[2]}`).click();
  await h.flush();
  toolbarShadow(h).querySelector('.batch-pick').click();
  await h.flush();
  entry(h, '新建分类…').click();
  await h.flush();
  menu(h).querySelector('input').value = '  批量新分类 ';
  entry(h, '收藏').click();
  await h.flush();
  assert.deepEqual(
    actions(h).map((a) => [a.action, a.ids, a.category]),
    [['SAVE_ITEMS', [IDS[2]], '批量新分类']],
  );
  assert.equal(tag(h, IDS[2]), '# 批量新分类');
});

test('author ▾: saving the account into a category uses SAVE_AUTHOR then the library category update', async (t) => {
  const h = harness();
  t.after(h.close);
  h.stored.items = [item(2, { favorite: true, category: '剧情参考' })];
  await h.capture();
  const profile = profileShadow(h);
  assert.equal(profile.querySelector('.author-cat').textContent, '');
  profile.querySelector('.author-pick').click();
  await h.flush();
  assert.equal(menuHost(h).parentElement, h.document.body);
  entry(h, '收藏到分类 剧情参考').click();
  await h.flush();
  assert.equal(actions(h).at(-1).action, 'SAVE_AUTHOR');
  const update = h.messages.filter((m) => m.type === 'PAGE_LIBRARY_UPDATE').at(-1);
  assert.deepEqual(
    [update.kind, update.id, update.patch],
    ['author', HANDLE, { category: '剧情参考' }],
  );
  assert.equal(h.stored.authors[0].category, '剧情参考');
  assert.equal(profile.querySelector('.save-author').textContent, '★ 已收藏');
  assert.ok(profile.querySelector('.author-fav').classList.contains('on'));
  assert.equal(profile.querySelector('.author-cat').textContent, '# 剧情参考');
  profile.querySelector('.author-pick').click();
  await h.flush();
  assert.equal(entry(h, '收藏到分类 剧情参考').textContent, '✓剧情参考');
  entry(h, '移回未分类').click();
  await h.flush();
  assert.equal(
    actions(h).filter((a) => a.action === 'SAVE_AUTHOR').length,
    1,
    'a saved account is not saved again',
  );
  assert.deepEqual(h.messages.filter((m) => m.type === 'PAGE_LIBRARY_UPDATE').at(-1).patch, {
    category: '',
  });
  assert.equal(profile.querySelector('.author-cat').textContent, '');
});

test('author ▾: a rejected category update is shown as an error and keeps the account saved', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  h.stored.failCategory = true;
  profileShadow(h).querySelector('.author-pick').click();
  await h.flush();
  entry(h, '新建分类…').click();
  await h.flush();
  menu(h).querySelector('input').value = '失败分类';
  entry(h, '收藏').click();
  await h.flush();
  assert.match(toolbarShadow(h).querySelector('.message').textContent, /分类保存失败/);
  assert.equal(profileShadow(h).querySelector('.save-author').textContent, '★ 已收藏');
  assert.equal(profileShadow(h).querySelector('.author-cat').textContent, '');
});

test('只看 ≥2×: shows only works at least twice the loaded median and resets cleanly', async (t) => {
  const records = outliers(),
    h = harness({ items: records });
  t.after(h.close);
  await h.capture(records);
  const control = toolbarShadow(h).querySelector('.outlier');
  assert.equal(control.disabled, false);
  assert.match(control.title, /中位数 1,000 的 2 倍/);
  control.click();
  await h.flush();
  assert.equal(control.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(visible(h).sort(), [records[7].id, records[9].id].sort());
  control.click();
  await h.flush();
  assert.equal(visible(h).length, records.length);
  control.click();
  await h.flush();
  toolbarShadow(h).querySelector('.reset').click();
  await h.flush();
  assert.equal(control.getAttribute('aria-pressed'), 'false');
  assert.equal(visible(h).length, records.length);
});

test('只看 ≥2×: disabled while fewer than eight works are loaded', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  const control = toolbarShadow(h).querySelector('.outlier');
  assert.equal(control.disabled, true);
  assert.match(control.title, /少于 8 条/);
  assert.equal(visible(h).length, 3);
});

test('filters: hidden cards stay hidden when TikTok unmounts their links, and return when the filter is cleared', async (t) => {
  const records = outliers(),
    h = harness({ items: records });
  t.after(h.close);
  // Real profile grids wrap each item; the wrapper is the grid child we hide.
  for (const el of [...h.document.querySelectorAll('[data-e2e="user-post-item"]')]) {
    const w = h.document.createElement('div');
    w.className = 'wrap';
    el.replaceWith(w);
    w.append(el);
  }
  await h.capture(records);
  const wraps = () => [...h.document.querySelectorAll('.wrap')];
  const shown = () => wraps().filter((w) => w.style.display !== 'none').length;
  toolbarShadow(h).querySelector('.outlier').click();
  await h.flush();
  assert.equal(shown(), 2);
  // A virtualized grid drops the native content of zero-size (hidden) items.
  const removed = new Map();
  for (const w of wraps().filter((w) => w.hasAttribute('data-canzhao-filtered'))) {
    const native = w.querySelector('[data-e2e="user-post-item"]');
    removed.set(w, native);
    native.remove();
  }
  for (let i = 0; i < 3; i++) {
    h.rescan();
    await h.flush();
    assert.equal(shown(), 2, `scan ${i + 1} keeps hidden cards hidden`);
  }
  assert.equal(toolbarShadow(h).querySelector('.count').textContent, '2/10 条');
  h.control(`勾选作品 ${records[9].id}`).click();
  await h.flush();
  h.rescan();
  await h.flush();
  assert.equal(
    toolbarShadow(h).querySelector('.selected').textContent,
    '已选 1 条',
    'selection survives rescans',
  );
  for (const [w, native] of removed) w.prepend(native);
  h.rescan();
  await h.flush();
  assert.equal(shown(), 2);
  toolbarShadow(h).querySelector('.outlier').click();
  await h.flush();
  assert.equal(shown(), 10);
  assert.equal(h.document.querySelectorAll('[data-canzhao-filtered]').length, 0);
  assert.equal(h.document.querySelectorAll('[data-canzhao-controls]').length, 10);
});

test('filters: an unmounted hidden card is restored when the filter is cleared even before TikTok remounts it', async (t) => {
  const records = outliers(),
    h = harness({ items: records });
  t.after(h.close);
  for (const el of [...h.document.querySelectorAll('[data-e2e="user-post-item"]')]) {
    const w = h.document.createElement('div');
    w.className = 'wrap';
    el.replaceWith(w);
    w.append(el);
  }
  await h.capture(records);
  toolbarShadow(h).querySelector('.outlier').click();
  await h.flush();
  const hidden = [...h.document.querySelectorAll('.wrap[data-canzhao-filtered]')];
  for (const w of hidden) w.querySelector('[data-e2e="user-post-item"]').remove();
  h.rescan();
  await h.flush();
  toolbarShadow(h).querySelector('.reset').click();
  await h.flush();
  assert.ok(
    hidden.every((w) => w.style.display === '' && !w.hasAttribute('data-canzhao-filtered')),
  );
});
