(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CanzhaoCardLayout = api;
})(typeof globalThis === 'object' ? globalThis : null, function () {
  'use strict';
  const ROW_TOLERANCE = 3;
  const number = (value) => Number.parseFloat(value) || 0;
  const readStyle = (node, key) => ({
    value: node.style.getPropertyValue(key),
    priority: node.style.getPropertyPriority(key),
  });
  function writeStyle(node, key, value, priority = '') {
    if (
      node.style.getPropertyValue(key) === value &&
      node.style.getPropertyPriority(key) === priority
    )
      return;
    if (value) node.style.setProperty(key, value, priority);
    else node.style.removeProperty(key);
  }
  function create(win) {
    if (!win?.document) throw TypeError('A browser window is required');
    const states = new Map(),
      observedSizes = new Map();
    let active = false,
      frame = null,
      resizeObserver = null,
      mutationObserver = null;
    const size = (node) => {
      const rect = node.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    };
    const sizeChanged = (a, b) =>
      !a || Math.abs(a.width - b.width) > 0.5 || Math.abs(a.height - b.height) > 0.5;
    function restore(state) {
      writeStyle(state.caption, 'min-height', state.minHeight.value, state.minHeight.priority);
      writeStyle(state.caption, 'display', state.display.value, state.display.priority);
    }
    function schedule() {
      if (active && frame === null) frame = win.requestAnimationFrame(layout);
    }
    function start() {
      if (active) return;
      active = true;
      win.addEventListener('resize', schedule);
      win.document.fonts?.addEventListener?.('loadingdone', schedule);
      if (win.ResizeObserver)
        resizeObserver = new win.ResizeObserver((entries) => {
          let changed = false;
          for (const entry of entries) {
            const current = size(entry.target);
            if (sizeChanged(observedSizes.get(entry.target), current)) {
              observedSizes.set(entry.target, current);
              changed = true;
            }
          }
          if (changed) schedule();
        });
      if (win.MutationObserver) mutationObserver = new win.MutationObserver(schedule);
    }
    function observe() {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      observedSizes.clear();
      const grids = new Set(),
        elements = new Set();
      for (const state of states.values()) {
        grids.add(state.grid);
        elements.add(state.element);
        // Own min-height/display writes are intentionally not observed.
        mutationObserver?.observe(state.caption, {
          childList: true,
          characterData: true,
          subtree: true,
        });
      }
      for (const grid of grids)
        mutationObserver?.observe(grid, {
          childList: true,
          attributes: true,
          attributeFilter: ['class', 'style', 'hidden'],
        });
      for (const element of elements)
        mutationObserver?.observe(element, {
          childList: true,
          attributes: true,
          attributeFilter: ['class', 'style', 'hidden', 'aria-hidden'],
        });
      for (const node of new Set([...grids, ...elements])) {
        resizeObserver?.observe(node);
        observedSizes.set(node, size(node));
      }
    }
    function visible(state) {
      const { element, grid, caption } = state;
      if (
        !element.isConnected ||
        !grid.isConnected ||
        !caption.isConnected ||
        !grid.contains(element)
      )
        return false;
      if (element.closest('[hidden],[aria-hidden="true"]') || !element.getClientRects().length)
        return false;
      return element.getBoundingClientRect().width > 0;
    }
    function layout() {
      frame = null;
      if (!active) return;
      const current = [];
      // Restore natural heights before measuring any row. This lets rows shrink
      // after a title, filter or width change instead of retaining stale maxima.
      for (const state of states.values()) {
        restore(state);
        if (!visible(state)) continue;
        if (
          !state.caption.textContent.trim() &&
          win.getComputedStyle(state.caption).display === 'none'
        )
          writeStyle(state.caption, 'display', 'block');
        current.push(state);
      }
      const groups = new Map();
      for (const state of current) {
        const rect = state.element.getBoundingClientRect(),
          captionRect = state.caption.getBoundingClientRect(),
          css = win.getComputedStyle(state.caption);
        const extra =
          css.boxSizing === 'border-box'
            ? 0
            : number(css.paddingTop) +
              number(css.paddingBottom) +
              number(css.borderTopWidth) +
              number(css.borderBottomWidth);
        const measured = {
          ...state,
          top: rect.top,
          left: rect.left,
          captionTop: captionRect.top,
          naturalBottom: captionRect.bottom,
          extra,
        };
        if (!groups.has(state.grid)) groups.set(state.grid, []);
        groups.get(state.grid).push(measured);
      }
      for (const entries of groups.values()) {
        entries.sort((a, b) => a.top - b.top || a.left - b.left);
        const rows = [];
        for (const entry of entries) {
          let row = rows.at(-1);
          if (!row || Math.abs(entry.top - row.top) > ROW_TOLERANCE) {
            row = { top: entry.top, entries: [], bottom: -Infinity };
            rows.push(row);
          }
          row.entries.push(entry);
          row.bottom = Math.max(row.bottom, entry.naturalBottom);
        }
        for (const row of rows)
          for (const entry of row.entries) {
            // Native covers or native captions can shift our caption's starting
            // position. Align its bottom edge, not merely the text-box height.
            const minimum = Math.max(0, row.bottom - entry.captionTop - entry.extra);
            writeStyle(
              entry.caption,
              'min-height',
              `${Math.ceil(minimum * 100) / 100}px`,
              entry.minHeight.priority,
            );
          }
      }
      // Record final sizes, not the intermediate natural-height pass. The
      // resulting ResizeObserver notification must not start another layout.
      for (const node of observedSizes.keys()) observedSizes.set(node, size(node));
    }
    function update(entries = []) {
      const next = new Map();
      for (const entry of Array.isArray(entries) ? entries : []) {
        if (
          !entry?.element?.style ||
          !entry.grid?.contains ||
          !entry.caption?.style ||
          next.has(entry.caption)
        )
          continue;
        const old = states.get(entry.caption);
        next.set(entry.caption, {
          ...entry,
          minHeight: old?.minHeight || readStyle(entry.caption, 'min-height'),
          display: old?.display || readStyle(entry.caption, 'display'),
        });
      }
      for (const [caption, state] of states) if (!next.has(caption)) restore(state);
      states.clear();
      for (const [caption, state] of next) states.set(caption, state);
      start();
      observe();
      schedule();
    }
    function disconnect() {
      active = false;
      if (frame !== null) win.cancelAnimationFrame(frame);
      frame = null;
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      resizeObserver = mutationObserver = null;
      win.removeEventListener('resize', schedule);
      win.document.fonts?.removeEventListener?.('loadingdone', schedule);
      for (const state of states.values()) restore(state);
      states.clear();
      observedSizes.clear();
    }
    return { update, disconnect };
  }
  return { create };
});
