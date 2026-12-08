'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { create } = require('../extension/card-layout.js');

function fixture() {
  const dom = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
  const win = dom.window,
    doc = win.document,
    frames = new Map(),
    observers = [];
  let frameId = 0,
    executed = 0;
  win.requestAnimationFrame = (fn) => {
    const id = ++frameId;
    frames.set(id, fn);
    return id;
  };
  win.cancelAnimationFrame = (id) => frames.delete(id);
  win.ResizeObserver = class {
    constructor(callback) {
      this.callback = callback;
      this.targets = new Set();
      observers.push(this);
    }
    observe(target) {
      this.targets.add(target);
    }
    disconnect() {
      this.targets.clear();
    }
  };
  const metadata = new Map();
  const nativeStyle = win.getComputedStyle.bind(win);
  win.getComputedStyle = (node) => {
    const meta = metadata.get(node);
    if (!meta?.caption) return nativeStyle(node);
    return {
      display: node.style.display || (!node.textContent.trim() ? 'none' : 'block'),
      boxSizing: meta.boxSizing || 'content-box',
      paddingTop: `${meta.paddingTop || 0}px`,
      paddingBottom: `${meta.paddingBottom || 0}px`,
      borderTopWidth: `${meta.borderTop || 0}px`,
      borderBottomWidth: `${meta.borderBottom || 0}px`,
    };
  };
  const rect = (top, left, width, height) => ({
    top,
    left,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
  });
  const hidden = (node) => !!node.closest('[hidden],[aria-hidden="true"],[style*="display: none"]');
  function grid(name = 'grid') {
    const node = doc.createElement('div');
    node.dataset.grid = name;
    doc.body.append(node);
    node.getBoundingClientRect = () => {
      const rows = [...node.children].map((child) => child.getBoundingClientRect());
      return rect(0, 0, 600, Math.max(1, ...rows.map((row) => row.bottom)));
    };
    return node;
  }
  function card(
    grid,
    {
      top = 100,
      left = 0,
      height = 20,
      text = 'A title',
      width = 190,
      captionOffset = 200,
      minHeight = '',
      display = '',
      boxSizing = 'content-box',
      paddingTop = 0,
      paddingBottom = 0,
      borderTop = 0,
      borderBottom = 0,
    } = {},
  ) {
    const element = doc.createElement('article'),
      host = doc.createElement('div');
    grid.append(element);
    element.append(host);
    const shadow = host.attachShadow({ mode: 'closed' }),
      caption = doc.createElement('p');
    shadow.append(caption);
    caption.textContent = text;
    caption.style.minHeight = minHeight;
    caption.style.display = display;
    const meta = {
      caption: true,
      top,
      left,
      width,
      height,
      captionOffset,
      boxSizing,
      paddingTop,
      paddingBottom,
      borderTop,
      borderBottom,
    };
    metadata.set(caption, meta);
    caption.getBoundingClientRect = () => {
      const css = win.getComputedStyle(caption),
        extra = paddingTop + paddingBottom + borderTop + borderBottom;
      const natural = typeof meta.height === 'function' ? meta.height() : meta.height;
      const min = Number.parseFloat(caption.style.minHeight) || 0;
      const measured = Math.max(natural, boxSizing === 'border-box' ? min : min + extra);
      return rect(
        meta.top + meta.captionOffset,
        meta.left,
        meta.width,
        css.display === 'none' ? 0 : measured,
      );
    };
    element.getBoundingClientRect = () =>
      rect(
        meta.top,
        meta.left,
        hidden(element) ? 0 : meta.width,
        hidden(element) ? 0 : meta.captionOffset + caption.getBoundingClientRect().height + 30,
      );
    element.getClientRects = () => (hidden(element) ? [] : [element.getBoundingClientRect()]);
    return { element, grid, caption, meta };
  }
  async function flush(limit = 8) {
    for (let cycle = 0; cycle < limit; cycle++) {
      await new Promise((resolve) => setImmediate(resolve));
      if (!frames.size) return;
      const batch = [...frames.values()];
      frames.clear();
      for (const fn of batch) {
        executed++;
        fn();
      }
    }
    throw Error('layout frame loop did not settle');
  }
  const layout = create(win);
  return {
    win,
    doc,
    layout,
    grid,
    card,
    flush,
    pending: () => frames.size,
    executed: () => executed,
    resize: () => {
      for (const observer of observers)
        if (observer.targets.size)
          observer.callback([...observer.targets].map((target) => ({ target })));
    },
    close: () => {
      layout.disconnect();
      dom.window.close();
    },
  };
}

