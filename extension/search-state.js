(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CanzhaoSearchState = api;
})(typeof globalThis === 'object' ? globalThis : null, function () {
  'use strict';
  const LIMITS = Object.freeze({
    rows: 1000,
    rowBytes: 2 * 1024 * 1024,
    opened: 3000,
    contexts: 32,
    contextTtl: 30 * 60 * 1000,
  });
  function handle(value) {
    return typeof value === 'string' && /^[\w.-]{1,100}$/.test(value) ? value.toLowerCase() : '';
  }
  function webUrl(value) {
    try {
      const u = new URL(value);
      return u.protocol === 'https:' &&
        !u.username &&
        !u.password &&
        !u.port &&
        /(^|\.)tiktok\.com$/.test(u.hostname)
        ? u
        : null;
    } catch {
      return null;
    }
  }
  function route(value) {
    const u = webUrl(value);
    if (!u || u.pathname !== '/search/user') return null;
    const queries = u.searchParams.getAll('q');
    if (queries.length > 1) return null;
    const q = queries[0] || '';
    if (q.length > 500 || /[\u0000-\u001f\u007f]/.test(q)) return null;
    return { key: `${u.origin}/search/user?q=${encodeURIComponent(q)}`, origin: u.origin, q };
  }
  function profileHandle(value) {
    const u = webUrl(value);
    if (!u) return '';
    const m = /^\/@([^/]+)\/?$/.exec(u.pathname);
    try {
      return m ? handle(decodeURIComponent(m[1])) : '';
    } catch {
      return '';
    }
  }
  function author(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw Error('搜索账号资料无效');
    const uniqueId = handle(value.uniqueId);
    if (!uniqueId) throw Error('搜索账号名称无效');
    if (
      value.id !== undefined &&
      value.id !== '' &&
      (typeof value.id !== 'string' || !/^\d{5,30}$/.test(value.id))
    )
      throw Error('搜索账号 ID 无效');
    if (
      value.nickname !== undefined &&
      (typeof value.nickname !== 'string' ||
        value.nickname.length > 200 ||
        value.nickname.includes('\0'))
    )
      throw Error('搜索昵称过长或无效');
    let avatar = '';
    if (value.avatar !== undefined && value.avatar !== '') {
      if (typeof value.avatar !== 'string' || value.avatar.length > 12000)
        throw Error('搜索头像地址无效');
      try {
        const u = new URL(value.avatar);
        if (u.protocol !== 'https:' || u.username || u.password || u.port) throw Error();
        avatar = u.href;
      } catch {
        throw Error('搜索头像地址无效');
      }
    }
    if (
      value.followers !== undefined &&
      value.followers !== null &&
      (!Number.isSafeInteger(value.followers) || value.followers < 0)
    )
      throw Error('粉丝数无效');
    return {
      uniqueId,
      id: value.id || '',
      nickname: value.nickname || uniqueId,
      avatar,
      followers: value.followers ?? null,
    };
  }
  const contextKey = (owner) => JSON.stringify([owner.tabId, owner.documentId || '', owner.key]);
  function sameIdentity(a, b) {
    return !(a?.id && b?.id && /^\d{5,30}$/.test(a.id) && /^\d{5,30}$/.test(b.id) && a.id !== b.id);
  }
  function create({
    load = async () => [],
    save = async () => {},
    now = Date.now,
    limits = {},
  } = {}) {
    const cap = { ...LIMITS, ...limits },
      contexts = new Map();
    let opened = new Map(),
      serial = Promise.resolve();
    const trimOpened = (values) =>
      new Map(
        [...values].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, cap.opened),
      );
    const ready = Promise.resolve()
      .then(load)
      .then((values) => {
        for (const v of (Array.isArray(values) ? values : []).slice(0, cap.opened * 2)) {
          const h = handle(v?.uniqueId),
            at = v?.lastOpenedAt;
          if (h && Number.isSafeInteger(at) && at > 0 && at <= now() + 60000)
            opened.set(h, Math.max(opened.get(h) || 0, at));
        }
        opened = trimOpened(opened);
      });
    function prune() {
      for (const [key, value] of contexts)
        if (now() - value.updatedAt >= cap.contextTtl) contexts.delete(key);
      while (contexts.size > cap.contexts) contexts.delete(contexts.keys().next().value);
    }
    function sync(owner, values) {
      if (!Array.isArray(values) || values.length > cap.rows)
        throw Error(`最多同步 ${cap.rows} 个已载入账号`);
      const rows = new Map();
      for (const value of values) {
        const row = author(value),
          old = rows.get(row.uniqueId);
        if (old && !sameIdentity(old, row)) throw Error('同一账号出现不同 ID，请刷新搜索结果');
        rows.set(row.uniqueId, { ...old, ...row, id: row.id || old?.id || '' });
      }
      if (new TextEncoder().encode(JSON.stringify([...rows.values()])).length > cap.rowBytes)
        throw Error('已载入搜索资料过大，请减少后重试');
      const key = contextKey(owner);
      contexts.delete(key);
      contexts.set(key, { rows, updatedAt: now() });
      prune();
      return [...rows.values()];
    }
    function rows(owner) {
      prune();
      return contexts.get(contextKey(owner))?.rows || null;
    }
    function known(owner, value) {
      const h = handle(value),
        row = h && rows(owner)?.get(h);
      if (!row) throw Error('该账号不在当前已载入的搜索结果，请刷新后重试');
      return { ...row };
    }
    async function mark(values, { onlyNew = false } = {}) {
      const task = serial.then(async () => {
        await ready;
        let changed = false,
          next = new Map(opened);
        const at = now();
        for (const value of values) {
          const h = handle(value);
          if (h && (!onlyNew || !next.has(h))) {
            next.set(h, at);
            changed = true;
          }
        }
        next = trimOpened(next);
        if (changed) {
          await save([...next].map(([uniqueId, lastOpenedAt]) => ({ uniqueId, lastOpenedAt })));
          opened = next;
        }
        return at;
      });
      serial = task.catch(() => {});
      return task;
    }
    async function state(owner, savedAuthors = []) {
      await ready;
      await serial;
      const found = rows(owner),
        list = found ? [...found.values()] : [];
      const saved = new Map(savedAuthors.map((a) => [handle(a.uniqueId), a]));
      return {
        authors: list.map((row) => ({
          ...row,
          favorite:
            sameIdentity(row, saved.get(row.uniqueId)) &&
            saved.get(row.uniqueId)?.favorite === true,
        })),
        opened: list
          .filter((row) => opened.has(row.uniqueId))
          .map((row) => ({ uniqueId: row.uniqueId, lastOpenedAt: opened.get(row.uniqueId) })),
        needsSync: !found,
      };
    }
    function clearTab(tabId, keepKey = null) {
      for (const key of contexts.keys()) {
        const parts = JSON.parse(key);
        if (parts[0] === tabId && parts[2] !== keepKey) contexts.delete(key);
      }
    }
    return { ready, sync, known, state, mark, clearTab, contextKey };
  }
  return { LIMITS, handle, route, profileHandle, author, sameIdentity, contextKey, create };
});
