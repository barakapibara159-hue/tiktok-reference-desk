'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, item, IDS, HANDLE, ORIGIN } = require('./helpers/content-harness.cjs');

function toolbar(h) {
  return h.shadows.find(
    (shadow) => shadow.host.id === 'canzhao-desk-helper' && shadow.host.isConnected,
  );
}
function card(h, id) {
  return h.document.querySelector(`[data-fixture-id="${id}"]`);
}
function change(h, selector, value) {
  const field = toolbar(h).querySelector(selector);
  assert.ok(field, `Expected inline control ${selector}`);
  if (field.tagName === 'BUTTON' && selector === '.direction') {
    const direction = field.textContent === '↓' ? 'desc' : 'asc';
    if (direction !== value) field.click();
    return;
  }
  if (field.closest('.filter-panel')?.hidden) button(h, '筛选').click();
  field.value = value;
  field.dispatchEvent(
    new h.window.Event(field.tagName === 'INPUT' ? 'input' : 'change', { bubbles: true }),
  );
}
function button(h, label) {
  const result = h.control(label);
  assert.ok(result, `Expected button ${label}`);
  return result;
}
function visualIds(h) {
  return [...h.document.querySelectorAll('[data-fixture-id]')]
    .filter((x) => x.style.display !== 'none')
    .sort((a, b) => Number(a.style.order || 0) - Number(b.style.order || 0))
    .map((x) => x.dataset.fixtureId);
}
function actions(h) {
  return h.messages.filter((message) => message.type === 'PAGE_ACTION');
}
function profileMeta(h) {
  return h.shadows.find(
    (shadow) => shadow.host.id === 'canzhao-profile-meta' && shadow.host.isConnected,
  );
}
function research(h) {
  return h.messages.filter((message) => message.type.startsWith('PAGE_RESEARCH_'));
}
function researchPanel(h) {
  return h.shadows.find(
    (root) => root.host.id === 'canzhao-inline-drawer' && root.host.isConnected,
  );
}

test('inline: inserts controls before the native grid and library opens inside the same document', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  const grid = h.document.querySelector('[data-e2e="user-post-item-list"]');
  assert.equal(grid.previousElementSibling.id, 'canzhao-desk-helper');
  assert.equal(h.document.querySelectorAll('[data-canzhao-controls]').length, 3);
  assert.equal(h.all('[role="checkbox"]').length, 3);
  const region = button(h, '查看账号地区来源');
  assert.match(region.textContent, /(日本|JP) · 账号$/);
  assert.equal(toolbar(h).querySelector('.region'), null);
  assert.equal(
    h.document.querySelector('[data-e2e="user-title"]').nextElementSibling.id,
    'canzhao-profile-meta',
  );
  const before = h.window.location.href;
  button(h, '灵感库').click();
  await h.flush();
  assert.ok(h.document.querySelector('#canzhao-inline-drawer'));
  assert.ok(h.all('[role="dialog"]').some((x) => x.getAttribute('aria-label') === '我的灵感库'));
  assert.equal(h.window.location.href, before);
  assert.ok(!h.messages.some((x) => ['OPEN_DESK', 'OPEN_SOURCE'].includes(x.type)));
  button(h, '关闭参照面板').click();
  await h.flush();
  assert.equal(h.document.querySelector('#canzhao-inline-drawer'), null);
  assert.equal(grid.previousElementSibling.id, 'canzhao-desk-helper');
});

test('inline: compact profile tools preserve native covers and titles and put only five metrics below them', async (t) => {
  const h = harness();
  t.after(h.close);
  const originals = IDS.map((id) => ({
    element: card(h, id),
    anchor: card(h, id).querySelector('a'),
    image: card(h, id).querySelector('img'),
    title: card(h, id).querySelector('[data-fixture-title]'),
  }));
  await h.capture();
  assert.equal(toolbar(h).querySelector('.filter-panel').hidden, true);
  assert.equal(toolbar(h).querySelector('.selection').hidden, true);
  assert.equal(toolbar(h).querySelector('.kind'), null);
  assert.equal(h.all('[aria-label^="提取首帧 "]').length, 0);
  assert.equal(h.all('[aria-label^="分析作品 "]').length, 0);
  assert.equal(toolbar(h).querySelector('.detail').textContent, '');
  for (const original of originals) {
    const { element, anchor, image, title } = original;
    assert.equal(element.querySelector('a'), anchor);
    assert.equal(anchor.querySelector('img'), image);
    assert.equal(element.querySelector('[data-fixture-title]'), title);
    assert.ok(title.textContent.endsWith('reference'));
    assert.equal(anchor.style.height, '270px');
    assert.equal(anchor.style.overflow, 'hidden');
    for (const host of element.querySelectorAll('[data-canzhao-controls],[data-canzhao-badge]')) {
      assert.equal(host.closest('a'), null);
      assert.equal(host.parentElement, element);
      assert.ok(title.compareDocumentPosition(host) & h.window.Node.DOCUMENT_POSITION_FOLLOWING);
      assert.notEqual(host.style.position, 'absolute');
      assert.notEqual(host.style.position, 'fixed');
    }
    const badge = element.querySelector('[data-canzhao-badge]');
    const shadow = h.shadows.find((root) => root.host === badge);
    assert.deepEqual(
      [...shadow.querySelectorAll('.metric small')].map((x) => x.textContent),
      ['播放', '点赞', '评论', '转发', '收藏'],
    );
    assert.doesNotMatch(
      shadow.querySelector('.stats').textContent,
      /图集|时长|发布|首帧|分析|2024/,
    );
    assert.ok(button(h, `勾选作品 ${element.dataset.fixtureId}`));
    assert.ok(button(h, `收藏作品 ${element.dataset.fixtureId}`));
    assert.ok(button(h, `下载作品 ${element.dataset.fixtureId}`));
  }
  button(h, '筛选').click();
  assert.equal(toolbar(h).querySelector('.filter-panel').hidden, false);
  button(h, '筛选').click();
  assert.equal(toolbar(h).querySelector('.filter-panel').hidden, true);
});

test('inline: card metrics from 100万 up drop the decimal so they fit a narrow card', async (t) => {
  const h = harness({
    items: [
      item(0, {
        stats: { views: 2412000, likes: 310400, comments: 4120, shares: 9999, saves: 10000 },
      }),
      item(1),
    ],
  });
  t.after(h.close);
  await h.capture();
  const badge = card(h, IDS[0]).querySelector('[data-canzhao-badge]');
  const shadow = h.shadows.find((root) => root.host === badge);
  assert.deepEqual(
    [...shadow.querySelectorAll('.metric strong')].map((x) => x.textContent),
    ['241万', '31万', '4,120', '9,999', '1万'],
  );
});
test('inline: two selected cards reveal batch actions and batch favorite sends exactly those two IDs', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  assert.equal(toolbar(h).querySelector('.selection').hidden, true);
  button(h, `勾选作品 ${IDS[0]}`).click();
  button(h, `勾选作品 ${IDS[2]}`).click();
  assert.equal(toolbar(h).querySelector('.selection').hidden, false);
  assert.equal(toolbar(h).querySelector('.batch-actions').hidden, false);
  assert.match(toolbar(h).querySelector('.selected').textContent, /已选 2 条/);
  button(h, '收藏所选').click();
  await h.flush();
  const request = actions(h).at(-1);
  assert.equal(request.action, 'SAVE_ITEMS');
  assert.deepEqual(request.ids, [IDS[0], IDS[2]]);
  assert.deepEqual(
    h.stored.items.map((x) => x.id),
    [IDS[0], IDS[2]],
  );
  assert.equal(button(h, `收藏作品 ${IDS[0]}`).textContent, '★');
  assert.equal(button(h, `收藏作品 ${IDS[1]}`).textContent, '☆');
  button(h, `勾选作品 ${IDS[0]}`).click();
  button(h, `勾选作品 ${IDS[2]}`).click();
  assert.equal(toolbar(h).querySelector('.selection').hidden, true);
});

