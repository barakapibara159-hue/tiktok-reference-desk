'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const source = fs.readFileSync(path.join(__dirname, '../extension/analysis-ui.js'), 'utf8');

function fixture(t) {
  const dom = new JSDOM('<!doctype html><html><body><main></main></body></html>', {
    runScripts: 'outside-only',
  });
  t.after(() => dom.window.close());
  dom.window.eval(source);
  const document = dom.window.document,
    container = document.querySelector('main');
  return {
    window: dom.window,
    document,
    container,
    ui: dom.window.CanzhaoAnalysisUI,
    render(text) {
      dom.window.CanzhaoAnalysisUI.renderReport(container, text);
      return container;
    },
  };
}
const bySummary = (container, label) =>
  [...container.querySelectorAll('details')].find(
    (node) => node.querySelector(':scope > summary')?.textContent === label,
  );

test('collection notes are initially collapsed without hiding the main discussion, sentiment or region summary', (t) => {
  const f = fixture(t),
    root = f.render(
      '# 单条互动分析\n**主要在聊**：AI 聊天跑偏。\n**评论情绪**：笑声 8/25。\n**用户地区**：未知 23 人。\n## 采集说明\n取得 25 条评论，去重 23 名用户。\n覆盖未完成；回复尚未全部展开。',
    );
  const notes = bySummary(root, '采集说明');
  assert.ok(notes);
  assert.equal(notes.open, false);
  assert.equal(notes.hasAttribute('open'), false);
  assert.equal(root.querySelectorAll('summary').length, 1);
  assert.match(notes.textContent, /取得 25 条评论，去重 23 名用户。/);
  assert.match(notes.textContent, /覆盖未完成；回复尚未全部展开。/);
  for (const label of ['主要在聊', '评论情绪', '用户地区']) {
    const paragraph = [...root.querySelectorAll('p')].find((node) =>
      node.textContent.startsWith(label),
    );
    assert.ok(paragraph);
    assert.equal(paragraph.closest('details'), null);
  }
  notes.open = true;
  assert.match(notes.textContent, /覆盖未完成/);
});

