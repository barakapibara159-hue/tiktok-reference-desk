(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CanzhaoTraffic = api;
})(typeof globalThis === 'object' ? globalThis : null, function () {
  'use strict';
  const DAY = 86400000;
  const route = (value) => {
    try {
      const u = new URL(value);
      return u.origin + u.pathname;
    } catch {
      return '';
    }
  };
  const ownerKey = (owner) =>
    JSON.stringify([
      owner.tabId ?? null,
      owner.documentId || '',
      owner.route || '',
      owner.requestId,
    ]);
  const sameOwner = (a, b) =>
    a.tabId === b.tabId && (a.documentId || '') === (b.documentId || '') && a.route === b.route;
  function retryDelay(value, now) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0)
      return Math.min(Number.MAX_SAFE_INTEGER - now, value * 1000);
    if (typeof value !== 'string' || value.length > 128) return null;
    const s = value.trim();
    if (/^\d+(?:\.\d+)?$/.test(s)) return retryDelay(Number(s), now);
    const date = Date.parse(s);
    return Number.isFinite(date) ? Math.max(0, date - now) : null;
  }

  function createScheduler(options = {}) {
    const now = options.now || Date.now,
      setTimer = options.setTimer || setTimeout;
    const clearTimer =
      options.clearTimer || (typeof clearTimeout === 'function' ? clearTimeout : () => {});
    const randomId = options.randomId || (() => globalThis.crypto.randomUUID());
    const maxActive = options.maxActive ?? 2,
      interval = options.minInterval ?? 1000,
      maxInterval = Math.max(interval, options.maxInterval ?? interval);
    const random = options.random || Math.random;
    // Spacing between request starts; a random point in [min, max] avoids a fixed beat.
    const spacing = () =>
      interval + Math.round((maxInterval - interval) * Math.min(1, Math.max(0, random())));
    const maxQueue = options.maxQueue ?? 64,
      ttl = options.ttl ?? 30000,
      aging = options.aging ?? 5000,
      queueTtl = options.queueTtl ?? 30000;
    const active = new Map(),
      retired = new Map(),
      queue = [];
    let cooldownUntil = 0,
      nextStartAt = 0,
      rateStrikes = 0,
      last429At = 0,
      errorStrikes = 0;
    let timer,
      pumping = false,
      persistTail = Promise.resolve(),
      stopped = false;
    const snapshot = () => ({
      version: 1,
      cooldownUntil,
      nextStartAt,
      rateStrikes,
      last429At,
      errorStrikes,
      active: [...active.values()].map(({ permitId, owner, expiresAt }) => ({
        permitId,
        owner,
        expiresAt,
      })),
      retired: [...retired.values()],
    });
    function retire(lease) {
      retired.set(lease.permitId, { ...lease, retiredUntil: now() + 5 * 60000 });
      while (retired.size > 128) retired.delete(retired.keys().next().value);
    }
    function persist() {
      const value = snapshot();
      const work = persistTail.then(() => options.save?.(value));
      persistTail = work.catch(() => {});
      return work;
    }
    function expire() {
      let changed = false;
      for (const [id, entry] of active)
        if (entry.expiresAt <= now()) {
          retire(entry);
          active.delete(id);
          changed = true;
        }
      for (const [id, entry] of retired)
        if (entry.retiredUntil <= now()) {
          retired.delete(id);
          changed = true;
        }
      if (changed) persist().catch(() => {});
      for (const entry of [...queue])
        if (entry.at + queueTtl <= now()) {
          queue.splice(queue.indexOf(entry), 1);
          entry.reject(Error('排队等待已超时，请稍后刷新重试'));
        }
    }
    function state() {
      expire();
      const retryAfterMs = Math.max(0, cooldownUntil - now());
      return {
        cooldownUntil,
        blockedUntil: cooldownUntil,
        retryAfterMs,
        queued: queue.length,
        active: active.size,
        message: retryAfterMs
          ? `TikTok 请求暂缓，约 ${Math.ceil(retryAfterMs / 1000)} 秒后继续`
          : queue.length
            ? `有 ${queue.length} 个请求正在排队`
            : active.size
              ? '正在读取公开页面'
              : '请求可用',
      };
    }
    function arm() {
      if (timer !== undefined) {
        clearTimer(timer);
        timer = undefined;
      }
      if (stopped) return;
      let at = Infinity;
      for (const item of active.values()) at = Math.min(at, item.expiresAt);
      for (const entry of queue) at = Math.min(at, entry.at + queueTtl);
      if (queue.length && active.size < maxActive)
        at = Math.min(at, Math.max(now(), nextStartAt, cooldownUntil));
      if (Number.isFinite(at)) {
        timer = setTimer(
          () => {
            timer = undefined;
            void pump();
          },
          Math.max(1, Math.min(2147483647, at - now())),
        );
        if (!queue.length) timer?.unref?.();
      }
    }
    const ready = Promise.resolve()
      .then(() => options.load?.())
      .then((saved) => {
        if (saved?.version === 1) {
          for (const [key, assign] of [
            ['cooldownUntil', (v) => (cooldownUntil = v)],
            ['nextStartAt', (v) => (nextStartAt = v)],
            ['last429At', (v) => (last429At = v)],
          ]) {
            if (Number.isSafeInteger(saved[key]) && saved[key] >= 0) assign(saved[key]);
          }
          rateStrikes = Math.min(8, Math.max(0, Number(saved.rateStrikes) || 0));
          errorStrikes = Math.min(4, Math.max(0, Number(saved.errorStrikes) || 0));
          for (const lease of (Array.isArray(saved.active) ? saved.active : []).slice(
            0,
            maxActive,
          )) {
            if (
              typeof lease.permitId === 'string' &&
              lease.owner &&
              typeof lease.owner.requestId === 'string'
            ) {
              if (lease.expiresAt > now())
                active.set(lease.permitId, {
                  ...lease,
                  expiresAt: Math.min(lease.expiresAt, now() + ttl),
                });
              else if (lease.expiresAt > now() - 5 * 60000) retire(lease);
            }
          }
          for (const lease of (Array.isArray(saved.retired) ? saved.retired : []).slice(0, 128))
            if (typeof lease.permitId === 'string' && lease.owner && lease.retiredUntil > now())
              retired.set(lease.permitId, lease);
        }
        arm();
      });
    async function pump() {
      await ready;
      if (pumping || stopped) return;
      pumping = true;
      try {
        expire();
        while (
          queue.length &&
          active.size < maxActive &&
          now() >= Math.max(nextStartAt, cooldownUntil)
        ) {
          // An older background tab gets its turn even if foreground requests
          // keep arriving. Within either class, preserve insertion order.
          const aged = queue.find((entry) => now() - entry.at >= aging);
          const entry = aged || queue.find((entry) => entry.priority) || queue[0];
          let valid = false;
          try {
            valid =
              (!options.validate || (await options.validate(entry.owner))) &&
              (!entry.valid || (await entry.valid()));
          } catch {}
          const index = queue.indexOf(entry);
          if (index < 0) continue;
          if (now() < Math.max(nextStartAt, cooldownUntil) || active.size >= maxActive) break;
          queue.splice(index, 1);
          if (entry.at + queueTtl <= now()) {
            entry.reject(Error('排队等待已超时，请稍后刷新重试'));
            continue;
          }
          if (!valid) {
            entry.reject(Error('页面已切换，请求已取消'));
            continue;
          }
          const permitId = randomId(),
            expiresAt = now() + ttl;
          const lease = { permitId, owner: entry.owner, expiresAt };
          active.set(permitId, lease);
          nextStartAt = now() + spacing();
          try {
            await persist();
            if (active.get(permitId) !== lease) entry.reject(Error('请求已取消'));
            else if (cooldownUntil > now()) {
              active.delete(permitId);
              await persist();
              entry.reject(Error('TikTok 请求暂缓，请等待冷却后刷新'));
            } else entry.resolve({ permitId, expiresAt });
          } catch (error) {
            active.delete(permitId);
            entry.reject(error);
          }
        }
      } finally {
        pumping = false;
        arm();
      }
    }
    async function acquire(owner, settings = {}) {
      await ready;
      if (stopped) throw Error('请求调度已关闭');
      expire();
      if (cooldownUntil > now())
        throw Error(
          `TikTok 请求暂缓，请在约 ${Math.ceil((cooldownUntil - now()) / 1000)} 秒后刷新`,
        );
      const key = ownerKey(owner);
      for (const lease of active.values())
        if (ownerKey(lease.owner) === key)
          return { permitId: lease.permitId, expiresAt: lease.expiresAt };
      const existing = queue.find((entry) => entry.key === key);
      if (existing) return existing.promise;
      if (queue.length >= maxQueue) throw Error('请求排队已满，请稍后再试');
      let resolve, reject;
      const promise = new Promise((yes, no) => {
        resolve = yes;
        reject = no;
      });
      queue.push({
        key,
        owner: { ...owner },
        priority: settings.priority === true,
        valid: settings.valid,
        at: now(),
        promise,
        resolve,
        reject,
      });
      void pump();
      return promise;
    }
    async function release(owner, permitId, status = 'cancelled', retryAfter) {
      await ready;
      expire();
      const lease = active.get(permitId) || retired.get(permitId);
      if (!lease || !sameOwner(lease.owner, owner))
        throw Error('请求许可不存在、已过期或不属于此页面');
      if (!(
        status === 'cancelled' ||
        status === 'soft-limit' ||
        status === 0 ||
        (Number.isInteger(status) && status >= 100 && status <= 599)
      ))
        throw Error('请求状态无效');
      active.delete(permitId);
      retired.delete(permitId);
      // 'soft-limit': HTTP 200 whose post list was empty without an end marker or
      // carried a non-zero status code. Treated as throttling, starting at 30 s.
      if (status === 429 || status === 'soft-limit') {
        rateStrikes = now() - last429At < 15 * 60000 ? Math.min(8, rateStrikes + 1) : 1;
        last429At = now();
        const supplied = status === 429 ? retryDelay(retryAfter, now()) : null;
        const delay =
          supplied === null
            ? Math.min(15 * 60000, (status === 429 ? 60000 : 30000) * 2 ** (rateStrikes - 1))
            : supplied;
        cooldownUntil = Math.max(
          cooldownUntil,
          Math.min(Number.MAX_SAFE_INTEGER, now() + Math.max(1000, Math.ceil(delay))),
        );
        // Native URLs can contain short-lived site signatures. Never retain
        // them through a long cooldown; a later refresh creates a new request.
        for (const entry of queue.splice(0))
          entry.reject(Error('TikTok 暂时限流，请等待后刷新生成新请求'));
      } else if (status === 0 || status >= 500) {
        errorStrikes = Math.min(4, errorStrikes + 1);
        cooldownUntil = Math.max(
          cooldownUntil,
          now() + Math.min(30000, 3000 * 2 ** (errorStrikes - 1)),
        );
      } else if (status >= 200 && status < 400) errorStrikes = 0;
      await persist();
      void pump();
      return state();
    }
    async function renew(owner, permitId) {
      await ready;
      expire();
      const lease = active.get(permitId);
      if (!lease || !sameOwner(lease.owner, owner))
        throw Error('请求许可不存在、已过期或不属于此页面');
      lease.expiresAt = now() + ttl;
      await persist();
      arm();
      return { ...state(), expiresAt: lease.expiresAt };
    }
    async function remove(test, includeActive = true) {
      await ready;
      for (const entry of [...queue])
        if (test(entry.owner)) {
          queue.splice(queue.indexOf(entry), 1);
          entry.reject(Error('页面请求已取消'));
        }
      if (includeActive) for (const [id, lease] of active) if (test(lease.owner)) active.delete(id);
      await persist();
      void pump();
      return state();
    }
    return {
      acquire,
      release,
      renew,
      status: async () => {
        await ready;
        void pump();
        return state();
      },
      cancel: (owner) =>
        remove(
          (candidate) => sameOwner(candidate, owner) && candidate.requestId === owner.requestId,
        ),
      cancelTab: (tabId, keepRoute, includeActive = true) =>
        remove(
          (owner) => owner.tabId === tabId && (!keepRoute || owner.route !== route(keepRoute)),
          includeActive,
        ),
      close: async () => {
        stopped = true;
        if (timer !== undefined) clearTimer(timer);
        for (const entry of queue.splice(0)) entry.reject(Error('请求调度已关闭'));
      },
      ready,
    };
  }

  function publicHtmlUrl(value) {
    try {
      const u = new URL(value);
      if (
        u.protocol !== 'https:' ||
        !['www.tiktok.com', 'tiktok.com'].includes(u.hostname) ||
        u.username ||
        u.password ||
        u.port ||
        u.search ||
        u.hash
      )
        return '';
      if (
        !/^\/(?:embed\/)?@[\w.-]{1,100}(?:\/(?:video|photo)\/\d{5,30})?\/?$/.test(u.pathname) ||
        (u.pathname.startsWith('/embed/') && /\/(video|photo)\//.test(u.pathname))
      )
        return '';
      return 'https://www.tiktok.com' + u.pathname.replace(/\/$/, '');
    } catch {
      return '';
    }
  }
  function createHtmlReader(options) {
    const scheduler = options.scheduler,
      fetchHtml = options.fetch,
      now = options.now || Date.now;
    const maxBytes = options.maxBytes ?? 4 * 1024 * 1024,
      totalLimit = options.totalBytes ?? 16 * 1024 * 1024;
    const maxEntries = options.maxEntries ?? 32,
      ttl = options.ttl ?? 30000;
    const randomId = options.randomId || (() => globalThis.crypto.randomUUID());
    const pending = new Map(),
      cache = new Map();
    let bytes = 0;
    const valid = async (owner) => !owner || !options.validate || (await options.validate(owner));
    function prune() {
      for (const [key, entry] of cache)
        if (entry.until <= now()) {
          cache.delete(key);
          bytes -= entry.bytes;
        }
    }
    function remember(key, text, size) {
      if (size > totalLimit) return;
      if (cache.has(key)) {
        bytes -= cache.get(key).bytes;
        cache.delete(key);
      }
      cache.set(key, { text, bytes: size, until: now() + ttl });
      bytes += size;
      while (bytes > totalLimit || cache.size > maxEntries) {
        const key = cache.keys().next().value;
        bytes -= cache.get(key).bytes;
        cache.delete(key);
      }
    }
    async function hasClients(flight) {
      for (const client of [...flight.clients]) {
        let current = false;
        try {
          current = await valid(client.owner);
        } catch {}
        if (!current) {
          flight.clients.delete(client);
          client.reject(Error('页面已切换，请求已取消'));
        }
      }
      return flight.clients.size > 0;
    }
    async function execute(flight) {
      let permit,
        status = 'cancelled',
        retryAfter,
        result,
        failure;
      try {
        permit = await scheduler.acquire(flight.owner, {
          priority: [...flight.clients].some((c) => c.owner?.priority),
          valid: () => hasClients(flight),
        });
        flight.permit = permit;
        if (!(await hasClients(flight))) throw Error('页面已切换，请求已取消');
        status = 0;
        const response = await fetchHtml(flight.url, {
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          signal: AbortSignal.timeout(12000),
        });
        status = Number.isInteger(response.status) ? response.status : response.ok ? 200 : 500;
        retryAfter = response.headers?.get?.('retry-after');
        if (!response.ok)
          throw Error(status === 429 ? 'TikTok 暂时限流，请等待后再试' : '公开页面暂时无法读取');
        if (Number(response.headers?.get?.('content-length')) > maxBytes)
          throw Error('公开页面内容过大');
        let text = '',
          size = 0;
        if (response.body?.getReader) {
          const reader = response.body.getReader(),
            decoder = new TextDecoder();
          try {
            while (true) {
              const part = await reader.read();
              if (part.done) break;
              size += part.value.byteLength;
              if (size > maxBytes) {
                await reader.cancel();
                throw Error('公开页面内容过大');
              }
              text += decoder.decode(part.value, { stream: true });
            }
            text += decoder.decode();
          } finally {
            reader.releaseLock();
          }
        } else {
          text = await response.text();
          size = new TextEncoder().encode(text).byteLength;
          if (size > maxBytes) throw Error('公开页面内容过大');
        }
        if (!text.trim()) throw Error('公开页面为空');
        remember(flight.url, text, size);
        await hasClients(flight);
        result = text;
      } catch (error) {
        failure = error;
      } finally {
        pending.delete(flight.url);
        if (permit) {
          try {
            await scheduler.release(flight.owner, permit.permitId, status, retryAfter);
          } catch {}
        }
        for (const client of flight.clients)
          failure ? client.reject(failure) : client.resolve(result);
      }
    }
    async function read(value, owner = null) {
      const url = publicHtmlUrl(value);
      if (!url) throw Error('只支持已核验的公开 TikTok 页面');
      if (!(await valid(owner))) throw Error('页面已切换，请求已取消');
      prune();
      const saved = cache.get(url);
      if (saved) {
        cache.delete(url);
        cache.set(url, saved);
        return saved.text;
      }
      let flight = pending.get(url),
        first = false;
      if (!flight) {
        first = true;
        flight = {
          url,
          clients: new Set(),
          owner: { tabId: null, route: '', requestId: 'html-' + randomId() },
        };
        pending.set(url, flight);
      }
      const result = new Promise((resolve, reject) =>
        flight.clients.add({ owner, resolve, reject }),
      );
      if (first) void execute(flight);
      return result;
    }
    async function cancelTab(tabId, keepRoute) {
      for (const flight of pending.values()) {
        for (const client of [...flight.clients])
          if (
            client.owner?.tabId === tabId &&
            (!keepRoute || client.owner.route !== route(keepRoute))
          ) {
            flight.clients.delete(client);
            client.reject(Error('页面请求已取消'));
          }
        // Once fetch has started retain its slot until the network settles;
        // dropping subscribers must not create extra real in-flight requests.
        if (!flight.clients.size && !flight.permit) await scheduler.cancel(flight.owner);
      }
    }
    return {
      read,
      cancelTab,
      inspect: () => {
        prune();
        return { cached: cache.size, bytes, pending: pending.size };
      },
    };
  }
  return { createScheduler, createHtmlReader, publicHtmlUrl, retryDelay, route };
});
