/* Switch the native TikTok theme; custom properties only style our own UI. */
(() => {
  'use strict';
  // TikTok's own dark greys; saved/primary use TikTok red.
  const DARK = {
    surface: '#181818',
    raised: '#252525',
    text: '#f1f1f2',
    muted: '#8f8f93',
    border: '#2f2f2f',
    hover: '#2a2a2a',
    accent: '#ff3b5c',
    warning: '#f5b544',
    danger: '#ff6b6b',
    pop: '#252525',
  };
  function create(win, { onChange = () => {}, timeoutMs = 4500 } = {}) {
    const doc = win.document,
      saved = new Map();
    let current = null,
      pending = null,
      stopped = false;
    const popup = () => doc.querySelector('[data-e2e="see-more-popup"]');
    const nativeMore = () => doc.querySelector('[data-e2e="nav-more-menu"]');
    function read() {
      for (const node of [doc.body, doc.documentElement]) {
        if (!node) continue;
        const color = win.getComputedStyle(node).backgroundColor;
        const values = color.match(/[\d.]+/g)?.map(Number);
        if (!values || values.length < 3 || (values.length > 3 && values[3] === 0)) continue;
        return values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722 < 128
          ? 'dark'
          : 'light';
      }
      // Some page variants expose a TUX root instead of an opaque body background.
      const provider = doc.querySelector(
        '[data-testid="tux-config-provider"][data-tux-color-scheme]',
      );
      const value = provider?.getAttribute('data-tux-color-scheme');
      if (value === 'light' || value === 'dark') return value;
      return current || 'light';
    }
    function sync() {
      if (stopped || !doc.documentElement) return;
      const mode = read(),
        style = doc.documentElement.style;
      for (const [key, value] of Object.entries(DARK)) {
        const name = `--canzhao-${key}`;
        if (!saved.has(name))
          saved.set(name, {
            value: style.getPropertyValue(name),
            priority: style.getPropertyPriority(name),
          });
        const original = saved.get(name),
          target = mode === 'dark' ? value : original.value;
        if (style.getPropertyValue(name) !== target) {
          if (target) style.setProperty(name, target, mode === 'dark' ? '' : original.priority);
          else style.removeProperty(name);
        }
      }
      // Fades over native cards blend into the page itself, not a plugin panel.
      const page = [doc.body, doc.documentElement]
        .map((node) => node && win.getComputedStyle(node).backgroundColor)
        .find((color) => color && !/^(transparent|rgba\([^)]*,\s*0\))$/.test(color));
      if (page && style.getPropertyValue('--canzhao-page') !== page)
        style.setProperty('--canzhao-page', page);
      if (current !== mode) {
        current = mode;
        onChange(mode);
      }
    }
    const delay = () => new Promise((resolve) => win.setTimeout(resolve, 70));
    async function until(check) {
      const start = Date.now();
      while (!stopped) {
        const result = check();
        if (result) return result;
        if (Date.now() - start >= timeoutMs) break;
        await delay();
      }
      throw Error(
        stopped ? '主题切换已停止。' : 'TikTok 主题入口暂不可用，请等待页面加载完成后重试。',
      );
    }
    async function change(mode) {
      let opened = false,
        more = null;
      try {
        if (read() === mode) {
          sync();
          return mode;
        }
        more = await until(nativeMore);
        if (!popup()) {
          more.click();
          opened = true;
        }
        const choices = await until(() => {
          const items = popup()?.querySelectorAll(
            '[data-testid="tux-segmented-control"] [data-testid="tux-segment-item"]',
          );
          return items?.length === 3 ? items : null;
        });
        choices[mode === 'dark' ? 1 : 2].click();
        await until(() => read() === mode);
        sync();
        return mode;
      } finally {
        // Only close a menu that this operation opened, using its own toggle.
        if (
          opened &&
          more?.isConnected &&
          (more.getAttribute('aria-pressed') === 'true' || popup())
        )
          more.click();
      }
    }
    function set(mode) {
      if (mode !== 'light' && mode !== 'dark') return Promise.reject(Error('无效的主题模式。'));
      if (stopped) return Promise.reject(Error('主题切换已停止。'));
      if (pending) return pending;
      pending = change(mode).finally(() => {
        pending = null;
      });
      return pending;
    }
    // Native changes may arrive through Emotion styles, system mode, or a route update.
    // A small independent check avoids observing TikTok's constantly changing video DOM.
    const timer = win.setInterval(sync, 1000);
    doc.addEventListener('DOMContentLoaded', sync);
    doc.addEventListener('visibilitychange', sync);
    win.addEventListener('focus', sync);
    sync();
    return {
      read,
      set,
      disconnect() {
        stopped = true;
        win.clearInterval(timer);
        doc.removeEventListener('DOMContentLoaded', sync);
        doc.removeEventListener('visibilitychange', sync);
        win.removeEventListener('focus', sync);
        const style = doc.documentElement?.style;
        if (style)
          for (const [name, original] of saved) {
            if (original.value) style.setProperty(name, original.value, original.priority);
            else style.removeProperty(name);
          }
      },
    };
  }
  globalThis.CanzhaoTheme = { create };
})();
