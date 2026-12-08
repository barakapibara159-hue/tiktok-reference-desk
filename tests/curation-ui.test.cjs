'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const itemId = '7612345678901234567',
  otherId = '7612345678901234568';
const clone = (value) => JSON.parse(JSON.stringify(value));
function library() {
  return {
    ok: true,
    synced: true,
    items: [
      {
        id: itemId,
        description: '原文标题 <b>不是 HTML</b>',
        favorite: true,
        category: '手动旅行',
        author: { uniqueId: 'alpha' },
        aiCategory: {
          status: 'classified',
          label: '城市漫游',
          reason: '<script>bad()</script> 城市镜头',
          basis: ['visual'],
        },
      },
      {
        id: otherId,
        description: '另一条作品',
        favorite: true,
        category: '',
        author: { uniqueId: 'beta' },
        aiCategory: {
          status: 'insufficient',
          label: '',
          reason: '没有足够资料',
          basis: ['metadata'],
        },
      },
      {
        id: '7612345678901234569',
        description: '已取消的收藏',
        favorite: false,
        category: '已移除',
      },
    ],
    authors: [
      {
        uniqueId: 'alpha',
        nickname: '相同昵称',
        favorite: true,
        category: '手动旅行',
        aiCategory: {
          status: 'classified',
          label: '城市漫游',
          reason: '标题显示旅行方向',
          basis: ['metadata'],
        },
      },
      {
        uniqueId: 'beta',
        nickname: '相同昵称',
        favorite: true,
        category: '',
        aiCategory: {
          status: 'classified',
          label: '产品演示',
          reason: '产品素材',
          basis: ['visual'],
        },
      },
    ],
  };
}
function result() {
  return {
    version: 1,
    itemId,
    caption: {
      status: 'ok',
      text: '原发布文案 <img src=x onerror=bad()>',
      source: 'item.description',
    },
    visual: {
      status: 'partial',
      segments: [
        { text: 'Hola <script>bad()</script>', start: 0, end: 1 },
        { text: '第二页画面文字', page: 2 },
      ],
      coverage: {
        kind: 'sampled_video',
        examined: 4,
        total: 6,
        sampleEverySeconds: 1,
        complete: false,
      },
      reason: '少量画面未取得',
    },
    speech: { status: 'empty', segments: [], reason: '未检出口播' },
  };
}
function fixture({ data = library(), item = data.items[0], maxPolls = 3 } = {}) {
  const dom = new JSDOM('<!doctype html><body><main>TikTok 原页面</main></body>', {
    url: 'https://www.tiktok.com/@alpha',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const win = dom.window,
    doc = win.document,
    calls = [],
    copied = [],
    opened = [];
  let panel = null;
  const state = {
    data: clone(data),
    trusted: true,
    clipboardError: null,
    handler: null,
    job: {
      id: 'job-1',
      status: 'done',
      result: {
        copywriting: result(),
        counts: { requested: 2, classified: 1, insufficient: 1, skipped: 0, failed: 0 },
      },
    },
  };
  Object.defineProperty(win.navigator, 'clipboard', {
    value: {
      async writeText(value) {
        if (state.clipboardError) throw Error(state.clipboardError);
        copied.push(value);
      },
    },
    configurable: true,
  });
  function node(tag, text, attrs = {}) {
    const element = doc.createElement(tag);
    if (text !== undefined) element.textContent = text;
    for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value));
    return element;
  }
  const ctx = {
    node,
    button(label, fn, attrs) {
      const element = node('button', label, attrs);
      element.addEventListener('click', (event) => {
        event.preventDefault();
        fn({ isTrusted: state.trusted });
      });
      return element;
    },
    createDrawer(title, view) {
      panel?.host.remove();
      const host = node('div'),
        shadow = host.attachShadow({ mode: 'closed' }),
        body = node('div');
      shadow.append(node('h2', title), body);
      doc.body.append(host);
      panel = { host, shadow, body, view };
      return panel;
    },
    isCurrent: (current) => current === panel,
    item,
    openJobs: () => opened.push('jobs'),
    openCopy: (id) => opened.push(id),
    runAction() {},
    openNote() {},
    openAsset() {},
    pollIntervalMs: 1,
    maxPolls,
    async send(message) {
      calls.push(clone(message));
      if (state.handler) {
        const value = await state.handler(message);
        if (value !== undefined) return clone(value);
      }
      switch (message.type) {
        case 'PAGE_LIBRARY':
          return clone(state.data);
        case 'PAGE_LIBRARY_UPDATE': {
          const group = message.kind === 'item' ? 'items' : 'authors';
          state.data[group].find(
            (value) => (message.kind === 'item' ? value.id : value.uniqueId) === message.id,
          ).category = message.patch.category;
          return clone(state.data);
        }
        case 'PAGE_AI_CLASSIFY':
        case 'PAGE_COPYWRITING':
          return { ok: true, jobs: [{ id: 'job-1', status: 'queued' }] };
        case 'PAGE_AI_JOB':
          return { ok: true, job: clone(state.job) };
        default:
          throw Error('Unexpected request ' + message.type);
      }
    },
  };
  for (const file of ['curation-ui.js', 'library-ui.js'])
    win.eval(fs.readFileSync(path.join(__dirname, '../extension', file), 'utf8'));
  const f = {
    win,
    doc,
    ctx,
    state,
    calls,
    copied,
    opened,
    panel: () => panel,
    find: (selector) => panel?.shadow.querySelector(selector),
    all: (selector) => [...(panel?.shadow.querySelectorAll(selector) || [])],
    button: (label) =>
      [...(panel?.shadow.querySelectorAll('button') || [])].find(
        (value) => value.textContent === label || value.getAttribute('aria-label') === label,
      ),
    rows: () => [...(panel?.shadow.querySelectorAll('[data-library-id]') || [])],
    library: () => win.CanzhaoLibraryUI.open(ctx),
    copy: (id = itemId) => win.CanzhaoCurationUI.openCopy(ctx, id),
    dismiss() {
      panel?.host.remove();
      panel = null;
    },
    close() {
      panel?.host.remove();
      dom.window.close();
    },
    async flush() {
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
    },
    async until(predicate) {
      for (let i = 0; i < 80 && !predicate(); i++)
        await new Promise((resolve) => setTimeout(resolve, 2));
      assert.ok(predicate(), 'UI did not reach expected state');
    },
  };
  return f;
}
function choose(f, label, value) {
  const select = f.find(`[aria-label="${label}"]`);
  const option = [...select.options].find(
    (option) => option.textContent === value || option.value === value,
  );
  assert.ok(option);
  select.value = option.value;
  select.dispatchEvent(new f.win.Event('change'));
}