test('inline: long original titles keep the full original text, clamp to three lines and expand on demand', async (t) => {
  const fullTitle =
    '¿Qué significa este meme? '.repeat(35) + '\n第二行：<strong>只是原文</strong> #historia #poly';
  const records = [item(0, { description: fullTitle }), item(1), item(2)];
  const h = harness({ items: records });
  t.after(h.close);
  const nativeCard = card(h, IDS[0]),
    anchor = nativeCard.querySelector('a'),
    nativeTitle = nativeCard.querySelector('[data-fixture-title]');
  await h.capture();
  const host = nativeCard.querySelector('[data-canzhao-badge]'),
    shadow = h.shadows.find((root) => root.host === host);
  const caption = shadow.querySelector('.caption');
  assert.equal(caption.textContent, fullTitle);
  assert.equal(caption.querySelector('strong'), null);
  assert.deepEqual(
    [...caption.querySelectorAll('.tag')].map((x) => x.textContent),
    ['#historia', '#poly'],
  );
  assert.equal(host.parentElement, nativeCard);
  assert.equal(host.closest('a'), null);
  assert.ok(anchor.compareDocumentPosition(host) & h.window.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.equal(nativeCard.querySelector('[data-fixture-title]'), nativeTitle);
  assert.equal(nativeCard.style.height, 'auto');
  assert.equal(nativeCard.style.overflow, 'visible');
  const css = shadow.querySelector('style').textContent;
  assert.match(css.match(/\.caption\s*\{([^}]+)\}/)[1], /-webkit-line-clamp\s*:\s*3/);
  assert.match(css.match(/\.caption\.expanded\s*\{([^}]+)\}/)[1], /overflow\s*:\s*visible/);
  // JSDOM has no layout; simulate an overflowing clamped caption.
  Object.defineProperty(caption, 'scrollHeight', { configurable: true, get: () => 120 });
  Object.defineProperty(caption, 'clientHeight', { configurable: true, get: () => 58 });
  await h.capture([item(0, { description: fullTitle }), item(1), item(2)]);
  const more = shadow.querySelector('.more');
  assert.equal(more.hidden, false);
  assert.equal(more.textContent, '展开');
  const before = h.window.location.href;
  more.click();
  assert.ok(caption.classList.contains('expanded'));
  assert.equal(more.textContent, '收起');
  assert.equal(h.window.location.href, before);
  caption.click();
  assert.ok(!caption.classList.contains('expanded'));
  const update = fullTitle + '\nMore text from refreshed page JSON.';
  await h.capture([item(0, { description: update }), item(1), item(2)]);
  assert.equal(shadow.querySelector('.caption').textContent, update);
});

test('inline: account favorite toggles off and on again while preserving other authors', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  const other = {
    id: '7101234567890123457',
    uniqueId: 'other.creator',
    nickname: 'Other creator',
    favorite: true,
  };
  h.stored.authors = [other];
  const save = () => profileMeta(h).querySelector('.save-author');
  assert.equal(save().getAttribute('aria-pressed'), 'false');
  assert.ok(profileMeta(h).querySelector('[aria-label="分析当前账号"]'));
  save().click();
  await h.flush();
  assert.equal(actions(h).at(-1).action, 'SAVE_AUTHOR');
  assert.equal(save().getAttribute('aria-pressed'), 'true');
  assert.equal(save().textContent, '★ 已收藏');
  assert.equal(save().title, '取消收藏此达人');
  save().click();
  await h.flush();
  assert.equal(actions(h).at(-1).action, 'UPDATE_AUTHOR');
  assert.deepEqual(actions(h).at(-1).patch, { favorite: false });
  assert.deepEqual(actions(h).at(-1).ids, []);
  assert.equal(save().getAttribute('aria-pressed'), 'false');
  assert.match(toolbar(h).querySelector('.message').textContent, /已取消达人收藏/);
  button(h, '刷新').click();
  await h.flush();
  assert.equal(save().getAttribute('aria-pressed'), 'false');
  assert.equal(h.stored.authors.find((a) => a.uniqueId === HANDLE).favorite, false);
  save().click();
  await h.flush();
  assert.equal(actions(h).at(-1).action, 'SAVE_AUTHOR');
  assert.equal(save().getAttribute('aria-pressed'), 'true');
  assert.equal(h.stored.authors.find((a) => a.uniqueId === HANDLE).favorite, true);
  assert.equal(h.stored.authors.find((a) => a.uniqueId === other.uniqueId).favorite, true);
});

test('inline: video favorite can be removed, refreshed, and added again without losing notes', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  const save = () => button(h, `收藏作品 ${IDS[0]}`);
  save().click();
  await h.flush();
  assert.equal(actions(h).at(-1).action, 'SAVE_ITEMS');
  assert.equal(save().textContent, '★');
  h.stored.items.find((x) => x.id === IDS[0]).note = 'Keep this reference note.';
  save().click();
  await h.flush();
  assert.equal(actions(h).at(-1).action, 'UPDATE_ITEM');
  assert.deepEqual(actions(h).at(-1).patch, { favorite: false });
  assert.equal(save().textContent, '☆');
  button(h, '刷新').click();
  await h.flush();
  assert.equal(save().textContent, '☆');
  save().click();
  await h.flush();
  assert.equal(actions(h).at(-1).action, 'SAVE_ITEMS');
  assert.equal(save().textContent, '★');
  assert.equal(h.stored.items.find((x) => x.id === IDS[0]).note, 'Keep this reference note.');
});

test('inline: the saved library excludes author tombstones and job-only video records', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  h.stored.items = [item(0, { favorite: false }), item(1, { favorite: true })];
  h.stored.authors = [
    { ...item(0).author, favorite: false },
    { id: 'other', uniqueId: 'still.saved', nickname: 'Still saved', favorite: true },
  ];
  button(h, '灵感库').click();
  await h.flush();
  const panel = h.shadows.find(
    (root) => root.host.id === 'canzhao-inline-drawer' && root.host.isConnected,
  );
  assert.ok(button(h, '作品 1'));
  assert.equal(panel.querySelectorAll('.tile').length, 1);
  assert.match(panel.querySelector('.tile').textContent, /Beta reference/);
  button(h, '达人 1').click();
  await h.flush();
  assert.equal(panel.querySelectorAll('.tile').length, 1);
  assert.match(panel.querySelector('.tile').textContent, /@still.saved/);
  assert.doesNotMatch(panel.querySelector('.tile').textContent, /synthetic\.creator/);
});

