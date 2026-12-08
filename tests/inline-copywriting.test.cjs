'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, item, IDS, HANDLE, ORIGIN } = require('./helpers/content-harness.cjs');
const jobId = 'c'.repeat(24);
function panel(h) {
  return h.shadows.find(
    (shadow) => shadow.host.id === 'canzhao-inline-drawer' && shadow.host.isConnected,
  );
}
function button(h, label) {
  const control = h.control(label);
  assert.ok(control, `Missing control ${label}`);
  return control;
}
function copywriting(id = IDS[1]) {
  return {
    version: 1,
    itemId: id,
    caption: { status: 'ok', text: '已保存的发布文案', source: 'item.description' },
    visual: {
      status: 'partial',
      segments: [{ text: '已提取的画面文字', start: 0, end: 1 }],
      coverage: { kind: 'sampled_video', examined: 1, sampleEverySeconds: 1, complete: false },
    },
    speech: { status: 'empty', segments: [], reason: '未检出口播' },
  };
}
function aiMessages(h) {
  return h.messages.filter(
    (message) => message.type === 'PAGE_COPYWRITING' || message.type.startsWith('PAGE_AI_'),
  );
}
function intercept(h, handler) {
  const previous = h.window.chrome.runtime.sendMessage;
  h.window.chrome.runtime.sendMessage = (message) => {
    const handled = handler(message);
    if (handled !== undefined) {
      h.messages.push(JSON.parse(JSON.stringify(message)));
      return Promise.resolve(handled);
    }
    return previous(message);
  };
}
function stubDoneJob(h, id = IDS[1]) {
  intercept(h, (message) => {
    if (message.type === 'PAGE_COPYWRITING')
      return { ok: true, jobs: [{ id: jobId, itemId: id, type: 'copywriting', status: 'queued' }] };
    if (message.type === 'PAGE_AI_JOB')
      return {
        ok: true,
        job: {
          id: jobId,
          itemId: id,
          type: 'copywriting',
          status: 'done',
          result: { copywriting: copywriting(id) },
        },
      };
  });
}

test('copywriting integration: profile cards stay compact and never start or offer extraction on the list', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  assert.equal(h.all('[aria-label^="提取文案 "]').length, 0);
  assert.equal(h.control('提取字幕与口播'), undefined);
  assert.deepEqual(aiMessages(h), []);
  for (const id of IDS) {
    const card = h.document.querySelector(`[data-fixture-id="${id}"]`);
    assert.ok(card.querySelector('[data-fixture-title]'));
    assert.ok(button(h, `收藏作品 ${id}`));
    assert.ok(button(h, `下载作品 ${id}`));
  }
});

test('copywriting integration: the video detail action opens its exact caption in the same page without starting extraction', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  await h.openDetail(item(1), { hideProfile: true });
  assert.equal(h.all('[aria-label^="提取文案 "]').length, 1);
  const before = h.window.location.href;
  button(h, `提取文案 ${IDS[1]}`).click();
  await h.flush();
  assert.equal(panel(h).querySelector('[role="dialog"]').getAttribute('aria-label'), '提取文案');
  assert.equal(
    panel(h).querySelector('[data-copy-part="caption"] pre').textContent,
    'Beta reference',
  );
  assert.equal(
    h.messages.filter((message) => message.type === 'PAGE_LIBRARY').at(-1).pageUrl,
    before,
  );
  assert.deepEqual(aiMessages(h), []);
  assert.equal(h.window.location.href, before);
  assert.doesNotMatch(
    panel(h).querySelector('.curation-ui').textContent,
    /Alpha reference|Gamma reference/,
  );
});

test('copywriting integration: photo detail and escaped publication text are bound to the photo id', async (t) => {
  const photo = item(2, {
    kind: 'photo',
    url: `${ORIGIN}/@${HANDLE}/photo/${IDS[2]}`,
    description: 'Photo text <img src=x onerror=bad()>',
    duration: null,
  });
  const h = harness({ items: [item(0), photo] });
  t.after(h.close);
  await h.capture();
  await h.openDetail(photo);
  button(h, `提取文案 ${photo.id}`).click();
  await h.flush();
  assert.equal(
    panel(h).querySelector('[data-copy-part="caption"] pre').textContent,
    photo.description,
  );
  assert.equal(panel(h).querySelector('[data-copy-part="caption"] img'), null);
  assert.deepEqual(aiMessages(h), []);
});

test('copywriting integration: fresh saved extraction is loaded even when current content records contain only page metadata', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  h.stored.items = [{ ...item(1), favorite: true, copywriting: copywriting() }];
  await h.openDetail(item(1));
  button(h, `提取文案 ${IDS[1]}`).click();
  await h.flush();
  assert.match(panel(h).querySelector('[data-copy-part="visual"]').textContent, /已提取的画面文字/);
  assert.match(panel(h).querySelector('.copy-status').textContent, /上次提取结果/);
  assert.deepEqual(aiMessages(h), []);
});

test('copywriting integration: only the explicit extract button ingests then starts the exact current item job', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  await h.openDetail(item(1));
  stubDoneJob(h);
  button(h, `提取文案 ${IDS[1]}`).click();
  await h.flush();
  const offset = h.messages.length;
  assert.deepEqual(aiMessages(h), []);
  button(h, '提取字幕与口播').click();
  await h.flush();
  const messages = h.messages.slice(offset),
    ingestAt = messages.findIndex((message) => message.type === 'INGEST'),
    startAt = messages.findIndex((message) => message.type === 'PAGE_COPYWRITING');
  assert.ok(ingestAt >= 0 && ingestAt < startAt);
  assert.deepEqual(messages[startAt], {
    type: 'PAGE_COPYWRITING',
    id: IDS[1],
    pageUrl: item(1).url,
  });
  assert.deepEqual(
    messages[ingestAt].items.map((value) => value.id),
    [IDS[1]],
  );
  assert.deepEqual(
    aiMessages(h).map((message) => message.type),
    ['PAGE_COPYWRITING', 'PAGE_AI_JOB'],
  );
  assert.match(panel(h).querySelector('[data-copy-part="visual"]').textContent, /已提取的画面文字/);
});