test('AI and manual category filters are separate, shared by both tabs, and never include cancelled favorites', async (t) => {
  const f = fixture();
  t.after(f.close);
  await f.library();
  assert.equal(f.calls.length, 1);
  assert.equal(f.rows()[0].querySelector('.library-category').textContent, '手动旅行');
  assert.equal(f.rows()[0].querySelector('.library-ai-category').textContent, 'AI：城市漫游');
  assert.match(f.rows()[1].textContent, /AI：依据不足/);
  assert.equal(f.rows()[1].querySelector('[aria-label^="采用 AI"]'), null);
  choose(f, '筛选 AI 分类', '城市漫游');
  assert.deepEqual(
    f.rows().map((row) => row.dataset.libraryId),
    [itemId],
  );
  f.button('达人 2').click();
  assert.deepEqual(
    f.rows().map((row) => row.dataset.libraryId),
    ['alpha'],
  );
  choose(f, '筛选 AI 分类', '产品演示');
  assert.deepEqual(
    f.rows().map((row) => row.dataset.libraryId),
    ['beta'],
  );
  choose(f, '筛选收藏分类', '手动旅行');
  assert.equal(f.rows().length, 0);
  choose(f, '筛选收藏分类', '所有分类');
  f.button('作品 2').click();
  choose(f, '筛选 AI 分类', '尚无 AI 分类');
  assert.deepEqual(
    f.rows().map((row) => row.dataset.libraryId),
    [otherId],
  );
});