test('inline: rejected account cancellation preserves the saved state and shows the error', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  h.stored.authors = [{ ...item(0).author, favorite: true }];
  button(h, '刷新').click();
  await h.flush();
  h.stored.failAction = 'UPDATE_AUTHOR';
  profileMeta(h).querySelector('.save-author').click();
  await h.flush();
  assert.equal(actions(h).at(-1).action, 'UPDATE_AUTHOR');
  assert.equal(profileMeta(h).querySelector('.save-author').getAttribute('aria-pressed'), 'true');
  assert.match(toolbar(h).querySelector('.message').textContent, /Synthetic backend rejection/);
  assert.doesNotMatch(toolbar(h).querySelector('.message').textContent, /已取消/);
});

test('inline: entering a detail modal carries exact loaded metadata and restores background cards without overlay tools', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  const existing = IDS.map((id) => card(h, id));
  const detail = await h.openDetail(item(1));
  const latest = h.messages.filter((x) => x.type === 'INGEST').at(-1);
  assert.deepEqual(
    latest.items.map((x) => x.id),
    [IDS[1]],
  );
  assert.equal(latest.items[0].duration, 6);
  assert.equal(latest.items[0].stats.likes, 90);
  assert.equal(latest.items[0].createTime, item(1).createTime);
  assert.equal(latest.pageUrl, item(1).url);
  assert.ok(existing.every((x) => x.isConnected));
  assert.ok(existing.every((x) => x.style.height === '320px' && x.style.overflow === 'hidden'));
  assert.equal(
    h.document.querySelectorAll('[data-canzhao-controls],[data-canzhao-badge]').length,
    0,
  );
  assert.equal(h.document.querySelector('#canzhao-profile-meta'), null);
  const description = detail.querySelector('[class*="DivDescriptionContentWrapper"]');
  const caption = detail.querySelector('[data-e2e="browse-video-desc"]');
  assert.equal(toolbar(h).host.parentElement, description.parentElement);
  assert.equal(description.nextElementSibling, toolbar(h).host);
  assert.equal(toolbar(h).host.closest('[data-fixture-caption-clip]'), null);
  assert.equal(caption.textContent, item(1).description);
  assert.equal(description.style.height, '80px');
  assert.equal(caption.parentElement.style.height, '48px');
  assert.notEqual(toolbar(h).host.style.position, 'fixed');
  assert.match(toolbar(h).querySelector('.meta').textContent, /发布于 .*2024.*时长 0:06/);
  assert.equal(toolbar(h).querySelector('.list-only').hidden, true);
  assert.equal(h.all('[aria-label^="提取首帧 "]').length, 1);
  assert.equal(h.all('[aria-label^="分析作品 "]').length, 1);
  button(h, `提取首帧 ${IDS[1]}`).click();
  await h.flush();
  assert.equal(actions(h).at(-1).action, 'EXTRACT_FRAME');
  assert.deepEqual(actions(h).at(-1).ids, [IDS[1]]);
  await h.navigate(HANDLE, h.items);
  assert.equal(h.all('[aria-label^="提取首帧 "]').length, 0);
  assert.equal(h.all('[aria-label^="分析作品 "]').length, 0);
  assert.equal(h.document.querySelectorAll('#canzhao-profile-meta').length, 1);
  assert.equal(h.document.querySelectorAll('[data-canzhao-controls]').length, 3);
  const returned = h.messages.filter((x) => x.type === 'INGEST').at(-1);
  assert.equal(returned.items.find((x) => x.id === IDS[0]).stats.likes, 10);
  await h.openDetail(item(2));
  assert.match(toolbar(h).querySelector('.meta').textContent, /2024.*0:18/);
  assert.equal(h.messages.filter((x) => x.type === 'INGEST').at(-1).items[0].stats.likes, 30);
});

test('inline: photo detail has publication and analysis actions without an irrelevant video-type label or duration', async (t) => {
  const photo = item(0, {
    kind: 'photo',
    url: `${ORIGIN}/@${HANDLE}/photo/${IDS[0]}`,
    duration: null,
  });
  const h = harness({ items: [photo, item(1), item(2)] });
  t.after(h.close);
  await h.capture();
  await h.openDetail(photo);
  assert.match(toolbar(h).querySelector('.meta').textContent, /发布于 .*2024/);
  assert.doesNotMatch(toolbar(h).querySelector('.meta').textContent, /图集|时长|非视频/);
  assert.ok(button(h, `提取首帧 ${IDS[0]}`));
  assert.ok(button(h, `分析作品 ${IDS[0]}`));
});

test('inline: detail tools stay outside clipped native captions and relocate when the description wrapper disappears', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  const detail = await h.openDetail(item(0));
  const main = detail.querySelector('[class*="DivMainContent"]');
  const description = detail.querySelector('[class*="DivDescriptionContentWrapper"]');
  const caption = detail.querySelector('[data-e2e="browse-video-desc"]');
  const clip = caption.parentElement;
  const comments = detail.querySelector('[data-fixture-comments]');
  assert.equal(description.nextElementSibling, toolbar(h).host);
  assert.equal(toolbar(h).host.parentElement, main);
  assert.equal(toolbar(h).host.nextElementSibling, comments);
  assert.equal(caption.parentElement, clip);
  assert.equal(clip.style.overflow, 'hidden');
  assert.equal(description.style.overflow, 'hidden');
  // The site may replace its named wrapper while retaining the caption itself.
  description.className = 'fixture-new-description';
  h.rescan();
  await h.flush();
  assert.equal(toolbar(h).host.parentElement, main);
  assert.equal(main.firstElementChild, toolbar(h).host);
  assert.equal(toolbar(h).host.closest('[data-fixture-caption-clip]'), null);
  assert.equal(detail.querySelector('[data-e2e="browse-video-desc"]'), caption);
  assert.equal(caption.parentElement, clip);
  assert.equal(caption.textContent, item(0).description);
  assert.equal(detail.querySelector('[data-fixture-comments]'), comments);
  assert.equal(h.document.querySelectorAll('#canzhao-desk-helper').length, 1);
});

test('inline: visible detail receives tools when an older clipped description remains hidden in the page', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  const old = h.document.createElement('div');
  old.hidden = true;
  old.innerHTML =
    '<div class="old-DivMainContent"><div class="old-DivDescriptionContentWrapper" style="height:40px;overflow:hidden"><p data-e2e="browse-video-desc">Old caption</p></div></div>';
  h.document.body.prepend(old);
  const detail = await h.openDetail(item(1));
  assert.equal(old.querySelector('#canzhao-desk-helper'), null);
  assert.ok(detail.contains(toolbar(h).host));
  assert.equal(
    detail.querySelector('[class*="DivDescriptionContentWrapper"]').nextElementSibling,
    toolbar(h).host,
  );
});

