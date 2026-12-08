'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const VARIABLE_NAMES = ['--canzhao-surface', '--canzhao-text', '--canzhao-border'];
async function settle() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setTimeout(resolve, 25));
}
function fixture({
  mode = 'light',
  provider = false,
  preopened = false,
  changeWorks = true,
  applyDelay = 0,
  role = 'button',
  timeoutMs = 90,
  beforeCreate,
} = {}) {
  const dom = new JSDOM(
    `<!doctype html><html><body><div data-testid="tux-config-provider"><main>Native TikTok content</main></div><button data-e2e="nav-more-menu">More</button><div data-e2e="see-more-popup" hidden><div data-testid="tux-segmented-control">${['auto', 'dark', 'light'].map((value) => `<button data-testid="tux-segment-item" role="${role}" data-mode="${value}">${value}</button>`).join('')}</div></div></body></html>`,
    {
      url: 'https://www.tiktok.com/@synthetic.creator',
      runScripts: 'outside-only',
      pretendToBeVisual: true,
    },
  );
  const win = dom.window,
    doc = win.document,
    popup = doc.querySelector('[data-e2e="see-more-popup"]'),
    opener = doc.querySelector('[data-e2e="nav-more-menu"]'),
    nativeProvider = doc.querySelector('[data-testid="tux-config-provider"]');
  const timers = new Set(),
    changes = [],
    calls = { open: 0, close: 0, option: [] };
  win.matchMedia = () => ({
    matches: false,
    media: '(prefers-color-scheme: dark)',
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  });
  win.HTMLElement.prototype.getClientRects = function () {
    return this.isConnected &&
      !this.closest('[hidden],[aria-hidden="true"],[style*="display: none"]')
      ? [{ x: 0, y: 0, top: 0, left: 0, width: 300, height: 40, bottom: 40, right: 300 }]
      : [];
  };
  win.HTMLElement.prototype.getBoundingClientRect = function () {
    return (
      this.getClientRects()[0] || {
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        width: 0,
        height: 0,
        bottom: 0,
        right: 0,
      }
    );
  };
  function applyNative(next) {
    doc.body.style.backgroundColor = next === 'dark' ? 'rgb(18, 18, 18)' : 'rgb(255, 255, 255)';
    doc.body.style.color = next === 'dark' ? 'rgb(245, 245, 245)' : 'rgb(22, 22, 22)';
    if (provider) nativeProvider.setAttribute('data-tux-color-scheme', next);
    win.dispatchEvent(new win.Event('focus'));
  }
  function closeNative() {
    if (popup.isConnected) {
      popup.hidden = true;
      popup.remove();
      opener.setAttribute('aria-pressed', 'false');
      calls.close++;
    }
  }
  applyNative(mode);
  popup.hidden = !preopened;
  opener.setAttribute('aria-pressed', String(preopened));
  if (!preopened) popup.remove();
  opener.addEventListener('click', () => {
    if (!popup.isConnected) {
      doc.body.append(popup);
      popup.hidden = false;
      opener.setAttribute('aria-pressed', 'true');
      calls.open++;
    } else closeNative();
  });
  doc.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeNative();
  });
  for (const option of popup.querySelectorAll('[data-testid="tux-segment-item"]'))
    option.addEventListener('click', () => {
      calls.option.push(option.dataset.mode);
      if (!changeWorks) return;
      const desired = option.dataset.mode === 'auto' ? 'light' : option.dataset.mode;
      if (applyDelay) {
        const timer = setTimeout(() => {
          timers.delete(timer);
          applyNative(desired);
        }, applyDelay);
        timers.add(timer);
      } else applyNative(desired);
    });
  beforeCreate?.({ win, doc, popup, opener, nativeProvider });
  win.eval(fs.readFileSync(path.join(__dirname, '../extension/theme.js'), 'utf8'));
  const theme = win.CanzhaoTheme.create(win, {
    onChange: (value) => changes.push(value),
    timeoutMs,
  });
  return {
    win,
    doc,
    popup,
    opener,
    nativeProvider,
    theme,
    changes,
    calls,
    applyNative,
    variable: (name) => doc.documentElement.style.getPropertyValue(name),
    close: () => {
      theme.disconnect();
      for (const timer of timers) clearTimeout(timer);
      dom.window.close();
    },
  };
}