test('classification submits exactly current filtered work ids and strategy; completion refreshes AI suggestions without changing manual category', async (t) => {
  const f = fixture();
  t.after(f.close);
  await f.library();
  choose(f, '筛选收藏分类', '手动旅行');
  choose(f, 'AI 分类方式', 'fresh');
  f.state.handler = (message) => {
    if (message.type === 'PAGE_AI_JOB')
      f.state.data.items[0].aiCategory = {
        status: 'classified',
        label: '夜景',
        reason: '夜景画面',
        basis: ['visual'],
      };
  };
  f.button('AI 分类').click();
  await f.flush();
  assert.deepEqual(
    f.calls.find((value) => value.type === 'PAGE_AI_CLASSIFY'),
    { type: 'PAGE_AI_CLASSIFY', kind: 'items', ids: [itemId], strategy: 'fresh' },
  );
  assert.equal(f.calls.filter((value) => value.type === 'PAGE_LIBRARY').length, 2);
  assert.equal(
    f.calls.some((value) => value.type === 'PAGE_LIBRARY_UPDATE'),
    false,
  );
  assert.equal(f.state.data.items[0].category, '手动旅行');
  assert.match(f.rows()[0].textContent, /AI：夜景/);
  assert.match(f.find('.library-ai-progress').textContent, /1 条已分类，1 条依据不足/);
});

test('author classification uses handles even with identical nicknames, defaults to existing classes, and double clicks submit one job', async (t) => {
  const f = fixture();
  t.after(f.close);
  await f.library();
  f.button('达人 2').click();
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  f.state.handler = (message) => (message.type === 'PAGE_AI_CLASSIFY' ? held : undefined);
  const action = f.button('AI 分类');
  action.click();
  action.click();
  assert.equal(action.disabled, true);
  assert.match(action.textContent, /分类中/);
  assert.deepEqual(f.calls.at(-1), {
    type: 'PAGE_AI_CLASSIFY',
    kind: 'authors',
    ids: ['alpha', 'beta'],
    strategy: 'existing',
  });
  release({ ok: true, jobs: [{ id: 'job-1' }] });
  await f.flush();
  assert.equal(f.calls.filter((value) => value.type === 'PAGE_AI_CLASSIFY').length, 1);
});

test('more than 100 filtered favorites requires narrowing; an empty result never submits', async (t) => {
  const data = library();
  data.items = Array.from({ length: 101 }, (_, index) => ({
    id: String(7610000000000000000n + BigInt(index)),
    favorite: true,
    description: 'entry ' + index,
  }));
  const f = fixture({ data });
  t.after(f.close);
  await f.library();
  f.button('AI 分类').click();
  assert.match(f.find('.library-ai-progress').textContent, /101.*100 条以内/);
  assert.equal(f.calls.length, 1);
  const input = f.find('[aria-label="搜索灵感库"]');
  input.value = 'no matching';
  input.dispatchEvent(new f.win.Event('input'));
  f.button('AI 分类').click();
  assert.match(f.find('.library-ai-progress').textContent, /没有可分类/);
  assert.equal(f.calls.length, 1);
});