test('inline: sorting preserves native nodes, supports both directions, and restores original order', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  const original = [...h.document.querySelectorAll('[data-fixture-id]')];
  change(h, '.sort', 'views');
  assert.deepEqual(visualIds(h), [IDS[1], IDS[2], IDS[0]]);
  change(h, '.direction', 'asc');
  assert.deepEqual(visualIds(h), [IDS[0], IDS[2], IDS[1]]);
  assert.deepEqual([...h.document.querySelectorAll('[data-fixture-id]')], original);
  change(h, '.sort', 'original');
  assert.ok(original.every((node) => node.style.order === ''));
  assert.deepEqual(visualIds(h), IDS);
});

test('inline: unknown values stay last for both sort directions', async (t) => {
  const records = [
    item(0, { stats: { views: null, likes: null, comments: null, shares: null, saves: null } }),
    item(1),
    item(2),
  ];
  const h = harness({ items: records });
  t.after(h.close);
  await h.capture();
  change(h, '.sort', 'views');
  assert.deepEqual(visualIds(h), [IDS[1], IDS[2], IDS[0]]);
  change(h, '.direction', 'asc');
  assert.deepEqual(visualIds(h), [IDS[2], IDS[1], IDS[0]]);
});

test('inline: filtering clears hidden selections, rescan keeps known scope, and reset reveals native cards', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  button(h, `勾选作品 ${IDS[0]}`).click();
  assert.equal(button(h, `勾选作品 ${IDS[0]}`).getAttribute('aria-checked'), 'true');
  change(h, '.search', 'Beta');
  assert.deepEqual(visualIds(h), [IDS[1]]);
  assert.equal(button(h, `勾选作品 ${IDS[0]}`).getAttribute('aria-checked'), 'false');
  h.rescan();
  await h.flush();
  const ingest = h.messages.filter((x) => x.type === 'INGEST').at(-1);
  assert.deepEqual(
    ingest.items.map((x) => x.id),
    IDS,
  );
  assert.match(ingest.scopeKey, /::videos$/);
  button(h, '重置筛选').click();
  assert.deepEqual(visualIds(h), IDS);
  assert.ok(IDS.every((id) => !card(h, id).hasAttribute('data-canzhao-filtered')));
  change(h, '.duration', 'short');
  assert.deepEqual(visualIds(h), [IDS[1]]);
});

test('inline: filtering the Liked list preserves its cross-author membership after rescan', async (t) => {
  const records = [
    item(0),
    item(1, {
      author: { id: '7101234567890123457', uniqueId: 'another.creator' },
      url: `${ORIGIN}/@another.creator/video/${IDS[1]}`,
    }),
    item(2),
  ];
  const h = harness({ items: records, tab: 'Liked' });
  t.after(h.close);
  await h.capture();
  change(h, '.search', 'Alpha');
  h.rescan();
  await h.flush();
  const ingest = h.messages.filter((x) => x.type === 'INGEST').at(-1);
  assert.match(ingest.scopeKey, /::liked$/);
  assert.deepEqual(
    ingest.items.map((x) => x.id),
    IDS,
  );
  button(h, '重置筛选').click();
  assert.deepEqual(visualIds(h), IDS);
});

test('inline: native card selection cancels navigation and batch download sends only IDs with current route', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  let reachedAnchor = false;
  card(h, IDS[1])
    .querySelector('a')
    .addEventListener('click', () => {
      reachedAnchor = true;
    });
  const check = button(h, `勾选作品 ${IDS[1]}`);
  const click = new h.window.MouseEvent('click', {
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  assert.equal(check.dispatchEvent(click), false);
  assert.equal(reachedAnchor, false);
  assert.equal(check.getAttribute('aria-checked'), 'true');
  button(h, '下载所选').click();
  await h.flush();
  const request = actions(h).at(-1);
  assert.equal(request.action, 'DOWNLOAD');
  assert.deepEqual(request.ids, [IDS[1]]);
  assert.equal(request.pageUrl, `${ORIGIN}/@${HANDLE}`);
  assert.equal(request.items, undefined);
  assert.equal(request.downloadUrl, undefined);
  assert.equal(request.bridgeToken, undefined);
  assert.equal(h.window.location.href, `${ORIGIN}/@${HANDLE}`);
});

test('inline: untrusted synthetic button clicks cannot issue page actions in unchanged runtime code', async (t) => {
  const h = harness({ trustedClicks: false });
  t.after(h.close);
  await h.capture();
  button(h, `下载作品 ${IDS[0]}`).click();
  button(h, `勾选作品 ${IDS[0]}`).click();
  await h.flush();
  assert.equal(actions(h).length, 0);
  assert.equal(button(h, `勾选作品 ${IDS[0]}`).getAttribute('aria-checked'), 'false');
});

test('inline: creator navigation restores previous styles and clears selection and drawer', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  const previous = [...h.document.querySelectorAll('[data-fixture-id]')];
  change(h, '.sort', 'views');
  change(h, '.search', 'Beta');
  button(h, `勾选作品 ${IDS[1]}`).click();
  button(h, '灵感库').click();
  await h.flush();
  await h.navigate('new.creator');
  assert.ok(previous.every((x) => x.style.order === '' && x.style.display === ''));
  assert.equal(h.document.querySelector('#canzhao-inline-drawer'), null);
  assert.equal(h.document.querySelectorAll('[data-canzhao-controls]').length, 0);
  assert.equal(toolbar(h).querySelector('.search').value, '');
  assert.ok(
    toolbar(h)
      .querySelectorAll('[data-batch]')
      .values()
      .every((x) => x.disabled),
  );
  const ingest = h.messages.filter((x) => x.type === 'INGEST').at(-1);
  assert.deepEqual(ingest.items, []);
  assert.equal(ingest.author.uniqueId, 'new.creator');
  assert.equal(ingest.reset, true);
});

test('inline: item content analysis submits only after Start with the exact current item and extra focus', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  await h.openDetail(item(2));
  button(h, `分析作品 ${IDS[2]}`).click();
  const field = h.all('[aria-label="额外关注点"]')[0];
  assert.ok(field);
  field.value = 'Synthetic request: inspect composition only.';
  assert.ok(h.all('[role="dialog"]').some((x) => x.getAttribute('aria-label') === '作品分析'));
  button(h, '互动分析').click();
  assert.equal(h.all('[aria-label="互动采集数量"]')[0].parentElement.hidden, false);
  button(h, '内容分析').click();
  assert.equal(h.all('[aria-label="互动采集数量"]')[0].parentElement.hidden, true);
  assert.equal(research(h).length, 0);
  assert.equal(h.collections.length, 0);
  button(h, '开始内容分析').click();
  await h.flush();
  assert.deepEqual(
    research(h).map((x) => x.type),
    ['PAGE_RESEARCH_MEDIA', 'PAGE_RESEARCH_START'],
  );
  assert.deepEqual(research(h)[0].ids, [IDS[2]]);
  const request = research(h).at(-1);
  assert.equal(request.scope, 'item');
  assert.equal(request.mode, 'content');
  assert.deepEqual(request.ids, [IDS[2]]);
  assert.equal(request.prompt, field.value);
  assert.equal(request.pageUrl, item(2).url);
  assert.equal(request.coverage.complete, true);
  assert.equal(request.coverage.collected, 1);
  assert.equal(h.collections.length, 0);
  assert.ok(h.all('[role="dialog"]').some((x) => x.getAttribute('aria-label') === '处理任务'));
  assert.equal(h.window.location.href, item(2).url);
});