test('card layout aligns captions within each visible row and grid without clamping text', async (t) => {
  const f = fixture();
  t.after(f.close);
  const a = f.grid('a'),
    b = f.grid('b');
  const entries = [
    f.card(a, { height: 20, text: 'Short' }),
    f.card(a, { top: 102, left: 200, height: 80, text: 'A long title\n'.repeat(40) }),
    f.card(a, { top: 100, left: 400, height: 0, text: '' }),
    f.card(a, { top: 430, height: 30 }),
    f.card(a, { top: 431, left: 200, height: 40 }),
    f.card(b, { height: 120 }),
  ];
  const original = entries[1].caption.textContent;
  f.layout.update(entries);
  await f.flush();
  assert.deepEqual(
    entries.map((entry) => entry.caption.style.minHeight),
    ['82px', '80px', '82px', '41px', '40px', '120px'],
  );
  assert.equal(entries[2].caption.style.display, 'block');
  assert.equal(entries[1].caption.textContent, original);
  for (const entry of entries) {
    assert.equal(entry.caption.style.height, '');
    assert.equal(entry.caption.style.maxHeight, '');
    assert.equal(entry.caption.style.overflow, '');
    assert.equal(entry.caption.style.webkitLineClamp, '');
  }
});

test('same-row captions with different native media or title offsets align their bottom edges', async (t) => {
  const f = fixture();
  t.after(f.close);
  const grid = f.grid();
  const a = f.card(grid, { height: 20, captionOffset: 200 }),
    b = f.card(grid, { left: 200, height: 80, captionOffset: 180 }),
    empty = f.card(grid, { left: 400, height: 0, text: '', captionOffset: 240 });
  f.layout.update([a, b, empty]);
  await f.flush();
  assert.deepEqual(
    [a, b, empty].map((entry) => entry.caption.style.minHeight),
    ['60px', '80px', '20px'],
  );
  assert.deepEqual(
    [a, b, empty].map((entry) => entry.caption.getBoundingClientRect().bottom),
    [360, 360, 360],
  );
  a.meta.captionOffset = 270;
  f.resize();
  await f.flush();
  assert.deepEqual(
    [a, b, empty].map((entry) => entry.caption.getBoundingClientRect().bottom),
    [390, 390, 390],
  );
});

test('hidden long captions cannot increase a visible row and return when shown', async (t) => {
  const f = fixture();
  t.after(f.close);
  const grid = f.grid();
  const short = f.card(grid, { height: 25 }),
    long = f.card(grid, { left: 200, height: 100 });
  f.layout.update([short, long]);
  await f.flush();
  assert.equal(short.caption.style.minHeight, '100px');
  long.element.hidden = true;
  await f.flush();
  assert.equal(short.caption.style.minHeight, '25px');
  assert.equal(long.caption.style.minHeight, '');
  long.element.hidden = false;
  await f.flush();
  assert.equal(short.caption.style.minHeight, '100px');
  long.element.style.display = 'none';
  await f.flush();
  assert.equal(short.caption.style.minHeight, '25px');
});

test('sort and filter updates regroup by visual top instead of DOM order', async (t) => {
  const f = fixture();
  t.after(f.close);
  const grid = f.grid();
  const entries = [
    f.card(grid, { height: 20 }),
    f.card(grid, { left: 200, height: 80 }),
    f.card(grid, { top: 430, height: 35 }),
    f.card(grid, { top: 430, left: 200, height: 50 }),
  ];
  f.layout.update(entries);
  await f.flush();
  entries[1].meta.top = 430;
  entries[2].meta.top = 100;
  f.layout.update(entries);
  await f.flush();
  assert.deepEqual(
    entries.map((entry) => entry.caption.style.minHeight),
    ['35px', '80px', '35px', '80px'],
  );
  entries[2].element.style.display = 'none';
  entries[3].meta.top = 100;
  f.layout.update(entries);
  await f.flush();
  assert.deepEqual(
    entries.map((entry) => entry.caption.style.minHeight),
    ['50px', '80px', '', '50px'],
  );
});

test('caption text mutations grow and shrink natural row heights', async (t) => {
  const f = fixture();
  t.after(f.close);
  const grid = f.grid();
  const a = f.card(grid, { height: 20 }),
    b = f.card(grid, { left: 200, height: 80 });
  f.layout.update([a, b]);
  await f.flush();
  assert.equal(a.caption.style.minHeight, '80px');
  b.meta.height = 120;
  b.caption.firstChild.data = 'Now a much longer original title';
  await f.flush();
  assert.equal(a.caption.style.minHeight, '120px');
  b.meta.height = 10;
  b.caption.textContent = 'Short again';
  await f.flush();
  assert.equal(a.caption.style.minHeight, '20px');
  assert.equal(b.caption.style.minHeight, '20px');
});