test('explicit adoption patches only manual category; failure preserves both categories and cannot claim success', async (t) => {
  const f = fixture();
  t.after(f.close);
  await f.library();
  f.state.handler = (message) =>
    message.type === 'PAGE_LIBRARY_UPDATE' ? { ok: false, error: '模拟保存失败' } : undefined;
  f.button(`采用 AI 分类 ${itemId}`).click();
  await f.flush();
  assert.equal(f.rows()[0].querySelector('.library-category').textContent, '手动旅行');
  assert.match(f.find('.library-ai-progress').textContent, /模拟保存失败/);
  assert.doesNotMatch(f.find('.library-ai-progress').textContent, /已采用/);
  f.state.handler = null;
  f.button(`采用 AI 分类 ${itemId}`).click();
  await f.flush();
  assert.deepEqual(f.calls.at(-1), {
    type: 'PAGE_LIBRARY_UPDATE',
    kind: 'item',
    id: itemId,
    patch: { category: '城市漫游' },
  });
  assert.equal(f.state.data.items[0].aiCategory.label, '城市漫游');
  assert.equal(f.button(`采用 AI 分类 ${itemId}`), undefined);
  f.button('达人 2').click();
  f.button('采用 AI 分类 beta').click();
  await f.flush();
  assert.deepEqual(f.calls.at(-1), {
    type: 'PAGE_LIBRARY_UPDATE',
    kind: 'author',
    id: 'beta',
    patch: { category: '产品演示' },
  });
});

test('classification failures and bounded polling retain truthful status and never invent classifications', async (t) => {
  const f = fixture({ maxPolls: 2 });
  t.after(f.close);
  await f.library();
  f.state.job.status = 'error';
  f.state.job.message = '模型不可用';
  f.button('AI 分类').click();
  await f.flush();
  assert.match(f.find('.library-ai-progress').textContent, /模型不可用/);
  assert.equal(f.calls.filter((value) => value.type === 'PAGE_LIBRARY').length, 1);
  f.state.job.status = 'running';
  f.state.job.message = '正在处理';
  f.button('AI 分类').click();
  await f.until(() => f.find('.library-ai-progress').textContent.includes('仍在进行'));
  assert.equal(f.calls.filter((value) => value.type === 'PAGE_AI_JOB').length, 3);
  assert.equal(f.calls.filter((value) => value.type === 'PAGE_LIBRARY').length, 1);
  f.button('查看任务').click();
  assert.deepEqual(f.opened, ['jobs']);
});

test('library model strings stay plain text and the work action opens exactly its copywriting panel', async (t) => {
  const f = fixture();
  t.after(f.close);
  await f.library();
  assert.equal(f.find('.library-ai-reason script'), null);
  assert.match(f.find('.library-ai-reason').textContent, /<script>bad\(\)<\/script>/);
  assert.equal(f.find('.library-ai-reason').open, false);
  f.button('提取文案').click();
  assert.deepEqual(f.opened, [itemId]);
});

test('opening copywriting with a current item shows copyable publication text without download or AI calls', async (t) => {
  const f = fixture();
  t.after(f.close);
  await f.copy();
  assert.equal(f.panel().view, 'copywriting');
  assert.deepEqual(f.calls, [{ type: 'PAGE_LIBRARY' }]);
  assert.equal(f.find('[data-copy-part="caption"] pre').textContent, f.ctx.item.description);
  assert.equal(f.find('[data-copy-part="caption"] b'), null);
  f.button('复制发布文案').click();
  await f.flush();
  assert.deepEqual(f.copied, [f.ctx.item.description]);
  assert.match(f.find('.copy-status').textContent, /已复制发布文案/);
});

test('copy requires a trusted click and clipboard denial is visible without false success', async (t) => {
  const f = fixture();
  t.after(f.close);
  await f.copy();
  f.state.trusted = false;
  f.button('复制发布文案').click();
  await f.flush();
  assert.deepEqual(f.copied, []);
  f.state.trusted = true;
  f.state.clipboardError = 'Clipboard permission denied';
  f.button('复制发布文案').click();
  await f.flush();
  assert.match(f.find('.copy-status').textContent, /Clipboard permission denied/);
  assert.equal(f.find('.copy-status').dataset.error, 'true');
  assert.doesNotMatch(f.find('.copy-status').textContent, /已复制/);
});

