(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CanzhaoSearchUsers = api;
})(typeof globalThis === 'object' ? globalThis : null, function () {
  'use strict';
  function followers(value) {
    if (typeof value === 'number')
      return Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER
        ? Math.round(value)
        : null;
    if (typeof value !== 'string') return null;
    const text = value.normalize('NFKC').trim();
    const number = '(\\d+(?:,\\d{3})*(?:\\.\\d+)?)\\s*([kmb万千亿]?)';
    const exact = new RegExp('^' + number + '$', 'i'),
      suffix = new RegExp('(?:^|\\s)' + number + '\\s*(?:followers?|粉丝)(?:$|\\s)', 'i'),
      prefix = new RegExp('^(?:followers?|粉丝)\\s*[:：]?\\s*' + number + '$', 'i');
    const match = exact.exec(text) || suffix.exec(text) || prefix.exec(text);
    if (!match) return null;
    const count =
      Number(match[1].replace(/,/g, '')) *
      ({ k: 1000, m: 1000000, b: 1000000000, 千: 1000, 万: 10000, 亿: 100000000 }[
        match[2].toLowerCase()
      ] || 1);
    return Number.isFinite(count) && count >= 0 && count <= Number.MAX_SAFE_INTEGER
      ? Math.round(count)
      : null;
  }
  function route(win) {
    try {
      const url = new URL(win.location.href),
        queries = url.searchParams.getAll('q');
      if (
        win.top !== win ||
        url.protocol !== 'https:' ||
        !/(^|\.)tiktok\.com$/.test(url.hostname) ||
        url.pathname !== '/search/user' ||
        queries.length !== 1 ||
        !queries[0].trim() ||
        queries[0].length > 300
      )
        return null;
      return {
        key: url.origin + url.pathname + '?' + new URLSearchParams({ q: queries[0] }),
        query: queries[0],
      };
    } catch {
      return null;
    }
  }
  function profile(value, origin) {
    try {
      const url = new URL(value, origin),
        match = /^\/@([\w.-]{1,100})\/?$/.exec(url.pathname);
      return url.protocol === 'https:' &&
        url.origin === origin &&
        !url.username &&
        !url.password &&
        match
        ? { handle: match[1].toLowerCase(), url: origin + '/@' + match[1].toLowerCase() }
        : null;
    } catch {
      return null;
    }
  }
  function compare(a, b, mode) {
    if (mode === 'original') return a.order - b.order;
    const left = a.author.followers,
      right = b.author.followers;
    if (left === null && right !== null) return 1;
    if (right === null && left !== null) return -1;
    return (
      (left !== null && right !== null ? (mode === 'asc' ? left - right : right - left) : 0) ||
      a.order - b.order
    );
  }
  const CSS =
    ':host{all:initial;font:12px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;color:var(--canzhao-text, #161823)}*{box-sizing:border-box}button,select{font:inherit;color:inherit;background:var(--canzhao-surface, #ffffff);border:1px solid var(--canzhao-border, #e3e3e4);border-radius:5px;padding:4px 7px;cursor:pointer}button:hover,select:hover{background:var(--canzhao-hover, #f1f1f2)}button:disabled,select:disabled{opacity:.5;cursor:default}button:focus-visible,select:focus-visible{outline:2px solid var(--canzhao-accent, #fe2c55);outline-offset:2px}.row{display:flex;align-items:center;gap:7px;flex-wrap:wrap}.muted{font-size:11px;color:var(--canzhao-muted, #8a8b91)}.error{color:var(--canzhao-danger, #e5302f)}[hidden]{display:none!important}.message:empty{display:none}.message{font-size:11px;flex-basis:100%}.opened{font-size:11px;color:var(--canzhao-muted, #8a8b91)}';
  function avatar(value) {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' &&
        !url.username &&
        !url.password &&
        /(^|\.)(tiktok\.com|tiktokcdn\.com|tiktokcdn-us\.com|tiktokcdn-eu\.com|ibytedtos\.com|byteoversea\.com|muscdn\.com|ttwstatic\.com)$/.test(
          url.hostname,
        )
        ? url.href
        : '';
    } catch {
      return '';
    }
  }
  function visible(win, node) {
    return (
      node?.isConnected &&
      !node.closest('[hidden],[aria-hidden="true"]') &&
      node.getClientRects().length > 0 &&
      win.getComputedStyle(node).display !== 'none'
    );
  }
  function followerText(element) {
    const exact = element.querySelector(
      '[data-e2e="search-user-followers"],[data-e2e="search-followers"]',
    );
    if (exact) return { node: exact, count: followers(exact.textContent) };
    for (const leaf of element.querySelectorAll('strong,span,p')) {
      if (leaf.children.length || leaf.closest('[data-canzhao-owned]')) continue;
      const text = leaf.textContent.trim();
      if (/^(?:followers?|粉丝)$/i.test(text)) {
        const sibling = leaf.previousElementSibling || leaf.nextElementSibling;
        return { node: leaf, count: sibling && followers(sibling.textContent) };
      }
      if (/(?:followers?|粉丝)/i.test(text) && followers(text) !== null)
        return { node: leaf, count: followers(text) };
    }
    return null;
  }
  function readRow(win, element) {
    const anchors = [
        ...(element.matches('a[href*="/@"]') ? [element] : []),
        ...element.querySelectorAll('a[href*="/@"]'),
      ],
      identities = anchors
        .map((anchor) => profile(anchor.getAttribute('href'), win.location.origin))
        .filter(Boolean);
    // The official ordinary-avatar alt uses the uniqueId. It also identifies
    // component fixtures whose outer link tag was not included in the chunk.
    for (const image of element.querySelectorAll('img.user-avatar[alt]')) {
      const match = /^Avatar for ([\w.-]{1,100})$/.exec(image.alt);
      if (match) identities.push({ handle: match[1].toLowerCase() });
    }
    if (new Set(identities.map((value) => value.handle)).size !== 1) return null;
    const identity = identities[0],
      count = followerText(element),
      title =
        element.querySelector(
          '[data-e2e="search-user-subtitle"],[data-e2e="search-user-nickname"]',
        ) ||
        [...element.querySelectorAll('p')].find(
          (node) =>
            !node.closest('[data-canzhao-owned]') &&
            node.textContent.trim() !== identity.handle &&
            /^(?:bold|[6-9]00)$/.test(win.getComputedStyle(node).fontWeight),
        );
    let infoElement = title?.parentElement || count?.node.parentElement || element;
    if (title && count)
      for (
        let parent = title.parentElement;
        parent && parent !== element;
        parent = parent.parentElement
      )
        if (parent.contains(count.node)) {
          infoElement = parent;
          break;
        }
    return {
      element,
      infoElement,
      author: {
        uniqueId: identity.handle,
        nickname: (title?.textContent || identity.handle).trim().slice(0, 100),
        avatar: avatar(element.querySelector('img')?.getAttribute('src')),
        followers: count?.count ?? null,
      },
    };
  }
  const fingerprint = (entry) => JSON.stringify(entry.author);
  function readRows(win) {
    const doc = win.document,
      explicit = [
        ...doc.querySelectorAll('[data-e2e="search-user-container"],[data-e2e="search-user-item"]'),
      ],
      candidates = new Set(explicit);
    if (!explicit.length)
      for (const anchor of doc.querySelectorAll(
        'div[class*="DivPanelContainer"] > a[href*="/@"],main a[href*="/@"],[role="main"] a[href*="/@"],[data-e2e="search-user-list"] a[href*="/@"],main img.user-avatar[alt^="Avatar for "],[role="main"] img.user-avatar[alt^="Avatar for "]',
      )) {
        if (anchor.tagName === 'IMG' && anchor.closest('a[href*="/@"]')) continue;
        if (anchor.tagName === 'A' && !profile(anchor.getAttribute('href'), win.location.origin))
          continue;
        for (
          let element = anchor.tagName === 'A' ? anchor : anchor.parentElement, depth = 0;
          element && depth < 5 && element !== doc.body;
          depth++, element = element.parentElement
        ) {
          if (element.tagName === 'MAIN' || element.getAttribute('role') === 'main') break;
          const parsed = readRow(win, element);
          if (parsed && element.querySelector('img') && followerText(element)) {
            let row = element;
            for (
              let outer = element, level = 0;
              outer && level < 3 && outer !== doc.body && outer.tagName !== 'MAIN';
              outer = outer.parentElement, level++
            ) {
              const item = readRow(win, outer);
              if (!item || item.author.uniqueId !== parsed.author.uniqueId) break;
              if (
                [...outer.querySelectorAll('button')].some((button) =>
                  /^(?:follow|following|关注|已关注)$/i.test(button.textContent.trim()),
                )
              ) {
                row = outer;
                break;
              }
            }
            candidates.add(row);
            break;
          }
        }
      }
    return [...candidates]
      .filter(
        (element) =>
          visible(win, element) &&
          !element.closest('[data-canzhao-owned],aside,nav,[role="dialog"]'),
      )
      .filter(
        (element) => ![...candidates].some((other) => other !== element && element.contains(other)),
      )
      .map((element) => readRow(win, element))
      .filter(Boolean);
  }
  function create(ctx) {
    const win = ctx.window || globalThis,
      doc = win.document,
      views = new Map(),
      saved = new Map(),
      opened = new Map(),
      pending = new Set(),
      knownHandles = new Set();
    let current = null,
      generation = 0,
      serial = 0,
      mode = 'original',
      bar = null,
      stopped = false,
      invalid = false,
      stale = new Map(),
      syncing = false,
      synced = '',
      desired = '',
      refreshing = false,
      refreshAgain = false,
      revision = 0,
      lastState = 0,
      observing = false,
      scanTimer = null;
    const now = () => Date.now(),
      live = (key) => !stopped && current?.key === key && route(win)?.key === key;
    function node(tag, text, attrs = {}) {
      const element = doc.createElement(tag);
      if (text !== undefined) element.textContent = text;
      for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
      return element;
    }
    function button(text, action, attrs = {}) {
      const element = node('button', text, { type: 'button', ...attrs });
      element.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (event.isTrusted) action(event);
      });
      return element;
    }
    function host(id) {
      const element = node('span', undefined, {
          'data-canzhao-owned': '',
          'data-canzhao-search': '',
          ...(id ? { id } : {}),
        }),
        shadow = element.attachShadow({ mode: 'closed' });
      shadow.append(node('style', CSS));
      return { element, shadow };
    }
    function announce(text, error = false) {
      if (invalid) {
        text = '插件已更新，请手动刷新此页面。';
        error = true;
      }
      if (bar) {
        bar.message.textContent = text || '';
        bar.message.classList.toggle('error', error);
        bar.retry.hidden = !error;
        bar.retry.textContent = invalid ? '刷新页面' : '重试';
      }
      ctx.onMessage?.(text || '', error);
    }
    async function send(message) {
      try {
        const result = await ctx.send(message);
        if (
          result?.ok === false &&
          /extension context invalidated|context invalidated|刷新.*页面.*插件|插件.*刷新/i.test(
            result.error || '',
          )
        ) {
          invalid = true;
          announce('插件已更新，请手动刷新此页面。', true);
          paint();
        }
        return result;
      } catch (error) {
        if (!win.chrome?.runtime?.id || /context invalidated/i.test(error?.message || '')) {
          invalid = true;
          announce('插件已更新，请手动刷新此页面。', true);
          paint();
        }
        return {
          ok: false,
          error: invalid ? '插件已更新，请手动刷新此页面。' : '暂时未能完成，请重试。',
        };
      }
    }
    function members() {
      return [...views.values()].filter(
        (view) => view.element.isConnected && view.element.parentNode === view.parent,
      );
    }
    function snapshot() {
      const authors = new Map();
      for (const view of members())
        if (!authors.has(view.author.uniqueId)) authors.set(view.author.uniqueId, view.author);
      return [...authors.values()].slice(0, 1000);
    }
    function signature() {
      return JSON.stringify(snapshot().sort((a, b) => a.uniqueId.localeCompare(b.uniqueId)));
    }
    function apply(result) {
      if (Array.isArray(result.authors))
        for (const author of result.authors)
          if (typeof author.uniqueId === 'string')
            saved.set(author.uniqueId.toLowerCase(), author.favorite === true);
      if (Array.isArray(result.opened))
        for (const record of result.opened)
          if (
            typeof record.uniqueId === 'string' &&
            Number.isFinite(record.lastOpenedAt) &&
            record.lastOpenedAt > 0
          )
            opened.set(record.uniqueId.toLowerCase(), record.lastOpenedAt);
      paint();
    }
    function paint() {
      for (const view of members()) {
        const handle = view.author.uniqueId,
          busy = pending.has(handle),
          favorite = saved.get(handle) === true,
          ready = !!synced && !syncing && knownHandles.has(handle);
        view.save.textContent = busy ? '处理中…' : favorite ? '已收藏' : '收藏';
        view.save.setAttribute('aria-pressed', String(favorite));
        view.save.title = favorite ? '取消收藏此达人' : '收藏此达人';
        view.save.disabled = view.open.disabled = invalid || busy || !ready;
        view.badge.hidden = !opened.has(handle);
        view.badge.title = opened.has(handle) ? '此账号的主页已打开过' : '';
      }
      if (bar) {
        const count = new Set(members().map((view) => view.author.uniqueId)).size;
        bar.count.textContent = `仅已加载 ${count} 个账号${count > 1000 ? ' · 前 1000 个可操作' : ''}`;
        bar.select.disabled = invalid;
        if (invalid) {
          bar.retry.hidden = false;
          bar.retry.textContent = '刷新页面';
        }
      }
    }
    function reorder() {
      const groups = new Map();
      for (const view of members()) {
        if (!groups.has(view.parent)) groups.set(view.parent, []);
        groups.get(view.parent).push(view);
      }
      for (const [parent, group] of groups) {
        const slots = group.slice().sort((a, b) => a.order - b.order),
          sorted = group.slice().sort((a, b) => compare(a, b, mode));
        slots.forEach((slot, index) => {
          if (
            slot.marker.parentNode === parent &&
            slot.marker.nextSibling !== sorted[index].element
          )
            parent.insertBefore(sorted[index].element, slot.marker.nextSibling);
        });
      }
    }
    function cleanup() {
      observer?.disconnect();
      observing = false;
      win.clearTimeout(scanTimer);
      scanTimer = null;
      mode = 'original';
      reorder();
      for (const view of views.values()) {
        view.host.remove();
        view.marker.remove();
      }
      views.clear();
      bar?.host.remove();
      bar = null;
      pending.clear();
      saved.clear();
      opened.clear();
      knownHandles.clear();
      synced = desired = '';
      syncing = refreshing = refreshAgain = false;
      serial = 0;
      revision++;
    }
    async function sync() {
      if (syncing || invalid || !current || !members().length) return;
      const key = current.key,
        turn = generation,
        stamp = desired,
        version = revision,
        authors = snapshot();
      syncing = true;
      paint();
      const result = await send({ type: 'PAGE_SEARCH_SYNC', pageUrl: key, authors });
      if (turn !== generation || !live(key)) return;
      syncing = false;
      if (result?.ok) {
        synced = stamp;
        knownHandles.clear();
        for (const author of authors) knownHandles.add(author.uniqueId);
        lastState = now();
        if (version === revision && !pending.size) {
          apply(result);
          if (!bar?.message.classList.contains('error')) announce('');
        } else refreshAgain = true;
      } else if (version === revision)
        announce(result?.error || '收藏状态读取失败，请重试。', true);
      paint();
      if (desired !== stamp) void sync();
      else if (refreshAgain && !pending.size) void refresh();
    }
    async function refresh() {
      if (refreshing) {
        refreshAgain = true;
        return;
      }
      if (syncing || invalid || pending.size || !current || !members().length) return;
      const key = current.key,
        turn = generation,
        version = revision;
      refreshing = true;
      refreshAgain = false;
      const result = await send({ type: 'PAGE_SEARCH_STATE', pageUrl: key });
      if (turn !== generation || !live(key)) return;
      refreshing = false;
      lastState = now();
      if (result?.ok) {
        if (result.needsSync) {
          synced = '';
          void sync();
        } else if (version === revision && !pending.size) apply(result);
        else refreshAgain = true;
      } else if (version === revision) announce(result?.error || '状态读取失败，请重试。', true);
      if (refreshAgain && !pending.size) void refresh();
    }
    async function act(view, kind, event) {
      if (
        event?.detail > 1 ||
        invalid ||
        syncing ||
        !synced ||
        !knownHandles.has(view.author.uniqueId) ||
        pending.has(view.author.uniqueId)
      )
        return;
      const key = current?.key,
        turn = generation,
        latest = readRow(win, view.element),
        handle = view.author.uniqueId;
      if (!key || !live(key) || !latest || fingerprint(latest) !== view.stamp) {
        scan();
        return;
      }
      pending.add(handle);
      revision++;
      paint();
      announce(kind === 'open' ? '正在打开主页…' : '正在更新收藏…');
      const result = await send({
        type: kind === 'open' ? 'PAGE_SEARCH_OPEN' : 'PAGE_SEARCH_FAVORITE',
        pageUrl: key,
        handle,
        ...(kind === 'favorite' ? { favorite: saved.get(handle) !== true } : {}),
      });
      if (turn !== generation || !live(key)) return;
      pending.delete(handle);
      revision++;
      if (result?.ok && result.uniqueId?.toLowerCase() === handle) {
        if (kind === 'favorite' && typeof result.favorite === 'boolean') {
          saved.set(handle, result.favorite);
          announce(result.warning || (result.favorite ? '已收藏达人。' : '已取消收藏。'));
        } else if (
          kind === 'open' &&
          Number.isFinite(result.lastOpenedAt) &&
          result.lastOpenedAt > 0
        ) {
          opened.set(handle, result.lastOpenedAt);
          announce('已在新标签页打开。');
        } else announce('操作状态未确认，请重试。', true);
      } else announce(result?.error || '操作失败，请重试。', true);
      paint();
      if (refreshAgain) void refresh();
    }
    function add(entry) {
      const row = host(),
        line = node('span', undefined, { class: 'row' }),
        badge = node('span', '已打开', { class: 'opened', hidden: '' });
      const view = {
        ...entry,
        stamp: fingerprint(entry),
        parent: entry.element.parentNode,
        order: serial++,
        marker: doc.createComment('canzhao-user-slot'),
        host: row.element,
        badge,
      };
      view.save = button('收藏', (event) => act(view, 'favorite', event), {
        'aria-label': '收藏达人 ' + entry.author.uniqueId,
      });
      view.open = button('新开主页', (event) => act(view, 'open', event), {
        'aria-label': '新开主页 ' + entry.author.uniqueId,
      });
      line.append(view.save, view.open, badge);
      row.shadow.append(line);
      row.element.style.cssText = 'display:block;margin:7px 0 0;';
      entry.element.parentNode.insertBefore(view.marker, entry.element);
      entry.infoElement.append(row.element);
      views.set(entry.element, view);
    }
    function ensureBar() {
      const first = members().sort((a, b) => a.order - b.order)[0];
      if (!first) return;
      if (!bar) {
        const wrap = host('canzhao-search-users'),
          line = node('span', undefined, { class: 'row' }),
          select = node('select', undefined, { 'aria-label': '搜索账号排序' }),
          count = node('span', '', { class: 'muted' }),
          message = node('span', '', { class: 'message', role: 'status' }),
          retry = button(
            '重试',
            () => {
              if (invalid) win.location.reload();
              else {
                announce('');
                synced = '';
                void sync();
              }
            },
            { hidden: '' },
          );
        for (const [value, label] of [
          ['original', '原排序'],
          ['desc', '粉丝从高到低'],
          ['asc', '粉丝从低到高'],
        ])
          select.append(node('option', label, { value }));
        select.addEventListener('change', () => {
          if (!live(current?.key)) return;
          mode = select.value;
          reorder();
        });
        line.append(select, count, retry, message);
        wrap.shadow.append(line);
        wrap.element.style.cssText = 'display:block;margin:8px 0 12px;';
        bar = { host: wrap.element, select, count, message, retry };
      }
      if (bar.host.parentNode !== first.parent) first.parent.insertBefore(bar.host, first.marker);
      paint();
    }
    function scan() {
      if (stopped) return false;
      const next = route(win);
      if (next?.key !== current?.key) {
        stale = new Map([...views.values()].map((view) => [view.element, view.stamp]));
        generation++;
        cleanup();
        current = next;
        lastState = 0;
      }
      if (!next) return false;
      if (observer && !observing && doc.documentElement) {
        observer.observe(doc.documentElement, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['href', 'src'],
        });
        observing = true;
      }
      const rows = readRows(win).filter((entry) => stale.get(entry.element) !== fingerprint(entry));
      const present = new Set(rows.map((row) => row.element));
      for (const [element, view] of views)
        if (!present.has(element) || element.parentNode !== view.parent) {
          view.host.remove();
          view.marker.remove();
          views.delete(element);
        }
      for (const entry of rows) {
        const old = views.get(entry.element);
        if (!old) add(entry);
        else {
          if (old.host.parentNode !== entry.infoElement) entry.infoElement.append(old.host);
          if (old.marker.parentNode !== old.parent)
            old.parent.insertBefore(old.marker, old.element);
          if (old.stamp !== fingerprint(entry)) {
            old.author = entry.author;
            old.stamp = fingerprint(entry);
            old.save.setAttribute('aria-label', '收藏达人 ' + entry.author.uniqueId);
            old.open.setAttribute('aria-label', '新开主页 ' + entry.author.uniqueId);
          }
        }
      }
      if (!views.size) {
        bar?.host.remove();
        bar = null;
        synced = '';
        return true;
      }
      ensureBar();
      reorder();
      desired = signature();
      if (desired !== synced) void sync();
      else if (now() - lastState > 15000) void refresh();
      return true;
    }
    const observer =
      typeof win.MutationObserver === 'function'
        ? new win.MutationObserver((mutations) => {
            if (!current || !live(current.key) || invalid) return;
            const own = (value) =>
              (value?.nodeType === 8 && value.textContent === 'canzhao-user-slot') ||
              (value?.nodeType === 1 && value.closest('[data-canzhao-owned]'));
            if (
              mutations.every(
                (change) =>
                  own(change.target.nodeType === 3 ? change.target.parentElement : change.target) ||
                  (change.type === 'childList' &&
                    [...change.addedNodes, ...change.removedNodes].every(own)),
              )
            )
              return;
            win.clearTimeout(scanTimer);
            scanTimer = win.setTimeout(() => {
              scanTimer = null;
              scan();
            }, 100);
          })
        : null;
    const onFocus = () => {
      scan();
      void refresh();
    };
    win.addEventListener('focus', onFocus);
    const onVisibility = () => {
      if (!doc.hidden) onFocus();
    };
    doc.addEventListener('visibilitychange', onVisibility);
    return {
      scan,
      active: () => !stopped && !!route(win),
      destroy() {
        stopped = true;
        generation++;
        cleanup();
        current = null;
        stale.clear();
        win.removeEventListener('focus', onFocus);
        doc.removeEventListener('visibilitychange', onVisibility);
      },
    };
  }
  return { followers, route, profile, compare, readRow, readRows, create };
});