test('theme switches native light to dark and back, confirming the page before updating extension colors', async (t) => {
  const f = fixture();
  t.after(f.close);
  assert.equal(f.theme.read(), 'light');
  assert.ok(VARIABLE_NAMES.every((name) => !f.variable(name)));
  assert.equal(await f.theme.set('dark'), 'dark');
  await settle();
  assert.equal(f.theme.read(), 'dark');
  assert.equal(f.doc.body.style.backgroundColor, 'rgb(18, 18, 18)');
  assert.ok(VARIABLE_NAMES.every((name) => f.variable(name)));
  assert.deepEqual(f.calls.option, ['dark']);
  assert.equal(f.calls.open, 1);
  assert.equal(f.popup.hidden, true);
  assert.equal(await f.theme.set('light'), 'light');
  await settle();
  assert.equal(f.theme.read(), 'light');
  assert.equal(f.doc.body.style.backgroundColor, 'rgb(255, 255, 255)');
  assert.ok(VARIABLE_NAMES.every((name) => !f.variable(name)));
  assert.deepEqual(f.calls.option, ['dark', 'light']);
  assert.equal(f.calls.open, 2);
  assert.equal(f.popup.hidden, true);
  assert.ok(f.changes.includes('dark'));
  assert.equal(f.changes.at(-1), 'light');
});

test('theme initially detects a native dark background and follows external background changes', async (t) => {
  const f = fixture({ mode: 'dark' });
  t.after(f.close);
  await settle();
  assert.equal(f.theme.read(), 'dark');
  assert.ok(f.variable('--canzhao-surface'));
  assert.equal(f.calls.open, 0);
  f.applyNative('light');
  await settle();
  assert.equal(f.theme.read(), 'light');
  assert.equal(f.variable('--canzhao-surface'), '');
  assert.equal(f.changes.at(-1), 'light');
  f.applyNative('dark');
  await settle();
  assert.equal(f.theme.read(), 'dark');
  assert.ok(f.variable('--canzhao-surface'));
  assert.equal(f.changes.at(-1), 'dark');
  assert.deepEqual(f.calls.option, []);
  assert.equal(f.calls.open, 0);
});

test('a local dark provider does not override an opaque light native page background', async (t) => {
  const f = fixture({
    provider: true,
    beforeCreate: ({ nativeProvider }) =>
      nativeProvider.setAttribute('data-tux-color-scheme', 'dark'),
  });
  t.after(f.close);
  await settle();
  assert.equal(f.doc.body.style.backgroundColor, 'rgb(255, 255, 255)');
  assert.equal(f.theme.read(), 'light');
  assert.equal(f.variable('--canzhao-surface'), '');
  f.nativeProvider.setAttribute('data-tux-color-scheme', 'light');
  f.win.dispatchEvent(new f.win.Event('focus'));
  await settle();
  assert.equal(f.theme.read(), 'light');
  assert.equal(f.variable('--canzhao-surface'), '');
  assert.equal(f.changes.at(-1), 'light');
});

test('native provider theme supplies the fallback when body and html are transparent', async (t) => {
  const f = fixture({
    provider: true,
    beforeCreate: ({ doc, nativeProvider }) => {
      doc.body.style.backgroundColor = 'transparent';
      doc.documentElement.style.backgroundColor = 'transparent';
      nativeProvider.setAttribute('data-tux-color-scheme', 'dark');
    },
  });
  t.after(f.close);
  await settle();
  assert.equal(f.theme.read(), 'dark');
  assert.ok(f.variable('--canzhao-surface'));
  f.nativeProvider.setAttribute('data-tux-color-scheme', 'light');
  f.win.dispatchEvent(new f.win.Event('focus'));
  await settle();
  assert.equal(f.theme.read(), 'light');
  assert.equal(f.variable('--canzhao-surface'), '');
  assert.equal(f.changes.at(-1), 'light');
});

test('transparent body falls back to the native html background', async (t) => {
  const f = fixture({
    beforeCreate: ({ doc }) => {
      doc.body.style.backgroundColor = 'transparent';
      doc.documentElement.style.backgroundColor = 'rgb(14, 14, 14)';
    },
  });
  t.after(f.close);
  await settle();
  assert.equal(f.theme.read(), 'dark');
  assert.ok(f.variable('--canzhao-surface'));
  f.doc.documentElement.style.backgroundColor = 'rgb(255, 255, 255)';
  f.win.dispatchEvent(new f.win.Event('focus'));
  await settle();
  assert.equal(f.theme.read(), 'light');
  assert.equal(f.variable('--canzhao-surface'), '');
});

