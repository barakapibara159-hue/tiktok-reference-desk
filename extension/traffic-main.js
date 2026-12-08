(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.CanzhaoTrafficMain = api;
    if (root.document) api.install(root);
  }
})(typeof globalThis === 'object' ? globalThis : null, function () {
  'use strict';
  const CHANNEL = 'CANZHAO_TRAFFIC_V1';
  function profileRoute(win) {
    try {
      const url = new URL(win.location.href);
      return win.top === win &&
        url.protocol === 'https:' &&
        /(^|\.)tiktok\.com$/.test(url.hostname) &&
        /^\/@[\w.-]+\/?$/.test(url.pathname)
        ? url.origin + url.pathname
        : null;
    } catch {
      return null;
    }
  }
  function eligible(win, input, init) {
    const pageUrl = profileRoute(win);
    if (!pageUrl) return null;
    try {
      const url = new URL(
        typeof input === 'string' ? input : input?.url || String(input),
        win.location.href,
      );
      const method = init?.method !== undefined ? init.method : input?.method || 'GET';
      if (
        typeof method !== 'string' ||
        method.toUpperCase() !== 'GET' ||
        url.origin !== win.location.origin ||
        url.username ||
        url.password ||
        url.pathname !== '/api/post/item_list/'
      )
        return null;
      return { pageUrl, signal: init && 'signal' in init ? init.signal : input?.signal };
    } catch {
      return null;
    }
  }
  // A 200 post list can still be TikTok's soft throttle: an empty body, a
  // non-zero status code, or no items without an explicit end of list.
  // Only these flags are derived; the body never leaves this page.
  function softLimited(text) {
    if (typeof text !== 'string') return false;
    if (!text.trim()) return true;
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return false;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
    const code = data.statusCode ?? data.status_code;
    if (code !== undefined && code !== null && Number(code) !== 0) return true;
    const list = data.itemList ?? data.item_list,
      more = data.hasMore ?? data.has_more;
    return (!Array.isArray(list) || !list.length) && more !== false && more !== 0;
  }
  function install(
    win,
    { now = () => Date.now(), handshakeMs = 750, watchdogMs = 20000, inspectMs = 8000 } = {},
  ) {
    if (win.__canzhaoTrafficMain) return win.__canzhaoTrafficMain;
    if (win.top !== win || typeof win.fetch !== 'function') return null;
    const original = win.fetch,
      session =
        win.crypto?.randomUUID?.() || `session-${now()}-${Math.random().toString(36).slice(2)}`,
      pending = new Map(),
      active = new Map();
    let serial = 0,
      bridge = 'new',
      stopped = false,
      probeTimer = null,
      probeInterval = null,
      watchTimer = null,
      activeTimer = null;
    const send = (type, value = {}) => {
      try {
        win.postMessage(
          { channel: CHANNEL, direction: 'main', session, type, ...value },
          win.location.origin,
        );
      } catch {}
    };
    const abortError = (signal) =>
      signal?.aborted && signal.reason !== undefined
        ? signal.reason
        : new win.DOMException('The request was cancelled before loading.', 'AbortError');
    function clearWatch() {
      if (!pending.size && watchTimer !== null) {
        win.clearInterval(watchTimer);
        watchTimer = null;
      }
    }
    function remove(record) {
      pending.delete(record.id);
      record.signal?.removeEventListener?.('abort', record.abort);
      clearWatch();
    }
    function release(record, permitId, status, retryAfter) {
      active.delete(record.id);
      if (!active.size && activeTimer !== null) {
        win.clearInterval(activeTimer);
        activeTimer = null;
      }
      send('RELEASE', {
        requestId: record.id,
        permitId,
        status,
        ...(retryAfter ? { retryAfter } : {}),
      });
    }
    function cancel(record, error) {
      if (!pending.has(record.id)) return;
      if (record.phase === 'queued') send('CANCEL', { requestId: record.id });
      remove(record);
      record.reject(error || abortError(record.signal));
    }
    function invoke(record, permitId) {
      if (record.signal?.aborted || profileRoute(win) !== record.pageUrl) {
        if (permitId) release(record, permitId, 'cancelled');
        cancel(record);
        return;
      }
      remove(record);
      let response;
      try {
        response = original.apply(record.context, record.args);
      } catch (error) {
        if (permitId)
          release(
            record,
            permitId,
            record.signal?.aborted || error?.name === 'AbortError' ? 'cancelled' : 0,
          );
        record.reject(error);
        return;
      }
      if (permitId) {
        active.set(record.id, { record, permitId });
        if (activeTimer === null)
          activeTimer = win.setInterval(() => {
            for (const value of active.values())
              send('ACTIVE', { requestId: value.record.id, permitId: value.permitId });
          }, 10000);
      }
      Promise.resolve(response).then(
        (value) => {
          if (permitId) {
            let retryAfter;
            try {
              const text = value.headers?.get?.('Retry-After');
              if (typeof text === 'string' && text.length <= 80) retryAfter = text;
            } catch {}
            const status =
              Number.isInteger(value.status) && value.status >= 100 && value.status <= 599
                ? value.status
                : 0;
            let copy = null;
            if (status === 200) {
              try {
                copy = value.clone();
              } catch {}
            }
            if (!copy) release(record, permitId, status, retryAfter);
            else {
              // The page receives the original response at once; the permit is held
              // only until this copy is checked (bounded by inspectMs).
              let done = false;
              const finish = (soft) => {
                if (done) return;
                done = true;
                win.clearTimeout(limit);
                release(record, permitId, soft ? 'soft-limit' : status);
              };
              const limit = win.setTimeout(() => finish(false), inspectMs);
              copy.text().then(
                (text) => finish(softLimited(text)),
                () => finish(false),
              );
            }
          }
          record.resolve(value);
        },
        (error) => {
          if (permitId)
            release(
              record,
              permitId,
              record.signal?.aborted || error?.name === 'AbortError' ? 'cancelled' : 0,
            );
          record.reject(error);
        },
      );
    }
    function acquire(record) {
      if (!pending.has(record.id) || record.phase === 'queued') return;
      if (record.signal?.aborted || profileRoute(win) !== record.pageUrl) {
        cancel(record);
        return;
      }
      record.phase = 'queued';
      record.lastSeen = now();
      send('ACQUIRE', { requestId: record.id, endpoint: 'posts', pageUrl: record.pageUrl });
    }
    function probe() {
      if (bridge !== 'new') return;
      bridge = 'probing';
      send('HELLO');
      probeInterval = win.setInterval(() => send('HELLO'), 150);
      probeTimer = win.setTimeout(() => {
        win.clearInterval(probeInterval);
        probeInterval = null;
        probeTimer = null;
        if (bridge !== 'probing') return;
        bridge = 'absent';
        for (const record of [...pending.values()])
          if (record.phase === 'handshake') invoke(record);
      }, handshakeMs);
    }
    function onMessage(event) {
      const message = event.data;
      if (
        event.source !== win ||
        event.origin !== win.location.origin ||
        message?.channel !== CHANNEL ||
        message.direction !== 'client' ||
        message.session !== session
      )
        return;
      if (message.type === 'PRESENT') {
        if (stopped || bridge === 'ready') return;
        bridge = 'connected';
        win.clearInterval(probeInterval);
        win.clearTimeout(probeTimer);
        probeInterval = probeTimer = null;
        return;
      }
      if (message.type === 'READY') {
        if (stopped) return;
        bridge = 'ready';
        win.clearInterval(probeInterval);
        win.clearTimeout(probeTimer);
        probeInterval = probeTimer = null;
        for (const record of pending.values()) acquire(record);
        return;
      }
      const record = pending.get(message.requestId);
      if (!record || record.phase !== 'queued') return;
      if (message.type === 'WAITING') {
        record.lastSeen = now();
        return;
      }
      if (message.type === 'GRANT') {
        if (
          message.ok !== true ||
          typeof message.permitId !== 'string' ||
          message.permitId.length > 160
        ) {
          cancel(record, new TypeError('The page loading queue is unavailable. Please retry.'));
          return;
        }
        invoke(record, message.permitId);
      }
    }
    function wrappedFetch(...args) {
      const scope = !stopped && eligible(win, args[0], args[1]);
      if (!scope || bridge === 'absent') return original.apply(this, args);
      return new Promise((resolve, reject) => {
        const record = {
          id: `request-${session}-${++serial}`,
          args,
          context: this,
          ...scope,
          resolve,
          reject,
          phase: 'handshake',
          lastSeen: now(),
        };
        record.abort = () => cancel(record, abortError(record.signal));
        pending.set(record.id, record);
        record.signal?.addEventListener?.('abort', record.abort, { once: true });
        if (record.signal?.aborted) {
          record.abort();
          return;
        }
        if (watchTimer === null)
          watchTimer = win.setInterval(() => {
            for (const current of [...pending.values()]) {
              if (profileRoute(win) !== current.pageUrl || current.signal?.aborted) cancel(current);
              else if (
                (current.phase === 'queued' || bridge === 'connected') &&
                now() - current.lastSeen > watchdogMs
              )
                cancel(
                  current,
                  new TypeError('The page loading queue disconnected. Please retry.'),
                );
            }
          }, 250);
        if (bridge === 'ready') acquire(record);
        else probe();
      });
    }
    function disconnect() {
      stopped = true;
      for (const record of [...pending.values()]) cancel(record);
      win.clearInterval(probeInterval);
      win.clearTimeout(probeTimer);
      win.clearInterval(activeTimer);
      activeTimer = null;
      win.removeEventListener('message', onMessage);
      win.removeEventListener('pagehide', onPageHide);
      if (win.fetch === wrappedFetch) win.fetch = original;
    }
    function onPageHide(event) {
      if (!event.persisted) disconnect();
      else for (const record of [...pending.values()]) cancel(record);
    }
    win.addEventListener('message', onMessage);
    win.addEventListener('pagehide', onPageHide);
    win.fetch = wrappedFetch;
    const api = { disconnect, read: () => ({ bridge, pending: pending.size, coverage: 'fetch' }) };
    win.__canzhaoTrafficMain = api;
    return api;
  }
  return { CHANNEL, profileRoute, eligible, install, softLimited };
});