test('explicit extraction keeps title, visual and speech separate, displays timestamps and sampling limits, and renders hostile text safely', async (t) => {
  const f = fixture();
  t.after(f.close);
  await f.copy();
  f.button('提取字幕与口播').click();
  await f.flush();
  assert.deepEqual(
    f.calls.map((value) => value.type),
    ['PAGE_LIBRARY', 'PAGE_COPYWRITING', 'PAGE_AI_JOB'],
  );
  assert.deepEqual(f.calls[1], { type: 'PAGE_COPYWRITING', id: itemId });
  const visual = f.find('[data-copy-part="visual"]'),
    speech = f.find('[data-copy-part="speech"]');
  assert.match(visual.textContent, /0:00–0:01/);
  assert.match(visual.textContent, /第 2 张/);
  assert.match(visual.textContent, /约每 1 秒一帧.*抽样结果，非逐帧全文.*短暂字幕可能遗漏/);
  assert.doesNotMatch(visual.querySelector('.copy-coverage').textContent, /采集未完成/);
  assert.match(visual.querySelector('.copy-reason').textContent, /少量画面未取得/);
  assert.match(visual.textContent, /<script>bad\(\)<\/script>/);
  assert.equal(visual.querySelector('script'), null);
  assert.equal(f.find('[data-copy-part="caption"] img'), null);
  assert.match(speech.textContent, /未检出口播/);
  assert.equal(f.button('复制口播原文').disabled, true);
  assert.doesNotMatch(f.find('.copy-status').textContent, /失败/);
  f.button('复制画面文字').click();
  await f.flush();
  assert.deepEqual(f.copied, ['Hola <script>bad()</script>\n第二页画面文字']);
});

test('partial or unavailable extraction does not hide existing text or pretend unavailable audio was extracted', async (t) => {
  const f = fixture();
  t.after(f.close);
  f.state.job.result.copywriting.speech = {
    status: 'unavailable',
    segments: [],
    reason: '本地模型尚未安装',
  };
  await f.copy();
  f.button('提取字幕与口播').click();
  await f.flush();
  assert.match(f.find('[data-copy-part="speech"]').textContent, /暂不可提取.*本地模型尚未安装/);
  assert.match(f.find('[data-copy-part="visual"]').textContent, /Hola/);
  assert.equal(f.find('.copy-status').dataset.error, 'false');
});

test('a stored copywriting result is reused only for the exact current item', async (t) => {
  const data = library();
  data.items[0].copywriting = result();
  const f = fixture({ data });
  t.after(f.close);
  await f.copy();
  assert.deepEqual(f.calls, [{ type: 'PAGE_LIBRARY' }]);
  assert.match(f.find('.copy-status').textContent, /上次提取结果/);
  assert.match(f.find('[data-copy-part="visual"]').textContent, /Hola/);
  f.ctx.item = { ...data.items[0], copywriting: { ...result(), itemId: otherId } };
  await f.copy();
  assert.match(f.find('[data-copy-part="visual"]').textContent, /Hola/);
  f.state.data.items[0].copywriting = { ...result(), itemId: otherId };
  await f.copy();
  assert.doesNotMatch(f.find('[data-copy-part="visual"]').textContent, /Hola/);
});

test('a different provided item cannot leak into the panel and lookup uses the requested id', async (t) => {
  const f = fixture();
  t.after(f.close);
  await f.copy(otherId);
  assert.deepEqual(f.calls, [{ type: 'PAGE_LIBRARY' }]);
  assert.equal(f.find('[data-copy-part="caption"] pre').textContent, '另一条作品');
  f.button('提取字幕与口播').click();
  await f.flush();
  assert.deepEqual(
    f.calls.find((value) => value.type === 'PAGE_COPYWRITING'),
    { type: 'PAGE_COPYWRITING', id: otherId },
  );
  assert.match(f.find('.copy-status').textContent, /未取得这条作品/);
  assert.doesNotMatch(f.find('[data-copy-part="visual"]').textContent, /Hola/);
});