test('an already-open native menu stays open after a successful theme change', async (t) => {
  const f = fixture({ preopened: true, role: 'radio' });
  t.after(f.close);
  assert.equal(await f.theme.set('dark'), 'dark');
  await settle();
  assert.equal(f.popup.hidden, false);
  assert.equal(f.calls.open, 0);
  assert.equal(f.calls.close, 0);
  assert.deepEqual(f.calls.option, ['dark']);
});

test('same pending theme requests are coalesced into one native menu interaction', async (t) => {
  const f = fixture({ applyDelay: 25, timeoutMs: 160 });
  t.after(f.close);
  const first = f.theme.set('dark'),
    second = f.theme.set('dark');
  assert.equal(first, second);
  assert.deepEqual(await Promise.all([first, second]), ['dark', 'dark']);
  await settle();
  assert.equal(f.calls.open, 1);
  assert.deepEqual(f.calls.option, ['dark']);
  assert.equal(f.calls.close, 1);
  assert.equal(f.popup.hidden, true);
});

test('a native setting failure rejects and never paints a false dark mode or changes native styles', async (t) => {
  const f = fixture({ changeWorks: false });
  t.after(f.close);
  const nativeBody = f.doc.body.getAttribute('style'),
    nativeProvider = f.nativeProvider.getAttribute('data-tux-color-scheme');
  await assert.rejects(f.theme.set('dark'));
  await settle();
  assert.equal(f.theme.read(), 'light');
  assert.ok(VARIABLE_NAMES.every((name) => !f.variable(name)));
  assert.equal(f.doc.body.getAttribute('style'), nativeBody);
  assert.equal(f.nativeProvider.getAttribute('data-tux-color-scheme'), nativeProvider);
  assert.equal(f.doc.documentElement.style.backgroundColor, '');
  assert.equal(f.doc.documentElement.style.color, '');
  assert.equal(f.changes.includes('dark'), false);
  assert.equal(f.popup.hidden, true);
  assert.equal(f.calls.open, 1);
});

test('failure preserves a menu that was already open and does not select unrelated buttons', async (t) => {
  const f = fixture({ preopened: true, changeWorks: false });
  t.after(f.close);
  const unrelated = f.doc.createElement('button');
  unrelated.textContent = 'Dark';
  let clicked = false;
  unrelated.addEventListener('click', () => {
    clicked = true;
  });
  f.doc.body.prepend(unrelated);
  await assert.rejects(f.theme.set('dark'));
  await settle();
  assert.equal(f.popup.hidden, false);
  assert.equal(f.calls.close, 0);
  assert.equal(clicked, false);
  assert.equal(f.theme.read(), 'light');
});

test('missing native theme controls rejects without changing the webpage or keeping its new menu open', async (t) => {
  const f = fixture({
    beforeCreate: ({ popup }) =>
      popup.querySelector('[data-testid="tux-segmented-control"]').remove(),
  });
  t.after(f.close);
  await assert.rejects(f.theme.set('dark'));
  await settle();
  assert.equal(f.theme.read(), 'light');
  assert.ok(VARIABLE_NAMES.every((name) => !f.variable(name)));
  assert.equal(f.popup.hidden, true);
  assert.deepEqual(f.calls.option, []);
});

test('disconnect restores previous extension variables and stops reacting without undoing the native theme', async (t) => {
  const f = fixture({
    beforeCreate: ({ doc }) =>
      doc.documentElement.style.setProperty('--canzhao-surface', 'papayawhip', 'important'),
  });
  t.after(f.close);
  // This JSDOM/cssstyle version drops priority on custom properties; compare
  // the value actually exposed by CSSOM rather than pretending it kept it.
  const originalPriority = f.doc.documentElement.style.getPropertyPriority('--canzhao-surface');
  assert.equal(f.variable('--canzhao-surface'), 'papayawhip');
  await f.theme.set('dark');
  await settle();
  assert.notEqual(f.variable('--canzhao-surface'), 'papayawhip');
  f.theme.disconnect();
  assert.equal(f.variable('--canzhao-surface'), 'papayawhip');
  assert.equal(
    f.doc.documentElement.style.getPropertyPriority('--canzhao-surface'),
    originalPriority,
  );
  assert.equal(f.variable('--canzhao-text'), '');
  assert.equal(f.variable('--canzhao-border'), '');
  assert.equal(f.doc.body.style.backgroundColor, 'rgb(18, 18, 18)');
  const changes = f.changes.length;
  f.applyNative('light');
  await settle();
  assert.equal(f.changes.length, changes);
  assert.equal(f.variable('--canzhao-surface'), 'papayawhip');
});