test('inline: account analysis collects all obtained own posts and prepares them in bounded batches', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  const more = Array.from({ length: 21 }, (_, index) => {
    const id = String(7410624923157920000n + BigInt(index));
    return item(0, {
      id,
      url: `${ORIGIN}/@${HANDLE}/video/${id}`,
      description: 'Additional own post ' + index,
    });
  });
  const wrong = item(0, {
    id: '7410624923157999999',
    url: `${ORIGIN}/@another.creator/video/7410624923157999999`,
    author: { id: 'other', uniqueId: 'another.creator' },
  });
  h.stored.collection.posts = {
    records: [...h.items, ...more, wrong],
    coverage: { complete: false, expected: 50, reason: 'Synthetic bounded account coverage' },
  };
  button(h, '分析当前账号').click();
  assert.ok(h.all('[role="dialog"]').some((x) => x.getAttribute('aria-label') === '账号分析'));
  assert.equal(research(h).length, 0);
  assert.equal(h.collections.length, 0);
  button(h, '开始内容分析').click();
  await h.flush();
  assert.equal(h.collections.length, 1);
  assert.equal(h.collections[0].kind, 'posts');
  assert.equal(h.collections[0].limit, 3000);
  assert.equal(h.collections[0].author.uniqueId, HANDLE);
  const media = research(h).filter((x) => x.type === 'PAGE_RESEARCH_MEDIA');
  assert.deepEqual(
    media.map((x) => x.ids.length),
    [20, 4],
  );
  assert.deepEqual(
    media.flatMap((x) => x.ids),
    [...IDS, ...more.map((x) => x.id)],
  );
  const request = research(h).at(-1);
  assert.equal(request.type, 'PAGE_RESEARCH_START');
  assert.equal(request.scope, 'account');
  assert.equal(request.mode, 'content');
  assert.equal(request.pageUrl, `${ORIGIN}/@${HANDLE}`);
  assert.deepEqual(request.ids, [...IDS, ...more.map((x) => x.id)]);
  assert.equal(request.coverage.collected, 24);
  assert.equal(request.coverage.expected, 50);
  assert.equal(request.coverage.complete, false);
});

test('inline: account interaction uses the chosen follower sample and fills only missing public regions', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  h.stored.collection.followers = {
    users: [
      {
        id: '7301234567890123456',
        handle: 'known.region',
        region: 'JP',
        regionSource: 'public field',
      },
      { id: '7301234567890123457', handle: 'needs.region' },
    ],
    coverage: { complete: false, expected: 9000, reason: 'Synthetic follower sample' },
  };
  h.stored.regionResults['needs.region'] = { region: 'MX', regionSource: 'profile field' };
  button(h, '分析当前账号').click();
  button(h, '互动分析').click();
  h.all('[aria-label="互动采集数量"]')[0].value = '100';
  assert.equal(research(h).length, 0);
  assert.equal(h.collections.length, 0);
  button(h, '开始互动分析').click();
  await h.flush();
  assert.equal(h.collections[0].kind, 'followers');
  assert.equal(h.collections[0].limit, 100);
  assert.deepEqual(
    research(h).map((x) => x.type),
    ['PAGE_RESEARCH_REGIONS', 'PAGE_RESEARCH_START'],
  );
  assert.deepEqual(
    research(h)[0].users.map((x) => x.handle),
    ['needs.region'],
  );
  const request = research(h).at(-1);
  assert.equal(request.scope, 'account');
  assert.equal(request.mode, 'interaction');
  assert.deepEqual(request.ids, IDS);
  assert.equal(request.audience.users.length, 2);
  assert.equal(request.audience.comments.length, 0);
  assert.equal(request.audience.users.find((x) => x.handle === 'known.region').region, 'JP');
  assert.equal(request.audience.users.find((x) => x.handle === 'needs.region').region, 'MX');
  assert.equal(request.coverage.complete, false);
  assert.equal(request.audience.coverage.users.collected, 2);
  assert.equal(request.audience.coverage.users.limit, 100);
  assert.equal(request.audience.coverage.regionProfilesChecked, 1);
});

test('inline: item interaction sends the exact comments and joins user region evidence without downloading posts', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  await h.openDetail(item(1));
  const comment = {
    id: '7410624923157000999',
    itemId: IDS[1],
    text: 'Ese meme significa otra cosa.',
    author: { handle: 'commenter.one' },
    replyCount: 0,
    likes: 4,
  };
  h.stored.collection.comments = {
    users: [{ handle: 'commenter.one' }],
    comments: [comment],
    coverage: { complete: false, reason: 'Only visible comments' },
  };
  h.stored.regionResults['commenter.one'] = { region: 'MX', regionSource: 'profile field' };
  button(h, `分析作品 ${IDS[1]}`).click();
  button(h, '互动分析').click();
  assert.equal(research(h).length, 0);
  button(h, '开始互动分析').click();
  await h.flush();
  assert.equal(h.collections[0].kind, 'comments');
  assert.equal(h.collections[0].itemId, IDS[1]);
  assert.equal(h.collections[0].limit, 1000);
  assert.equal(
    research(h).some((x) => x.type === 'PAGE_RESEARCH_MEDIA'),
    false,
  );
  const request = research(h).at(-1);
  assert.equal(request.type, 'PAGE_RESEARCH_START');
  assert.equal(request.scope, 'item');
  assert.equal(request.mode, 'interaction');
  assert.deepEqual(request.ids, [IDS[1]]);
  assert.equal(request.audience.comments.length, 1);
  assert.equal(request.audience.comments[0].itemId, IDS[1]);
  assert.equal(request.audience.comments[0].text, comment.text);
  assert.equal(request.audience.comments[0].author.region, 'MX');
  assert.equal(request.audience.coverage.comments.collected, 1);
  assert.equal(request.pageUrl, item(1).url);
});

test('inline: unavailable follower or comment samples never create a fake analysis job', async (t) => {
  for (const scope of ['account', 'item']) {
    const h = harness();
    t.after(h.close);
    await h.capture();
    if (scope === 'item') await h.openDetail(item(0));
    const kind = scope === 'account' ? 'followers' : 'comments';
    h.stored.collection[kind] = {
      coverage: {
        status: 'unavailable',
        complete: false,
        reason: 'Synthetic private or unavailable list',
      },
    };
    button(h, scope === 'account' ? '分析当前账号' : `分析作品 ${IDS[0]}`).click();
    button(h, '互动分析').click();
    button(h, '开始互动分析').click();
    await h.flush();
    assert.equal(h.collections.length, 1);
    assert.equal(research(h).length, 0);
    assert.equal(h.stored.jobs.length, 0);
    assert.match(
      researchPanel(h).querySelector('[role="status"]').textContent,
      /Synthetic private or unavailable list/,
    );
    assert.equal(button(h, '开始互动分析').disabled, false);
  }
});