test('copywriting integration: a rejected ingest prevents task creation and preserves the original caption', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  await h.openDetail(item(1));
  button(h, `提取文案 ${IDS[1]}`).click();
  await h.flush();
  intercept(h, (message) =>
    message.type === 'INGEST' ? { ok: false, error: '页面资料同步失败' } : undefined,
  );
  button(h, '提取字幕与口播').click();
  await h.flush();
  assert.deepEqual(aiMessages(h), []);
  assert.match(panel(h).querySelector('.copy-status').textContent, /页面资料同步失败/);
  assert.equal(
    panel(h).querySelector('[data-copy-part="caption"] pre').textContent,
    'Beta reference',
  );
  assert.equal(button(h, '提取字幕与口播').disabled, false);
});

test('copywriting integration: library and job-list actions open saved off-page items without switching tabs or auto-starting jobs', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  const offPageId = '7410624923157916974',
    saved = {
      ...item(2),
      id: offPageId,
      author: { uniqueId: 'other.creator' },
      url: `${ORIGIN}/@other.creator/video/${offPageId}`,
      description: 'Off-page saved item',
      favorite: true,
      copywriting: copywriting(offPageId),
    };
  h.stored.items = [saved];
  h.stored.jobs = [{ id: jobId, itemId: offPageId, type: 'copywriting', status: 'done' }];
  const before = h.window.location.href;
  button(h, '灵感库').click();
  await h.flush();
  button(h, '提取文案').click();
  await h.flush();
  assert.match(panel(h).querySelector('[data-copy-part="visual"]').textContent, /已提取的画面文字/);
  assert.deepEqual(aiMessages(h), []);
  button(h, '查看任务').click();
  await h.flush();
  button(h, '查看文案').click();
  await h.flush();
  assert.match(panel(h).querySelector('[data-copy-part="visual"]').textContent, /已提取的画面文字/);
  assert.equal(h.window.location.href, before);
  assert.deepEqual(aiMessages(h), []);
});

test('copywriting integration: closing the panel discards a late saved-result response', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  await h.openDetail(item(1));
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  intercept(h, (message) => (message.type === 'PAGE_LIBRARY' ? held : undefined));
  button(h, `提取文案 ${IDS[1]}`).click();
  button(h, '关闭参照面板').click();
  release({
    ok: true,
    items: [{ ...item(1), copywriting: copywriting() }],
    authors: [],
    synced: true,
  });
  await h.flush();
  assert.equal(panel(h), undefined);
  assert.equal(h.document.querySelector('#canzhao-inline-drawer'), null);
  assert.deepEqual(aiMessages(h), []);
});

test('copywriting integration: navigation closes the drawer and late job completion cannot leave stale controls', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  await h.openDetail(item(1));
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  intercept(h, (message) =>
    message.type === 'PAGE_COPYWRITING'
      ? { ok: true, jobs: [{ id: jobId, type: 'copywriting', itemId: IDS[1] }] }
      : message.type === 'PAGE_AI_JOB'
        ? held
        : undefined,
  );
  button(h, `提取文案 ${IDS[1]}`).click();
  await h.flush();
  button(h, '提取字幕与口播').click();
  await h.flush();
  assert.ok(aiMessages(h).some((message) => message.type === 'PAGE_AI_JOB'));
  await h.navigate('another.creator', []);
  release({ ok: true, job: { id: jobId, status: 'done', result: { copywriting: copywriting() } } });
  await h.flush();
  assert.equal(panel(h), undefined);
  assert.equal(h.all('[aria-label^="提取文案 "]').length, 0);
  assert.doesNotMatch(h.snapshot(), /已提取的画面文字/);
});

test('copywriting integration: a saved-result response after pushState is ignored before the route scanner runs', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  await h.openDetail(item(1));
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  intercept(h, (message) => (message.type === 'PAGE_LIBRARY' ? held : undefined));
  button(h, `提取文案 ${IDS[1]}`).click();
  const previous = panel(h),
    before = previous.querySelector('.curation-ui').textContent;
  h.window.history.pushState({}, '', `${ORIGIN}/@another.creator`);
  release({
    ok: true,
    items: [{ ...item(1), copywriting: copywriting() }],
    authors: [],
    synced: true,
  });
  await h.flush();
  assert.equal(previous.querySelector('.curation-ui').textContent, before);
  assert.doesNotMatch(previous.querySelector('.curation-ui').textContent, /已提取的画面文字/);
  assert.deepEqual(aiMessages(h), []);
  h.rescan();
  await h.flush();
  assert.equal(panel(h), undefined);
});

test('copywriting integration: route changes during the pre-submit ingest never enqueue extraction for the old item', async (t) => {
  const h = harness();
  t.after(h.close);
  await h.capture();
  await h.openDetail(item(1));
  button(h, `提取文案 ${IDS[1]}`).click();
  await h.flush();
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  intercept(h, (message) => (message.type === 'INGEST' ? held : undefined));
  button(h, '提取字幕与口播').click();
  h.window.history.pushState({}, '', `${ORIGIN}/@another.creator`);
  release({ ok: true });
  await h.flush();
  assert.deepEqual(aiMessages(h), []);
  h.rescan();
  await h.flush();
  assert.equal(panel(h), undefined);
});