test('done jobs may load persisted copywriting from the library; missing or wrong-item results never claim extraction succeeded', async (t) => {
  const f = fixture();
  t.after(f.close);
  f.state.job.result = {};
  f.state.data.items[0].copywriting = result();
  await f.copy();
  f.button('提取字幕与口播').click();
  await f.flush();
  assert.match(f.find('[data-copy-part="visual"]').textContent, /Hola/);
  assert.equal(f.calls.at(-1).type, 'PAGE_LIBRARY');
  delete f.state.data.items[0].copywriting;
  await f.copy();
  f.button('提取字幕与口播').click();
  await f.flush();
  assert.match(f.find('.copy-status').textContent, /未取得这条作品/);
  assert.equal(f.find('.copy-status').dataset.error, 'true');
});

test('extraction busy guard prevents duplicate submissions and job errors leave the original title available', async (t) => {
  const f = fixture();
  t.after(f.close);
  await f.copy();
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  f.state.handler = (message) => (message.type === 'PAGE_COPYWRITING' ? held : undefined);
  f.state.job.status = 'error';
  f.state.job.message = '素材不可读取';
  f.state.job.result = {};
  const start = f.button('提取字幕与口播');
  start.click();
  start.click();
  assert.equal(start.disabled, true);
  assert.equal(f.calls.filter((value) => value.type === 'PAGE_COPYWRITING').length, 1);
  release({ ok: true, jobs: [{ id: 'job-1' }] });
  await f.flush();
  assert.match(f.find('.copy-status').textContent, /素材不可读取/);
  assert.equal(f.button('提取字幕与口播').disabled, false);
  assert.equal(f.find('[data-copy-part="caption"] pre').textContent, f.ctx.item.description);
});

test('polling stops after its limit and after a drawer closes, and a wrong job cannot be accepted', async (t) => {
  const f = fixture({ maxPolls: 2 });
  t.after(f.close);
  f.state.job.status = 'running';
  await f.copy();
  f.button('提取字幕与口播').click();
  await f.until(() => f.find('.copy-status').textContent.includes('仍在进行'));
  assert.equal(f.calls.filter((value) => value.type === 'PAGE_AI_JOB').length, 2);
  assert.equal(f.button('提取字幕与口播').disabled, true);
  assert.equal(f.button('查看任务').disabled, false);
  f.button('查看任务').click();
  assert.deepEqual(f.opened, ['jobs']);
  assert.doesNotMatch(f.find('.copy-status').textContent, /已完成/);
  f.state.job = { id: 'unrelated-job', status: 'done', result: { copywriting: result() } };
  await f.copy();
  f.button('提取字幕与口播').click();
  await f.flush();
  assert.match(f.find('.copy-status').textContent, /任务不匹配/);
  assert.doesNotMatch(f.find('[data-copy-part="visual"]').textContent, /Hola/);
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  f.state.handler = (message) => (message.type === 'PAGE_COPYWRITING' ? held : undefined);
  await f.copy();
  f.button('提取字幕与口播').click();
  const count = f.calls.length;
  f.dismiss();
  release({ ok: true, jobs: [{ id: 'job-1' }] });
  await f.flush();
  assert.equal(f.calls.length, count);
  assert.equal(f.panel(), null);
});

test('a closed library ignores a late completed classification and never starts the follow-up library read', async (t) => {
  const f = fixture();
  t.after(f.close);
  await f.library();
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  f.state.handler = (message) => (message.type === 'PAGE_AI_JOB' ? held : undefined);
  f.button('AI 分类').click();
  await f.until(() => f.calls.some((value) => value.type === 'PAGE_AI_JOB'));
  const count = f.calls.length;
  f.dismiss();
  release({ ok: true, job: f.state.job });
  await f.flush();
  assert.equal(f.calls.length, count);
  assert.equal(f.panel(), null);
});