test('inline: failed media preparation does not claim that an analysis job started', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  await h.openDetail(item(0));
  h.stored.failResearch = 'PAGE_RESEARCH_MEDIA';
  button(h, `分析作品 ${IDS[0]}`).click();
  button(h, '开始内容分析').click();
  await h.flush();
  assert.deepEqual(
    research(h).map((x) => x.type),
    ['PAGE_RESEARCH_MEDIA'],
  );
  assert.equal(h.stored.jobs.length, 0);
  assert.match(
    researchPanel(h).querySelector('[role="status"]').textContent,
    /Synthetic research rejection/,
  );
  assert.equal(button(h, '开始内容分析').disabled, false);
});

test('inline: stopping collection prevents subsequent media preparation or job submission', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  let release;
  h.stored.collection.posts = {
    wait: new Promise((resolve) => {
      release = resolve;
    }),
  };
  button(h, '分析当前账号').click();
  button(h, '开始内容分析').click();
  await h.flush();
  assert.equal(h.collections.length, 1);
  assert.equal(button(h, '开始内容分析').disabled, true);
  button(h, '停止').click();
  release();
  await h.flush();
  assert.equal(h.collections[0].signal.aborted, true);
  assert.equal(research(h).length, 0);
  assert.match(researchPanel(h).querySelector('[role="status"]').textContent, /已停止/);
});

test('inline: completed task previews follow the actual bridge result paths', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  h.stored.jobs = [
    {
      id: 'synthetic-complete',
      type: 'analysis',
      itemId: IDS[0],
      status: 'done',
      result: {
        path: 'jobs/synthetic/analysis.md',
        promptPath: 'jobs/synthetic/prompt.md',
        frames: ['media/synthetic/frame-01.jpg'],
      },
    },
  ];
  button(h, '任务').click();
  await h.flush();
  const preview = button(h, '查看报告');
  assert.ok(button(h, '查看图片'));
  preview.click();
  await h.flush();
  const request = h.messages.filter((x) => x.type === 'PAGE_ASSET').at(-1);
  assert.equal(request.path, 'jobs/synthetic/analysis.md');
  assert.equal(request.pageUrl, `${ORIGIN}/@${HANDLE}`);
});

test('inline: downloaded images preview through library cache paths while exported files live in Downloads', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  h.stored.jobs = [
    {
      id: 'synthetic-photo-download',
      type: 'download',
      itemId: IDS[0],
      status: 'done',
      result: {
        path: '/Users/synthetic/Downloads/参照/image-001.jpg',
        files: ['/Users/synthetic/Downloads/参照/image-001.jpg'],
        localFiles: ['media/synthetic/image-001.jpg'],
      },
    },
  ];
  button(h, '任务').click();
  await h.flush();
  const previews = h.all('button').filter((x) => x.textContent === '查看图片');
  assert.equal(previews.length, 1);
  previews[0].click();
  await h.flush();
  assert.equal(
    h.messages.filter((x) => x.type === 'PAGE_ASSET').at(-1).path,
    'media/synthetic/image-001.jpg',
  );
});

test('inline: recycled native anchors update action identity along with their new video', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  const recycledCard = card(h, IDS[0]),
    anchor = recycledCard.querySelector('a');
  anchor.href = item(1).url;
  anchor.querySelector('img').alt = item(1).description;
  h.rescan();
  await h.flush();
  const controls = recycledCard.querySelector('[data-canzhao-controls]');
  assert.equal(controls.dataset.canzhaoControls, IDS[1]);
  const root = h.shadows.find((shadow) => shadow.host === controls);
  root.querySelector(`[aria-label="下载作品 ${IDS[1]}"]`).click();
  await h.flush();
  assert.deepEqual(actions(h).at(-1).ids, [IDS[1]]);
});

test('inline: a rejected unfavorite action remains visibly failed instead of showing success', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  h.stored.items = [{ ...item(0), favorite: true }];
  button(h, '刷新').click();
  await h.flush();
  h.stored.failAction = 'UPDATE_ITEM';
  button(h, `收藏作品 ${IDS[0]}`).click();
  await h.flush();
  assert.equal(actions(h).at(-1).action, 'UPDATE_ITEM');
  assert.match(toolbar(h).querySelector('.message').textContent, /Synthetic backend rejection/);
  assert.doesNotMatch(toolbar(h).querySelector('.message').textContent, /已取消/);
});

test('inline: an invalidated detail has a visible manual reload and cannot keep submitting favorites', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  await h.openDetail(item(0), { hideProfile: true });
  let attempts = 0;
  h.window.chrome.runtime.sendMessage = async () => {
    attempts++;
    throw Error('Extension context invalidated.');
  };
  button(h, `收藏作品 ${IDS[0]}`).click();
  await h.flush();
  const message = toolbar(h).querySelector('.message'),
    reload = toolbar(h).querySelector('.reload-context');
  assert.match(message.textContent, /插件已更新.*刷新页面/);
  assert.equal(reload.hidden, false);
  assert.equal(button(h, `收藏作品 ${IDS[0]}`).disabled, true);
  assert.equal(button(h, `收藏作品 ${IDS[0]}`).getAttribute('aria-pressed'), 'false');
  assert.equal(h.stored.items.length, 0);
  assert.equal(h.reloads.length, 0);
  for (let i = 0; i < 3; i++) button(h, `收藏作品 ${IDS[0]}`).click();
  h.advance(13000);
  await h.tickIntervals();
  h.rescan();
  await h.flush();
  assert.equal(attempts, 1, 'the invalid document must not retry or replay saves');
  assert.match(toolbar(h).querySelector('.message').textContent, /插件已更新/);
  reload.click();
  await h.flush();
  assert.deepEqual(h.reloads, [item(0).url]);
  assert.equal(attempts, 1);
  assert.equal(actions(h).length, 0);
});

test('inline: a no-grid account keeps invalidation and reload beside its name above traffic status', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  h.document.querySelector('[data-e2e="user-post-item-list"]').remove();
  h.setTraffic({ pending: 1, cooldownUntil: h.window.Date.now() + 60000 });
  h.rescan();
  await h.flush();
  assert.equal(toolbar(h), undefined);
  h.window.chrome.runtime.sendMessage = async () => {
    throw Error('Extension context invalidated.');
  };
  profileMeta(h).querySelector('.save-author').click();
  await h.flush();
  const meta = profileMeta(h),
    notice = meta.querySelector('.traffic-status'),
    reload = meta.querySelector('.reload-context');
  assert.equal(notice.hidden, false);
  assert.match(notice.textContent, /插件已更新.*刷新页面/);
  assert.doesNotMatch(notice.textContent, /暂缓|排队/);
  assert.equal(reload.hidden, false);
  assert.equal(meta.querySelector('.save-author').disabled, true);
  assert.equal(h.stored.authors.length, 0);
  assert.equal(h.reloads.length, 0);
  h.setTraffic({ pending: 0 });
  h.rescan();
  await h.flush();
  assert.equal(toolbar(h), undefined);
  assert.match(notice.textContent, /插件已更新/);
  reload.click();
  await h.flush();
  assert.deepEqual(h.reloads, [`${ORIGIN}/@${HANDLE}`]);
});

