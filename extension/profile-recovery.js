(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CanzhaoProfileRecovery = api;
})(typeof globalThis === 'object' ? globalThis : null, function () {
  'use strict';
  const STABLE_MS = 2000,
    COOLDOWN_MS = 30000;
  const own = (element) => !!element?.closest?.('[data-canzhao-owned],[id^="canzhao-"]');
  const words = (element) => (element?.textContent || '').replace(/\s+/g, ' ').trim();
  function visible(win, element) {
    if (
      !element?.isConnected ||
      own(element) ||
      !element.getClientRects().length ||
      element.closest('[hidden],[aria-hidden="true"]')
    )
      return false;
    const css = win.getComputedStyle(element);
    return css.display !== 'none' && css.visibility !== 'hidden' && css.visibility !== 'collapse';
  }
  function profileRoute(win) {
    try {
      const url = new URL(win.location.href),
        match = /^\/@([\w.-]+)\/?$/.exec(url.pathname);
      return url.protocol === 'https:' && /(^|\.)tiktok\.com$/.test(url.hostname) && match
        ? { key: url.origin + url.pathname.replace(/\/$/, ''), handle: match[1].toLowerCase() }
        : null;
    } catch {
      return null;
    }
  }
  function inspect(win, { scope = 'videos', checkPosts = false } = {}) {
    const doc = win.document,
      route = profileRoute(win),
      empty = { route, eligible: false, error: null, visiblePosts: 0, knownPosts: 0 };
    if (
      !route ||
      scope !== 'videos' ||
      [...doc.querySelectorAll('[role="dialog"],[aria-modal="true"]')].some((node) =>
        visible(win, node),
      )
    )
      return empty;
    const tabs = [
      ...doc.querySelectorAll(
        '[role="tab"][aria-selected="true"],[data-e2e$="-tab"][aria-selected="true"],[data-e2e$="-tab"][data-state="active"]',
      ),
    ].filter((node) => visible(win, node));
    // A default extension scope is not evidence of the native selected tab.
    const videos = (node) =>
      /^(?:videos?|作品|视频)$/i.test(words(node)) ||
      /^(?:videos|video)-tab$/.test(node.getAttribute('data-e2e') || '');
    if (!tabs.length || tabs.some((node) => !videos(node))) return empty;
    const selected = tabs[0];
    let visiblePosts = 0,
      knownPosts = 0;
    let area = selected.closest('[data-e2e="user-page"],main,[role="main"]');
    if (!area) {
      const name = [
        ...doc.querySelectorAll('[data-e2e="user-title"],[data-e2e="user-subtitle"]'),
      ].find((node) => visible(win, node));
      for (
        let parent = selected.parentElement, depth = 0;
        parent && parent !== doc.body && depth < 6;
        parent = parent.parentElement, depth++
      )
        if (name && parent.contains(name)) {
          area = parent;
          break;
        }
    }
    if (!area) return empty;
    let error = null;
    for (const button of area.querySelectorAll('button,[role="button"]')) {
      if (
        !visible(win, button) ||
        button.disabled ||
        !/^(?:Refresh|刷新|重试)$/i.test(words(button)) ||
        button.closest('aside,nav,header,footer,[role="dialog"],[aria-modal="true"]')
      )
        continue;
      for (
        let block = button.parentElement, depth = 0;
        block && depth < 5;
        block = block.parentElement, depth++
      ) {
        if (
          block === doc.body ||
          block === doc.documentElement ||
          block.tagName === 'MAIN' ||
          block.getAttribute('role') === 'main' ||
          block.contains(selected) ||
          own(block)
        )
          break;
        const text = words(block);
        if (text.length > 240) break;
        const parts = [block, ...block.querySelectorAll('h1,h2,h3,p,span,div')]
          .filter((node) => visible(win, node))
          .map(words);
        const title = parts.some(
          (value) =>
            /(?:^|\s)Something went wrong(?:[.!]?\s|$)/i.test(value) ||
            /^(?:出了点问题|出现错误|出错了)[！。!\s]*$/.test(value),
        );
        const description = parts.some(
          (value) =>
            /Please try again later[.!]?/i.test(value) ||
            /请稍后(?:再试|重试)|抱歉.{0,12}稍后再试/.test(value),
        );
        if (
          title &&
          description &&
          visible(win, block) &&
          !block.querySelector('a[href*="/video/"],a[href*="/photo/"]')
        ) {
          error = { block, button };
          break;
        }
      }
      if (error) break;
    }
    if (error || checkPosts)
      for (const anchor of area.querySelectorAll('a[href*="/video/"],a[href*="/photo/"]')) {
        if (own(anchor)) continue;
        let match;
        try {
          const url = new URL(anchor.href);
          match =
            url.origin === win.location.origin &&
            /^\/@([\w.-]+)\/(?:video|photo)\/(\d+)\/?$/.exec(url.pathname);
        } catch {
          continue;
        }
        if (
          !match ||
          match[1].toLowerCase() !== route.handle ||
          (!anchor.querySelector('img,video') && !anchor.closest('[data-e2e="user-post-item"]'))
        )
          continue;
        if (visible(win, anchor)) {
          visiblePosts++;
          knownPosts++;
        } else if (
          anchor.closest('[data-canzhao-filtered]') &&
          !anchor.closest('[hidden],[aria-hidden="true"]')
        )
          knownPosts++;
      }
    return { route, eligible: true, error, visiblePosts, knownPosts };
  }
  function create(
    win,
    {
      getScope = () => 'videos',
      isResearchActive = () => false,
      getTrafficState = () => ({}),
      onRetry = () => {},
      onRecovered = () => {},
      onChange = () => {},
      now = () => Date.now(),
    } = {},
  ) {
    const doc = win.document,
      attempts = new Map();
    let stopped = false,
      stable = null,
      currentRoute = '',
      hadError = false,
      notice = null,
      inClick = false,
      lastStamp = '',
      state = { active: false, status: 'idle', message: '', retryAfter: 0 };
    const foreground = () =>
      !doc.hidden &&
      doc.visibilityState !== 'hidden' &&
      (typeof doc.hasFocus !== 'function' || doc.hasFocus());
    function trafficGate() {
      const value = getTrafficState() || {},
        until = Number(value.cooldownUntil) || 0,
        seconds = Math.max(0, Math.ceil((until - now()) / 1000));
      return {
        blocked: seconds > 0 || Number(value.pending) > 0,
        seconds,
        message:
          seconds > 0
            ? `暂缓加载，${seconds} 秒后继续。`
            : Number(value.pending) > 0
              ? '作品正在排队载入，请稍候。'
              : '',
      };
    }
    const read = () => inspect(win, { scope: getScope(), checkPosts: hadError });
    function removeNotice() {
      notice?.host.remove();
      notice = null;
    }
    function emit(value) {
      state = value;
      const stamp = JSON.stringify(value);
      if (stamp !== lastStamp) {
        lastStamp = stamp;
        onChange({ ...state });
      }
    }
    function render(error) {
      if (!error?.block.isConnected) {
        removeNotice();
        return;
      }
      if (!notice) {
        const host = doc.createElement('div');
        host.setAttribute('data-canzhao-owned', '');
        host.id = 'canzhao-profile-recovery';
        host.style.cssText =
          'display:block;margin:10px 0;font:12px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;color:var(--canzhao-muted, #8a8b91);';
        const shadow = host.attachShadow({ mode: 'closed' }),
          style = doc.createElement('style');
        style.textContent =
          ':host{color:var(--canzhao-muted, #8a8b91)}.line{display:flex;align-items:center;justify-content:center;gap:8px;flex-wrap:wrap}button{font:inherit;color:var(--canzhao-accent, #fe2c55);background:transparent;border:0;padding:2px 4px;cursor:pointer}button:disabled{opacity:.55;cursor:default}';
        const line = doc.createElement('div'),
          text = doc.createElement('span'),
          button = doc.createElement('button');
        line.className = 'line';
        text.setAttribute('role', 'status');
        button.type = 'button';
        button.textContent = '重试载入';
        button.setAttribute('aria-label', '重试载入作品');
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          if (event.isTrusted) retry();
        });
        line.append(text, button);
        shadow.append(style, line);
        notice = { host, text, button };
      }
      if (error.block.nextSibling !== notice.host) error.block.after(notice.host);
      notice.text.textContent = state.message;
      notice.button.disabled =
        !!state.retryAfter || !foreground() || isResearchActive() || trafficGate().blocked;
      notice.button.title = state.retryAfter
        ? `${state.retryAfter} 秒后可重试`
        : '使用 TikTok 原生刷新';
    }
    function markAttempt(found, kind) {
      const time = now();
      attempts.set(found.route.key, { at: time });
      stable = null;
      hadError = true;
      emit({ active: true, status: 'retrying', message: '正在重新载入作品…', retryAfter: 30 });
      render(found.error);
      onRetry(kind);
    }
    function click(found, kind) {
      // Recheck foreground, collection and the live error immediately before click.
      const fresh = read();
      if (
        !foreground() ||
        isResearchActive() ||
        trafficGate().blocked ||
        !fresh.eligible ||
        fresh.route.key !== found.route.key ||
        fresh.knownPosts ||
        !fresh.error
      )
        return false;
      const previous = attempts.get(fresh.route.key);
      if (previous && now() - previous.at < COOLDOWN_MS) return false;
      markAttempt(fresh, kind);
      inClick = true;
      try {
        fresh.error.button.click();
      } finally {
        inClick = false;
      }
      return true;
    }
    function check(allowAuto = true) {
      if (stopped) return { ...state };
      const route = profileRoute(win);
      if (route?.key !== currentRoute) {
        currentRoute = route?.key || '';
        stable = null;
        hadError = false;
        removeNotice();
      }
      if (!foreground()) {
        stable = null;
        removeNotice();
        emit({ active: false, status: 'idle', message: '', retryAfter: 0 });
        return { ...state };
      }
      const found = read();
      if (!found.eligible) {
        stable = null;
        hadError = false;
        removeNotice();
        emit({ active: false, status: 'idle', message: '', retryAfter: 0 });
        return { ...state };
      }
      if (!found.error || found.knownPosts) {
        const recovered = hadError && !found.error && found.visiblePosts > 0;
        stable = null;
        removeNotice();
        emit({ active: false, status: 'idle', message: '', retryAfter: 0 });
        if (recovered) {
          hadError = false;
          onRecovered();
        }
        return { ...state };
      }
      hadError = true;
      const traffic = trafficGate();
      if (traffic.blocked) {
        stable = null;
        emit({
          active: true,
          status: 'paused',
          message: traffic.message,
          retryAfter: traffic.seconds,
        });
        render(found.error);
        return { ...state };
      }
      const previous = attempts.get(found.route.key),
        retryAfter = previous
          ? Math.max(0, Math.ceil((COOLDOWN_MS - (now() - previous.at)) / 1000))
          : 0;
      const ready = foreground() && !isResearchActive();
      if (!ready) stable = null;
      else if (!stable) stable = { at: now(), route: found.route.key };
      const status = previous ? 'error' : 'waiting';
      emit({
        active: true,
        status,
        message: previous
          ? '作品暂未载入，可稍后重试。'
          : ready
            ? '作品载入失败，准备重试…'
            : '作品载入失败，可稍后重试。',
        retryAfter,
      });
      render(found.error);
      if (allowAuto && ready && !previous && stable && now() - stable.at >= STABLE_MS)
        click(found, 'automatic');
      return { ...state };
    }
    function retry() {
      if (!foreground() || isResearchActive() || trafficGate().blocked) return false;
      check(false);
      const found = read();
      return state.active && click(found, 'manual');
    }
    function nativeClick(event) {
      if (
        stopped ||
        inClick ||
        !/^(?:Refresh|刷新|重试)$/i.test(words(event.target?.closest?.('button,[role="button"]')))
      )
        return;
      const found = read();
      if (found.eligible && !found.knownPosts && found.error?.button.contains(event.target))
        markAttempt(found, 'native');
    }
    const interval = win.setInterval(check, 500);
    doc.addEventListener('visibilitychange', check);
    doc.addEventListener('click', nativeClick, true);
    win.addEventListener('focus', check);
    win.addEventListener('blur', check);
    return {
      check,
      retry,
      state: () => ({ ...state }),
      disconnect() {
        stopped = true;
        win.clearInterval(interval);
        doc.removeEventListener('visibilitychange', check);
        doc.removeEventListener('click', nativeClick, true);
        win.removeEventListener('focus', check);
        win.removeEventListener('blur', check);
        removeNotice();
      },
    };
  }
  return { STABLE_MS, COOLDOWN_MS, profileRoute, inspect, create };
});