test('current-page records without extraction data still merge the same-id result stored in the library', async (t) => {
  const data = library(),
    raw = clone(data.items[0]);
  data.items[0].copywriting = result();
  const f = fixture({ data, item: raw });
  t.after(f.close);
  await f.copy();
  assert.equal(raw.copywriting, undefined);
  assert.match(f.find('[data-copy-part="visual"]').textContent, /Hola/);
  assert.match(f.find('.copy-status').textContent, /上次提取结果/);
  assert.deepEqual(f.calls, [{ type: 'PAGE_LIBRARY' }]);
});

test('publication text is available immediately while saved-result lookup is pending and remains available when lookup fails', async (t) => {
  const f = fixture();
  t.after(f.close);
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  f.state.handler = (message) => (message.type === 'PAGE_LIBRARY' ? held : undefined);
  const opening = f.copy();
  assert.equal(f.find('[data-copy-part="caption"] pre').textContent, f.ctx.item.description);
  assert.equal(f.button('提取字幕与口播').disabled, true);
  f.button('复制发布文案').click();
  await f.flush();
  assert.deepEqual(f.copied, [f.ctx.item.description]);
  release({ ok: false, error: '本地库未连接' });
  await opening;
  assert.equal(f.find('[data-copy-part="caption"] pre').textContent, f.ctx.item.description);
  assert.equal(f.button('提取字幕与口播').disabled, false);
  assert.match(f.find('.copy-status').textContent, /已显示页面原文.*读取失败.*本地库未连接/);
  assert.equal(f.calls.length, 1);
});

test('an error job keeps same-item partial text copyable before exposing its failure and rejects unrelated partial results', async (t) => {
  const f = fixture();
  t.after(f.close);
  f.state.job.status = 'error';
  f.state.job.message = '后续处理失败，已保留部分文案';
  await f.copy();
  f.button('提取字幕与口播').click();
  await f.flush();
  assert.match(f.find('[data-copy-part="visual"]').textContent, /Hola/);
  assert.match(f.find('.copy-status').textContent, /后续处理失败/);
  assert.equal(f.find('.copy-status').dataset.error, 'true');
  assert.doesNotMatch(f.find('.copy-status').textContent, /已完成/);
  f.button('复制画面文字').click();
  await f.flush();
  assert.deepEqual(f.copied, ['Hola <script>bad()</script>\n第二页画面文字']);
  f.state.job.result.copywriting.itemId = otherId;
  await f.copy();
  f.button('提取字幕与口播').click();
  await f.flush();
  assert.doesNotMatch(f.find('[data-copy-part="visual"]').textContent, /Hola/);
  assert.match(f.find('.copy-status').textContent, /后续处理失败/);
});

test('normal sampled-video coverage is described as sampling while incomplete gallery coverage is explicit', async (t) => {
  const f = fixture();
  t.after(f.close);
  const visual = f.state.job.result.copywriting.visual;
  visual.status = 'ok';
  visual.reason = '';
  visual.coverage.complete = false;
  await f.copy();
  f.button('提取字幕与口播').click();
  await f.flush();
  assert.match(f.find('.copy-coverage').textContent, /抽样结果，非逐帧全文/);
  assert.doesNotMatch(f.find('[data-copy-part="visual"]').textContent, /采集未完成|部分提取/);
  visual.coverage = { kind: 'gallery', examined: 2, total: 4, complete: false };
  visual.status = 'partial';
  visual.reason = '还有 2 张图片未取得';
  await f.copy();
  f.button('提取字幕与口播').click();
  await f.flush();
  assert.match(f.find('.copy-coverage').textContent, /已检查 2 \/ 4 张图片.*图片未全部检查/);
  assert.match(f.find('.copy-reason').textContent, /还有 2 张图片未取得/);
  assert.doesNotMatch(f.find('.copy-coverage').textContent, /逐帧/);
});