test('inline: operation errors take priority over traffic and rejected saves remain retryable', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  h.setTraffic({ cooldownUntil: h.window.Date.now() + 60000 });
  h.stored.failAction = 'SAVE_ITEMS';
  button(h, `收藏作品 ${IDS[0]}`).click();
  await h.flush();
  assert.match(toolbar(h).querySelector('.message').textContent, /Synthetic backend rejection/);
  assert.doesNotMatch(toolbar(h).querySelector('.message').textContent, /暂缓/);
  assert.equal(button(h, `收藏作品 ${IDS[0]}`).disabled, false);
  assert.equal(button(h, `收藏作品 ${IDS[0]}`).getAttribute('aria-pressed'), 'false');
  assert.equal(toolbar(h).querySelector('.reload-context').hidden, true);
  h.rescan();
  await h.flush();
  assert.match(toolbar(h).querySelector('.message').textContent, /Synthetic backend rejection/);
});

test('inline: a temporary runtime failure does not mislabel the document as updated or permanently disable saving', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  const original = h.window.chrome.runtime.sendMessage;
  h.window.chrome.runtime.sendMessage = async () => {
    throw Error('Temporary message channel failure');
  };
  button(h, `收藏作品 ${IDS[0]}`).click();
  await h.flush();
  assert.match(toolbar(h).querySelector('.message').textContent, /暂时未响应/);
  assert.doesNotMatch(toolbar(h).querySelector('.message').textContent, /插件已更新/);
  assert.equal(button(h, `收藏作品 ${IDS[0]}`).disabled, false);
  assert.equal(toolbar(h).querySelector('.reload-context').hidden, true);
  h.window.chrome.runtime.sendMessage = original;
  button(h, `收藏作品 ${IDS[0]}`).click();
  await h.flush();
  assert.equal(button(h, `收藏作品 ${IDS[0]}`).getAttribute('aria-pressed'), 'true');
});

test('inline: a missing extension runtime detected by a passive read offers reload without automatic navigation', async (t) => {
  const h = harness({ trustedClicks: false });
  t.after(h.close);
  await h.capture();
  h.window.chrome.runtime.id = undefined;
  h.window.chrome.runtime.sendMessage = () => {
    throw Error('Cannot access runtime');
  };
  h.advance(13000);
  await h.tickIntervals();
  assert.match(toolbar(h).querySelector('.message').textContent, /插件已更新/);
  assert.equal(button(h, `收藏作品 ${IDS[0]}`).disabled, true);
  assert.equal(profileMeta(h).querySelector('.save-author').disabled, true);
  assert.equal(toolbar(h).querySelector('.reload-context').hidden, false);
  toolbar(h).querySelector('.reload-context').click();
  await h.flush();
  assert.equal(h.reloads.length, 0, 'synthetic page clicks cannot invoke native reload');
});

test('inline: a detail favorite shows pending text and ignores repeat clicks until confirmed', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  await h.openDetail(item(1), { hideProfile: true });
  const original = h.window.chrome.runtime.sendMessage;
  let release,
    count = 0;
  h.window.chrome.runtime.sendMessage = async (message) => {
    if (message.type === 'PAGE_ACTION') {
      count++;
      await new Promise((resolve) => (release = resolve));
    }
    return original(message);
  };
  button(h, `收藏作品 ${IDS[1]}`).click();
  await h.flush();
  assert.equal(button(h, `收藏作品 ${IDS[1]}`).textContent, '收藏中…');
  assert.equal(button(h, `收藏作品 ${IDS[1]}`).disabled, true);
  assert.equal(button(h, `收藏作品 ${IDS[1]}`).getAttribute('aria-pressed'), 'false');
  for (let i = 0; i < 3; i++) button(h, `收藏作品 ${IDS[1]}`).click();
  await h.flush();
  assert.equal(count, 1);
  release();
  await h.flush();
  assert.equal(button(h, `收藏作品 ${IDS[1]}`).textContent, '★ 已收藏');
  assert.equal(button(h, `收藏作品 ${IDS[1]}`).disabled, false);
  assert.equal(count, 1);
});

test('inline: lazy unloading media from filtered cards cannot restore them or shrink the known list', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  change(h, '.search', 'Beta');
  for (const id of [IDS[0], IDS[2]])
    for (const media of card(h, id).querySelectorAll('img,video,[data-e2e="video-views"]'))
      media.remove();
  h.rescan();
  await h.flush();
  assert.deepEqual(visualIds(h), [IDS[1]]);
  assert.match(toolbar(h).querySelector('.count').textContent, /1\/3/);
  button(h, '☐ 全选').click();
  assert.match(toolbar(h).querySelector('.selected').textContent, /已选 1 条/);
  button(h, '重置筛选').click();
  assert.deepEqual(visualIds(h), IDS);
});

test('inline: site child rerender remounts missing controls while keeping selected identity', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  button(h, `勾选作品 ${IDS[1]}`).click();
  const element = card(h, IDS[1]);
  element.querySelector('[data-canzhao-controls]').remove();
  element.querySelector('[data-canzhao-badge]').remove();
  h.rescan();
  await h.flush();
  assert.equal(element.querySelectorAll('[data-canzhao-controls]').length, 1);
  assert.equal(element.querySelectorAll('[data-canzhao-badge]').length, 1);
  assert.equal(button(h, `勾选作品 ${IDS[1]}`).getAttribute('aria-checked'), 'true');
});

test('inline: replacing an offscreen anchor with a native placeholder keeps it filtered', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  change(h, '.search', 'Beta');
  const element = card(h, IDS[0]);
  element.innerHTML = `<a href="${item(0).url}"><span class="placeholder">Loading</span></a>`;
  h.rescan();
  await h.flush();
  assert.deepEqual(visualIds(h), [IDS[1]]);
  assert.match(toolbar(h).querySelector('.count').textContent, /1\/3/);
});

test('inline: lazy placeholders in a mixed Liked-style list cannot reset scope to creator videos', async (t) => {
  const records = [
    item(0),
    item(1, {
      author: { id: '7101234567890123457', uniqueId: 'another.creator' },
      url: `${ORIGIN}/@another.creator/video/${IDS[1]}`,
    }),
    item(2),
  ];
  // TikTok sometimes omits active-tab metadata, so cross-author DOM membership determines scope.
  const h = harness({ items: records, tab: 'No active metadata' });
  t.after(h.close);
  await h.capture();
  assert.match(h.messages.filter((x) => x.type === 'INGEST').at(-1).scopeKey, /::visible-mixed$/);
  change(h, '.search', 'Alpha');
  const element = card(h, IDS[1]);
  element.innerHTML = `<a href="${records[1].url}" aria-hidden="true"><span class="placeholder">Loading</span></a>`;
  h.rescan();
  await h.flush();
  const ingest = h.messages.filter((x) => x.type === 'INGEST').at(-1);
  assert.match(ingest.scopeKey, /::visible-mixed$/);
  assert.deepEqual(
    ingest.items.map((x) => x.id),
    IDS,
  );
  assert.match(toolbar(h).querySelector('.count').textContent, /1\/3/);
  assert.deepEqual(visualIds(h), [IDS[0]]);
});