test('width observation and window resize recompute row heights and row membership', async (t) => {
  const f = fixture();
  t.after(f.close);
  const grid = f.grid();
  const a = f.card(grid, { height: 20 }),
    b = f.card(grid, { left: 200, height: 60 });
  b.meta.height = () => (b.meta.width < 150 ? 100 : 60);
  f.layout.update([a, b]);
  await f.flush();
  assert.equal(a.caption.style.minHeight, '60px');
  b.meta.width = 100;
  f.resize();
  await f.flush();
  assert.equal(a.caption.style.minHeight, '100px');
  b.meta.width = 200;
  f.resize();
  await f.flush();
  assert.equal(a.caption.style.minHeight, '60px');
  b.meta.top = 430;
  f.win.dispatchEvent(new f.win.Event('resize'));
  await f.flush();
  assert.equal(a.caption.style.minHeight, '20px');
  assert.equal(b.caption.style.minHeight, '60px');
});

test('added and removed cards restore old caption styles and do not retain stale row maxima', async (t) => {
  const f = fixture();
  t.after(f.close);
  const grid = f.grid();
  const a = f.card(grid, { height: 20 }),
    b = f.card(grid, { left: 200, height: 80, minHeight: '7px', display: 'inline-block' });
  b.caption.style.setProperty('min-height', '7px', 'important');
  f.layout.update([a, b]);
  await f.flush();
  assert.equal(a.caption.style.minHeight, '80px');
  b.element.remove();
  await f.flush();
  assert.equal(a.caption.style.minHeight, '20px');
  assert.equal(b.caption.style.minHeight, '7px');
  assert.equal(b.caption.style.getPropertyPriority('min-height'), 'important');
  assert.equal(b.caption.style.display, 'inline-block');
  const c = f.card(grid, { left: 200, height: 55 });
  f.layout.update([a, c]);
  await f.flush();
  assert.equal(a.caption.style.minHeight, '55px');
  f.layout.update([a]);
  await f.flush();
  assert.equal(c.caption.style.minHeight, '');
  assert.equal(a.caption.style.minHeight, '20px');
});

test('border-box and content-box captions align their outer heights', async (t) => {
  const f = fixture();
  t.after(f.close);
  const grid = f.grid();
  const a = f.card(grid, {
      height: 20,
      paddingTop: 2,
      paddingBottom: 3,
      borderTop: 1,
      borderBottom: 1,
    }),
    b = f.card(grid, {
      left: 200,
      height: 60,
      boxSizing: 'border-box',
      paddingTop: 4,
      paddingBottom: 4,
    });
  f.layout.update([a, b]);
  await f.flush();
  assert.equal(a.caption.style.minHeight, '53px');
  assert.equal(b.caption.style.minHeight, '60px');
  assert.equal(a.caption.getBoundingClientRect().height, b.caption.getBoundingClientRect().height);
});

test('repeated update calls and own observer notifications settle without a resize or mutation loop', async (t) => {
  const f = fixture();
  t.after(f.close);
  const grid = f.grid();
  const entries = [f.card(grid, { height: 20 }), f.card(grid, { left: 200, height: 90 })];
  f.layout.update(entries);
  f.layout.update(entries);
  f.layout.update(entries);
  assert.equal(f.pending(), 1);
  await f.flush();
  assert.equal(f.executed(), 1);
  for (let index = 0; index < 5; index++) {
    f.resize();
    await f.flush();
  }
  assert.equal(f.pending(), 0);
  assert.equal(f.executed(), 1);
  entries[1].caption.textContent = 'Changed';
  entries[1].meta.height = 110;
  await f.flush();
  assert.equal(f.executed(), 2);
  f.resize();
  await f.flush();
  assert.equal(f.executed(), 2);
});

test('disconnect restores original properties, cancels frames and permits clean reuse', async (t) => {
  const f = fixture();
  t.after(f.close);
  const grid = f.grid();
  const a = f.card(grid, { height: 60 }),
    empty = f.card(grid, { left: 200, height: 0, text: '', display: 'none', minHeight: '4px' });
  f.layout.update([a, empty]);
  await f.flush();
  assert.equal(empty.caption.style.display, 'block');
  f.layout.update([a, empty]);
  assert.equal(f.pending(), 1);
  f.layout.disconnect();
  assert.equal(f.pending(), 0);
  assert.equal(a.caption.style.minHeight, '');
  assert.equal(empty.caption.style.minHeight, '4px');
  assert.equal(empty.caption.style.display, 'none');
  f.win.dispatchEvent(new f.win.Event('resize'));
  f.resize();
  await f.flush();
  assert.equal(f.pending(), 0);
  f.layout.update([a, empty]);
  await f.flush();
  assert.equal(empty.caption.style.minHeight, '60px');
});