for (const nextHeading of ['## 评论情绪', '# 用户地区'])
  test(`a peer or higher heading ends the collection disclosure: ${nextHeading}`, (t) => {
    const f = fixture(t),
      root = f.render(
        `## 采集说明\n部分样本。\n### 评论覆盖\n回复未完全展开。\n${nextHeading}\n这里仍是主要报告。`,
      );
    const notes = bySummary(root, '采集说明');
    assert.match(notes.textContent, /评论覆盖/);
    assert.match(notes.textContent, /回复未完全展开/);
    assert.doesNotMatch(notes.textContent, /这里仍是主要报告/);
    const restored = [...root.querySelectorAll('h3')].find(
      (node) => node.textContent === nextHeading.replace(/^#+\s+/, ''),
    );
    assert.equal(restored.parentElement, root);
    assert.equal(restored.nextElementSibling.textContent, '这里仍是主要报告。');
  });

test('tables and deeper headings remain inside collection notes, and later tables return to the report', (t) => {
  const f = fixture(t),
    root = f.render(
      '## 采集说明\n### 覆盖范围\n| 项目 | 数量 |\n| --- | ---: |\n| 评论 | 25 |\n\n原生排序，非随机样本。\n## 作品参考地区\n| 地区 | 人数 |\n| --- | --- |\n| 未知 | 23 |',
    );
  const notes = bySummary(root, '采集说明'),
    tables = root.querySelectorAll('table');
  assert.equal(tables.length, 2);
  assert.equal(tables[0].parentElement, notes);
  assert.equal(tables[1].parentElement, root);
  assert.equal(tables[0].querySelectorAll('tr').length, 2);
  assert.equal(tables[0].querySelectorAll('td')[3].textContent, '25');
  assert.equal(notes.querySelector('h3').textContent, '覆盖范围');
  assert.match(notes.textContent, /原生排序，非随机样本。/);
  assert.match(tables[0].querySelector('td').style.cssText, /var\(--canzhao-border/);
  assert.match(notes.style.cssText, /var\(--canzhao-raised/);
});

test('account direction details still fold independently while the account summary stays visible', (t) => {
  const f = fixture(t),
    root = f.render(
      '# 账号内容分析\n共 63 条作品。\n**反差怎么做**：甜蜜开场、离谱收尾。\n**情节怎么做**：三段递进。\n发文频率：每周 3 条。\n## 采集说明\n已取得 63 条。\n**素材怎么做**：审阅部分图片。\n## 结论\n保持统一画面。',
    );
  const directions = bySummary(root, '各方向的结构、画面与复刻要点'),
    notes = bySummary(root, '采集说明');
  assert.equal(directions.parentElement, root);
  assert.equal(directions.open, false);
  assert.equal(directions.querySelectorAll(':scope > p').length, 2);
  assert.match(directions.textContent, /甜蜜开场、离谱收尾/);
  assert.match(directions.textContent, /三段递进/);
  assert.doesNotMatch(directions.textContent, /发文频率|63 条|审阅部分图片/);
  assert.equal(
    notes.querySelector(':scope > details > summary').textContent,
    '各方向的结构、画面与复刻要点',
  );
  assert.match(notes.textContent, /审阅部分图片/);
  assert.doesNotMatch(notes.textContent, /保持统一画面/);
});

test('untrusted HTML in headings, paragraphs and table cells is rendered only as text', (t) => {
  const f = fixture(t),
    attack = '<img src=x onerror="globalThis.pwned=true">';
  const root = f.render(
    `# ${attack}\n<script>globalThis.pwned=true</script>\n## 采集说明\n${attack}\n| 评论 | 内容 |\n| --- | --- |\n| 1 | ${attack} |\n## 用户地区\n<a href="javascript:alert(1)">展开</a>`,
  );
  assert.equal(root.querySelectorAll('img,script,a').length, 0);
  assert.equal(f.window.pwned, undefined);
  assert.equal(root.querySelector('h3').textContent, attack);
  assert.ok([...root.querySelectorAll('td')].some((node) => node.textContent === attack));
  assert.match(bySummary(root, '采集说明').textContent, /onerror/);
  assert.match(root.lastElementChild.textContent, /javascript:alert/);
});

test('rerendering clears stale disclosures and preserves reports without a collection section', (t) => {
  const f = fixture(t);
  f.render('## 采集说明\n旧内容');
  const root = f.render(
    '# 评论分析\n简明结论。\n| 主题 | 评论 |\n| --- | --- |\n| AI 聊天跑偏 | 6 |',
  );
  assert.equal(root.querySelector('details'), null);
  assert.doesNotMatch(root.textContent, /旧内容/);
  assert.match(root.textContent, /简明结论/);
  assert.equal(root.querySelectorAll('tr').length, 2);
});

test('interaction copy distinguishes public profile regions from work reference regions, including lookup progress', async (t) => {
  const f = fixture(t),
    statuses = [],
    requests = [];
  function node(tag, text, attributes = {}) {
    const value = f.document.createElement(tag);
    if (text !== undefined) value.textContent = text;
    for (const [name, attribute] of Object.entries(attributes)) value.setAttribute(name, attribute);
    return value;
  }
  const button = (label, action, attributes) => {
    const value = node('button', label, attributes);
    value.addEventListener('click', action);
    return value;
  };
  const user = { id: '1', handle: 'sample.user', region: null },
    author = { uniqueId: 'sample.creator' };
  f.window.CanzhaoCollection = {
    collect: async () => ({ complete: false, count: 1, collected: 1 }),
  };
  let panel;
  const ctx = {
    node,
    button,
    createDrawer() {
      f.container.replaceChildren();
      panel = { body: f.container };
      return panel;
    },
    isCurrent: (current) => current === panel,
    begin: () => new f.window.AbortController(),
    route: () => '/@sample.creator',
    author: () => author,
    snapshot: () => ({
      users: [user],
      comments: [{ id: 'comment1', text: 'jajaja', author: user }],
    }),
    sync: async () => {},
    rescan() {},
    items: () => [],
    send: async (request) => {
      requests.push(request);
      statuses.push(f.container.querySelector('[role=status]').textContent);
      return request.type === 'PAGE_RESEARCH_REGIONS' ? { ok: true, users: [user] } : { ok: true };
    },
    refresh: async () => {},
    openJobs() {},
    finish() {},
    abort() {},
  };
  f.ui.open(ctx, 'account');
  [...f.container.querySelectorAll('button')]
    .find((value) => value.textContent === '互动分析')
    .click();
  assert.match(f.container.querySelector('.intro').textContent, /用户公开地区、作品参考地区/);
  f.ui.open(ctx, 'item', ['work1']);
  [...f.container.querySelectorAll('button')]
    .find((value) => value.textContent === '互动分析')
    .click();
  assert.match(f.container.querySelector('.intro').textContent, /公开地区与作品参考地区/);
  [...f.container.querySelectorAll('button')]
    .find((value) => value.textContent === '开始互动分析')
    .click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(statuses.some((value) => value === '补查用户公开资料与作品地区 1/1…'));
  assert.equal(requests.filter((value) => value.type === 'PAGE_RESEARCH_START').length, 1);
});

test('unavailable collection stops before region lookup or job start even if the page already holds comments', async (t) => {
  const f = fixture(t),
    requests = [];
  function node(tag, text, attributes = {}) {
    const value = f.document.createElement(tag);
    if (text !== undefined) value.textContent = text;
    for (const [name, attribute] of Object.entries(attributes)) value.setAttribute(name, attribute);
    return value;
  }
  const button = (label, action) => {
    const value = node('button', label);
    value.addEventListener('click', action);
    return value;
  };
  const user = { id: '1', handle: 'sample.user', region: null };
  f.window.CanzhaoCollection = {
    collect: async () => ({
      status: 'unavailable',
      complete: false,
      count: 0,
      reason: '当前页面已有采集任务，请先停止或等待它完成。',
    }),
  };
  let panel;
  const ctx = {
    node,
    button,
    createDrawer() {
      f.container.replaceChildren();
      panel = { body: f.container };
      return panel;
    },
    isCurrent: (current) => current === panel,
    begin: () => new f.window.AbortController(),
    route: () => '/@sample.creator/video/work1',
    author: () => ({ uniqueId: 'sample.creator' }),
    snapshot: () => ({
      users: [user],
      comments: [{ id: 'comment1', text: 'jajaja', author: user }],
    }),
    sync: async () => {},
    rescan() {},
    items: () => [],
    send: async (request) => {
      requests.push(request);
      return { ok: true };
    },
    refresh: async () => {},
    openJobs() {},
    finish() {},
    abort() {},
  };
  f.ui.open(ctx, 'item', ['work1']);
  [...f.container.querySelectorAll('button')]
    .find((value) => value.textContent === '互动分析')
    .click();
  [...f.container.querySelectorAll('button')]
    .find((value) => value.textContent === '开始互动分析')
    .click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(requests.length, 0);
  assert.match(f.container.querySelector('[role=status]').textContent, /已有采集任务/);
});

test('offline bridge stops analysis before any collection starts', async (t) => {
  const f = fixture(t);
  let collected = 0;
  function node(tag, text, attributes = {}) {
    const value = f.document.createElement(tag);
    if (text !== undefined) value.textContent = text;
    for (const [name, attribute] of Object.entries(attributes)) value.setAttribute(name, attribute);
    return value;
  }
  const button = (label, action) => {
    const value = node('button', label);
    value.addEventListener('click', action);
    return value;
  };
  f.window.CanzhaoCollection = {
    collect: async () => {
      collected++;
      return { complete: true, count: 1 };
    },
  };
  let panel;
  const ctx = {
    node,
    button,
    createDrawer() {
      f.container.replaceChildren();
      panel = { body: f.container };
      return panel;
    },
    isCurrent: (current) => current === panel,
    begin: () => new f.window.AbortController(),
    route: () => '/@sample.creator',
    author: () => ({ uniqueId: 'sample.creator' }),
    bridgeReady: async () => false,
    snapshot: () => ({}),
    sync: async () => {},
    rescan() {},
    items: () => [],
    send: async () => ({ ok: true }),
    refresh: async () => {},
    openJobs() {},
    finish() {},
    abort() {},
  };
  f.ui.open(ctx, 'account');
  [...f.container.querySelectorAll('button')]
    .find((value) => /^开始/.test(value.textContent))
    .click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(collected, 0);
  assert.match(f.container.querySelector('[role=status]').textContent, /本地服务未启动/);
});