function multipleOf(h, id) {
  const host = h.document.querySelector(`[data-canzhao-multiple="${id}"]`);
  return h.shadows.find((root) => root.host === host).querySelector('.m');
}
function perfOf(h, id) {
  const host = h.document.querySelector(`[data-canzhao-controls="${id}"]`);
  const shadow = h.shadows.find((root) => root.host === host);
  return shadow.querySelector('.perf');
}

test('inline: cards show views as a multiple of the loaded median and like rate; header shows the baseline', async (t) => {
  const views = [1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 110000];
  const records = views.map((v, i) => {
    const id = String(7410624923157917000n + BigInt(i));
    return item(i % 3, {
      id,
      url: `https://www.tiktok.com/@${'synthetic.creator'}/video/${id}`,
      stats: { views: v, likes: v / 10, comments: 1, shares: 1, saves: 1 },
    });
  });
  for (const r of records) r.url = r.url.replace('synthetic.creator', records[0].author.uniqueId);
  const h = harness({ items: records });
  t.after(h.close);
  await h.capture(records);
  const hot = multipleOf(h, records[9].id),
    low = multipleOf(h, records[0].id),
    perf = perfOf(h, records[9].id);
  assert.equal(hot.textContent, '20×');
  assert.ok(hot.classList.contains('hot'));
  assert.match(perf.textContent, /^赞 10%$/);
  assert.equal(perf.querySelector('.x'), null);
  assert.match(perf.title, /已读取 10 条作品中位数/);
  assert.equal(low.textContent, '0.2×');
  assert.ok(!low.classList.contains('up'));
  const meta = profileMeta(h).querySelector('.baseline');
  assert.match(meta.textContent, /^中位播放 .+ · 赞率 10\.0%$/);
  assert.match(meta.title, /不是账号全部作品/);
});

test('inline: fewer than eight loaded works show like rate only, no multiple or baseline', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  const perf = perfOf(h, IDS[1]);
  assert.equal(multipleOf(h, IDS[1]).textContent, '');
  assert.equal(
    h.document.querySelector(`[data-canzhao-multiple="${IDS[1]}"]`).style.display,
    'none',
  );
  assert.match(perf.textContent, /赞 10%/);
  assert.equal(profileMeta(h).querySelector('.baseline').textContent, '');
});

test('inline: each profile card shows its own publish location at the cover corner, newest first, three per request', async (t) => {
  const h = harness();
  t.after(h.close);
  h.stored.itemRegions = {
    [IDS[0]]: { code: 'JP', status: 'found' },
    [IDS[1]]: { code: 'US', status: 'found' },
  };
  await h.capture();
  await h.flush();
  const asked = h.messages.filter((message) => message.type === 'PAGE_ITEM_REGIONS');
  assert.ok(asked.length >= 1);
  assert.ok(asked.every((message) => message.ids.length <= 3));
  assert.deepEqual(
    [...new Set(asked.flatMap((message) => message.ids))].sort(),
    [...IDS].slice(0, 3).sort(),
  );
  const label = (id) => {
    const host = h.document.querySelector(`[data-canzhao-place="${id}"]`);
    return {
      host,
      text: h.shadows.find((shadow) => shadow.host === host).querySelector('.p').textContent,
    };
  };
  const first = label(IDS[0]),
    second = label(IDS[1]),
    third = label(IDS[2]);
  assert.equal(first.host.style.display, 'block');
  assert.match(first.text, /日本|JP/);
  assert.equal(second.host.style.display, 'block');
  assert.match(second.text, /美国|US/);
  assert.equal(third.host.style.display, 'none');
  assert.equal(third.text, '');
  assert.equal(first.host.style.pointerEvents, 'none');
  // Known answers are not requested again on later scans.
  const before = h.messages.filter((message) => message.type === 'PAGE_ITEM_REGIONS').length;
  h.rescan();
  await h.flush();
  assert.equal(h.messages.filter((message) => message.type === 'PAGE_ITEM_REGIONS').length, before);
});

test('inline: the account row shows content region and avatar zone as two separate chips', async (t) => {
  const h = harness();
  t.after(h.close);
  const avatar =
    'https://p16-common-sign.tiktokcdn-us.com/tos-alisg-avt-0068/c2e21663afd98388~tplv-tiktokx-cropcenter:100:100.jpeg';
  await h.capture(
    [0, 1, 2].map((index) => item(index, { author: { ...item(index).author, avatar } })),
  );
  const region = button(h, '查看账号地区来源'),
    zone = button(h, '查看头像机房来源');
  assert.match(region.textContent, /(日本|JP) · 账号$/);
  assert.equal(zone.hidden, false);
  assert.equal(zone.textContent, '亚太 · 头像');
  assert.match(zone.title, /tos-alisg-avt-0068/);
  zone.click();
  await h.flush();
  const text = researchPanel(h).textContent;
  assert.match(text, /头像机房：亚太/);
  assert.match(text, /头像网址存储桶 = tos-alisg-avt-0068/);
});

test('inline: no avatar or a default avatar leaves the avatar chip hidden', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  const zone = profileMeta(h).querySelector('.zone');
  assert.equal(zone.hidden, true);
  assert.equal(zone.textContent, '');
});

test('inline: without the local library a planned video is fetched in the page and saved', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  const fetched = [];
  const bytes = new Uint8Array(32);
  bytes.set([0, 0, 0, 32, 0x66, 0x74, 0x79, 0x70]);
  h.window.fetch = async (url, options) => {
    fetched.push([url, options.credentials]);
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      blob: async () => new Blob([bytes]),
    };
  };
  h.window.URL.createObjectURL = () => 'blob:https://www.tiktok.com/synthetic';
  h.window.URL.revokeObjectURL = () => {};
  const address = 'https://www.tiktok.com/aweme/v1/play/?video_id=synthetic';
  h.stored.pageDownloads = (ids) => ids.map((id) => ({ id, urls: [address] }));
  button(h, `下载作品 ${IDS[0]}`).click();
  await h.flush();
  assert.deepEqual(fetched, [[address, 'include']]);
  const saved = h.messages.filter((message) => message.type === 'PAGE_SAVE_MEDIA');
  assert.deepEqual(saved, [
    {
      type: 'PAGE_SAVE_MEDIA',
      id: IDS[0],
      blobUrl: 'blob:https://www.tiktok.com/synthetic',
      pageUrl: `${ORIGIN}/@${HANDLE}`,
    },
  ]);
  assert.match(h.snapshot(), /已保存 1 个视频到浏览器下载目录/);

  // A fetch the page cannot complete is reported instead of claimed as saved.
  h.window.fetch = async () => ({ ok: false, status: 403, headers: { get: () => null } });
  button(h, `下载作品 ${IDS[1]}`).click();
  await h.flush();
  assert.deepEqual(h.messages.filter((message) => message.type === 'PAGE_SAVE_MEDIA').at(-1), {
    type: 'PAGE_SAVE_MEDIA',
    id: IDS[1],
    error: 'TikTok 返回 HTTP 403',
    pageUrl: `${ORIGIN}/@${HANDLE}`,
  });
  assert.match(h.snapshot(), /1 项失败：TikTok 返回 HTTP 403/);
});
