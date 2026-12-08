(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root?.document) root.CanzhaoTrafficClient = api.create(root);
})(typeof globalThis === 'object' ? globalThis : null, function () {
  'use strict';
  const CHANNEL = 'CANZHAO_TRAFFIC_V1',
    validId = (value) => typeof value === 'string' && /^[\w-]{1,160}$/.test(value);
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
  function create(
    win,
    {
      runtime = win.chrome?.runtime,
      now = () => Date.now(),
      pollMs = 3000,
      maxQueueMs = 35000,
    } = {},
  ) {
    const entries = new Map(),
      listeners = new Set();
    let session = null,
      stopped = false,
      refreshing = null,
      timer = null,
      helloPending = false,
      lastPoll = 0,
      releaseTail = Promise.resolve();
    let state = {
      pending: 0,
      cooldownUntil: 0,
      retryAfterMs: 0,
      queued: 0,
      active: 0,
      message: '',
      coverage: 'fetch',
    };
    const send = (type, value = {}) => {
      try {
        win.postMessage(
          { channel: CHANNEL, direction: 'client', session, type, ...value },
          win.location.origin,
        );
      } catch {}
    };
    const read = () => ({ ...state });
    function emit(patch = {}) {
      const previous = JSON.stringify(state);
      state = {
        ...state,
        ...patch,
        pending: [...entries.values()].filter((entry) => !entry.cancelled && !entry.permitId)
          .length,
      };
      state.retryAfterMs = Math.max(0, state.cooldownUntil - now());
      if (!state.message && state.retryAfterMs) state.message = 'TikTok 请求暂缓，请等待冷却结束。';
      if (!state.message && state.pending) state.message = '作品正在排队载入，请稍候。';
      if (previous !== JSON.stringify(state))
        for (const listener of listeners)
          try {
            listener(read());
          } catch {}
      schedule();
    }
    const safeStatus = (result) => ({
      cooldownUntil: Math.max(0, Number(result?.cooldownUntil) || 0),
      queued: Math.max(0, Number(result?.queued) || 0),
      active: Math.max(0, Number(result?.active) || 0),
      message: typeof result?.message === 'string' ? result.message.slice(0, 180) : '',
    });
    async function call(type, data) {
      if (
        (stopped && !['PAGE_TRAFFIC_RELEASE', 'PAGE_TRAFFIC_CANCEL'].includes(type)) ||
        !runtime?.id ||
        typeof runtime.sendMessage !== 'function'
      )
        throw new Error('Unavailable');
      return runtime.sendMessage({ type, ...data });
    }
    function refresh() {
      const pageUrl = profileRoute(win);
      if (!pageUrl || stopped) return Promise.resolve(read());
      if (refreshing) return refreshing;
      lastPoll = now();
      refreshing = call('PAGE_TRAFFIC_STATUS', { pageUrl })
        .then((result) => {
          if (!result || result.ok === false) throw new Error('Unavailable');
          emit(safeStatus(result));
          return read();
        })
        .catch(() => read())
        .finally(() => {
          refreshing = null;
        });
      return refreshing;
    }
    function schedule() {
      const needed = entries.size > 0 || state.cooldownUntil > now() || state.queued > 0;
      if (needed && timer === null) timer = win.setInterval(tick, 500);
      else if (!needed && timer !== null) {
        win.clearInterval(timer);
        timer = null;
      }
    }
    function release(entry, status, retryAfter) {
      if (!entry.permitId || entry.released) return Promise.resolve();
      entry.released = true;
      const work = releaseTail.then(async () => {
        try {
          const result = await call('PAGE_TRAFFIC_RELEASE', {
            pageUrl: entry.pageUrl,
            permitId: entry.permitId,
            status,
            ...(retryAfter ? { retryAfter } : {}),
          });
          if (result?.ok !== true) throw new Error('Unavailable');
          emit(safeStatus(result));
        } catch {
          void refresh();
        }
        entries.delete(entry.id);
        emit({ message: '' });
      });
      releaseTail = work.catch(() => {});
      return work;
    }
    function cancel(entry) {
      if (entry.cancelled || entry.released) return;
      entry.cancelled = true;
      // The original route belongs to this request even after a SPA navigation.
      if (entry.permitId) release(entry, 'cancelled');
      else {
        call('PAGE_TRAFFIC_CANCEL', { pageUrl: entry.pageUrl, requestId: entry.id }).catch(
          () => {},
        );
        entries.delete(entry.id);
      }
      emit({ message: '' });
    }
    function tick() {
      const route = profileRoute(win);
      for (const entry of entries.values())
        if (!entry.permitId && !entry.cancelled) {
          if (route !== entry.pageUrl || now() - entry.created >= maxQueueMs) {
            send('GRANT', { requestId: entry.id, ok: false });
            cancel(entry);
          } else send('WAITING', { requestId: entry.id });
        }
      emit();
      if (
        now() - lastPoll >= pollMs &&
        (state.pending || state.cooldownUntil > now() || state.queued)
      )
        refresh();
    }
    async function hello(message) {
      if (!validId(message.session) || !profileRoute(win)) return;
      if (session && session !== message.session) return;
      // A present extension prevents fail-open even while its worker wakes up.
      if (runtime?.id) send('PRESENT', { session: message.session });
      if (helloPending) return;
      helloPending = true;
      try {
        const result = await call('PAGE_TRAFFIC_STATUS', { pageUrl: profileRoute(win) });
        if (!result || result.ok === false || stopped) return;
        session = message.session;
        emit(safeStatus(result));
        send('READY');
      } catch {
      } finally {
        helloPending = false;
      }
    }
    async function acquire(message) {
      const pageUrl = profileRoute(win);
      if (
        !pageUrl ||
        message.pageUrl !== pageUrl ||
        message.endpoint !== 'posts' ||
        !validId(message.requestId) ||
        entries.has(message.requestId)
      )
        return;
      if (entries.size >= 32) {
        send('GRANT', { requestId: message.requestId, ok: false });
        return;
      }
      const entry = {
        id: message.requestId,
        pageUrl,
        created: now(),
        lastRenew: now(),
        cancelled: false,
        permitId: null,
        released: false,
      };
      entries.set(entry.id, entry);
      emit();
      try {
        // Settle already-reported responses first so their cooldown can apply.
        // Release never waits for an acquire, avoiding queue deadlocks.
        for (;;) {
          const preceding = releaseTail;
          await preceding;
          if (preceding === releaseTail) break;
        }
        if (entry.cancelled) return;
        if (stopped || profileRoute(win) !== pageUrl) {
          cancel(entry);
          send('GRANT', { requestId: entry.id, ok: false });
          return;
        }
        const result = await call('PAGE_TRAFFIC_ACQUIRE', {
          pageUrl,
          requestId: entry.id,
          endpoint: 'posts',
        });
        if (result?.ok !== true || !validId(result.permitId)) throw new Error('Unavailable');
        entry.permitId = result.permitId;
        if (entry.cancelled || profileRoute(win) !== pageUrl || stopped) {
          await release(entry, 'cancelled');
          return;
        }
        emit({ message: '' });
        send('GRANT', { requestId: entry.id, ok: true, permitId: entry.permitId });
      } catch {
        // Publish the server's cooldown before the native caller sees failure.
        // It will generate a fresh signed request if the user retries later.
        if (!entry.cancelled && !stopped) await refresh();
        entries.delete(entry.id);
        emit({ message: '' });
        if (!entry.cancelled) send('GRANT', { requestId: entry.id, ok: false });
      }
    }
    function onMessage(event) {
      const message = event.data;
      if (
        stopped ||
        win.top !== win ||
        event.source !== win ||
        event.origin !== win.location.origin ||
        message?.channel !== CHANNEL ||
        message.direction !== 'main'
      )
        return;
      if (message.type === 'HELLO') {
        hello(message);
        return;
      }
      if (!session || message.session !== session) return;
      if (message.type === 'ACQUIRE') {
        acquire(message);
        return;
      }
      const entry = entries.get(message.requestId);
      if (!entry) return;
      if (message.type === 'CANCEL') {
        cancel(entry);
        return;
      }
      if (
        message.type === 'ACTIVE' &&
        entry.permitId &&
        message.permitId === entry.permitId &&
        !entry.cancelled &&
        !entry.released &&
        now() - entry.lastRenew >= 10000
      ) {
        entry.lastRenew = now();
        call('PAGE_TRAFFIC_RENEW', { pageUrl: entry.pageUrl, permitId: entry.permitId }).catch(
          () => {},
        );
        return;
      }
      if (
        message.type === 'RELEASE' &&
        message.permitId === entry.permitId &&
        (message.status === 'cancelled' ||
          message.status === 'soft-limit' ||
          message.status === 0 ||
          (Number.isInteger(message.status) && message.status >= 100 && message.status <= 599))
      ) {
        const retryAfter =
          typeof message.retryAfter === 'string' && message.retryAfter.length <= 80
            ? message.retryAfter
            : undefined;
        release(entry, message.status, retryAfter);
      }
    }
    function disconnect() {
      for (const entry of entries.values()) {
        if (!entry.permitId) send('GRANT', { requestId: entry.id, ok: false });
        cancel(entry);
      }
      stopped = true;
      win.clearInterval(timer);
      timer = null;
      win.removeEventListener('message', onMessage);
      win.removeEventListener('pagehide', onPageHide);
      listeners.clear();
    }
    function onPageHide(event) {
      if (!event.persisted) disconnect();
      else
        for (const entry of entries.values())
          if (!entry.permitId) {
            send('GRANT', { requestId: entry.id, ok: false });
            cancel(entry);
          }
    }
    win.addEventListener('message', onMessage);
    win.addEventListener('pagehide', onPageHide);
    return {
      read,
      subscribe(listener) {
        if (typeof listener !== 'function') return () => {};
        listeners.add(listener);
        listener(read());
        return () => listeners.delete(listener);
      },
      refresh,
      disconnect,
    };
  }
  return { CHANNEL, profileRoute, create };
});
