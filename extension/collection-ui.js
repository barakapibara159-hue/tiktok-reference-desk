(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CanzhaoCollection = api.create(root);
})(typeof window === 'object' ? window : null, function () {
  'use strict';
  const CAPS = Object.freeze({ posts: 3000, followers: 1000, comments: 3000 });
  const DEFAULTS = Object.freeze({ posts: 3000, followers: 200, comments: 1000 });
  function route(href) {
    try {
      const url = new URL(href),
        match = /^\/@([^/]+)(?:\/(video|photo)\/(\d+))?\/?$/.exec(url.pathname);
      if (url.protocol !== 'https:' || !/(^|\.)tiktok\.com$/.test(url.hostname) || !match)
        return null;
      return {
        key: url.origin + url.pathname.replace(/\/$/, ''),
        handle: decodeURIComponent(match[1]).toLowerCase(),
        itemId: match[3] || '',
      };
    } catch {
      return null;
    }
  }
  function coverage(snapshot, kind, limit) {
    const comments = Array.isArray(snapshot.comments) ? snapshot.comments : [];
    const observed =
      kind === 'comments' ? comments : kind === 'followers' ? snapshot.users : snapshot.items;
    const count = Array.isArray(observed)
      ? new Set(observed.map((item) => item.id || item.uniqueId || item.handle).filter(Boolean))
          .size
      : Number(snapshot.count) || 0;
    const rawPage = snapshot.pagination?.[kind] || snapshot.pagination;
    const pages = Array.isArray(rawPage) ? rawPage : rawPage ? [rawPage] : [];
    const page = [...pages]
      .reverse()
      .find((value) => value?.scope === kind && value.verifiedTarget === true);
    const expected =
      Number.isSafeInteger(snapshot.expected) && snapshot.expected >= 0
        ? snapshot.expected
        : Number.isSafeInteger(page?.total) && page.total >= 0
          ? page.total
          : null;
    const topLevelComplete = page?.hasMore === false;
    let repliesComplete = kind !== 'comments';
    if (kind === 'comments') {
      const children = new Map();
      for (const entry of comments)
        if (entry.parentId) children.set(entry.parentId, (children.get(entry.parentId) || 0) + 1);
      const top = comments.filter((entry) => !entry.parentId);
      repliesComplete = top.every(
        (entry) =>
          Number.isSafeInteger(entry.replyCount) &&
          entry.replyCount >= 0 &&
          (children.get(entry.id) || 0) >= entry.replyCount,
      );
    }
    const isTruncated = page?.isTruncated === true;
    const statusCode =
      Number.isSafeInteger(page?.statusCode) && page.statusCode >= 0 ? page.statusCode : null;
    const truncated =
      snapshot.truncated === true ||
      isTruncated ||
      pages.some((value) => value?.truncated === true);
    const followerShortfall = kind === 'followers' && expected !== null && count < expected;
    return {
      kind,
      count,
      collected: count,
      expected,
      limit,
      topLevelComplete,
      repliesComplete,
      isTruncated,
      statusCode,
      complete:
        topLevelComplete &&
        repliesComplete &&
        !truncated &&
        !statusCode &&
        !followerShortfall &&
        count <= limit,
    };
  }
  function create(win, testOptions = {}) {
    const doc = win.document;
    let active = false;
    const now = testOptions.now || Date.now;
    const pause =
      testOptions.pause || ((ms) => new Promise((resolve) => win.setTimeout(resolve, ms)));
    const visible = (element) =>
      !!element &&
      !!element.getClientRects().length &&
      !element.closest('[hidden],[aria-hidden="true"]');
    const firstVisible = (selector, root = doc) =>
      [...root.querySelectorAll(selector)].find(visible) || null;
    const isOwn = (element) => !!element.closest?.('[id^="canzhao-"],[data-canzhao-owned]');
    const nativeClick = (element) => {
      if (visible(element) && !isOwn(element)) {
        element.click();
        return true;
      }
      return false;
    };
    const nativeDialog = () =>
      [...doc.querySelectorAll('[role="dialog"],[data-e2e="follow-info-popup"]')].find(
        (element) =>
          visible(element) && !isOwn(element) && /followers|粉丝/i.test(element.textContent),
      ) || null;
    const commentsArea = () =>
      firstVisible(
        '[data-e2e="comment-list"],[class*="DivCommentListContainer"],[class*="DivCommentList"],[data-e2e="search-comment-container"]',
      );
    function scroller(element, boundary = null) {
      for (
        let current = element;
        current && current !== doc.body;
        current = current.parentElement
      ) {
        const overflow = win.getComputedStyle(current).overflowY;
        if (/(auto|scroll)/.test(overflow) && current.scrollHeight > current.clientHeight + 2)
          return current;
        if (current === boundary) break;
      }
      return boundary ? null : doc.scrollingElement || doc.documentElement;
    }
    function scrollTarget(kind) {
      if (kind === 'followers') {
        const dialog = nativeDialog();
        if (!dialog) return null;
        // TikTok's public user-secondary bundle attaches its bottom-load hook
        // directly to this native list (200px threshold, 200ms throttle).
        // Account rows can be clickable components rather than <a> elements.
        const nativeList = firstVisible('[class*="DivUserListContainer"]', dialog);
        if (nativeList) return nativeList;
        const accounts = [...dialog.querySelectorAll('a[href*="/@"]')].filter((element) => {
          if (!visible(element) || isOwn(element)) return false;
          try {
            const url = new URL(element.href, win.location.href);
            return url.origin === win.location.origin && /^\/@[\w.-]+\/?$/.test(url.pathname);
          } catch {
            return false;
          }
        });
        // The modal may contain an earlier scrollable tab strip or shell.
        // Follow the actual last account row to its nearest scrolling ancestor.
        const list = accounts.length ? scroller(accounts[accounts.length - 1], dialog) : null;
        return list || scroller(dialog, dialog) || dialog;
      }
      if (kind === 'comments') return commentsArea() ? scroller(commentsArea()) : null;
      return scroller(
        firstVisible('[data-e2e="user-post-item-list"],[data-e2e="user-post-item"]') || doc.body,
      );
    }
    function moveScroll(element, top) {
      const value = Math.max(
        0,
        Math.min(Math.max(0, element.scrollHeight - element.clientHeight), top),
      );
      // Real CSSOM scrolling causes the browser's native scroll/geometry events.
      // Dispatching an untrusted scroll or wheel event does not perform a scroll.
      if (typeof element.scrollTo === 'function') {
        try {
          element.scrollTo({ top: value, left: element.scrollLeft, behavior: 'instant' });
          return;
        } catch {
          /* Older engines use the scrollTop setter. */
        }
      }
      element.scrollTop = value;
    }
    async function collect({
      kind,
      author = {},
      itemId = '',
      limit,
      signal,
      onProgress = () => {},
      getSnapshot = () => ({}),
      rescan = () => {},
    } = {}) {
      const startedAt = new Date(now()).toISOString(),
        started = now();
      const initial = route(win.location.href);
      const targetHandle = String(author.uniqueId || author.handle || '')
        .replace(/^@/, '')
        .toLowerCase();
      const chosenLimit =
        Number.isSafeInteger(limit) && limit > 0
          ? Math.min(limit, CAPS[kind] || 0)
          : DEFAULTS[kind];
      let current = {
        kind,
        count: 0,
        collected: 0,
        expected: null,
        limit: chosenLimit || 0,
        complete: false,
        topLevelComplete: false,
        repliesComplete: kind !== 'comments',
      };
      const finish = (status, reason) => ({
        ...current,
        complete: status === 'complete' && current.complete,
        status,
        reason,
        startedAt,
        finishedAt: new Date(now()).toISOString(),
      });
      if (
        !CAPS[kind] ||
        !initial ||
        !targetHandle ||
        targetHandle !== initial.handle ||
        (kind === 'comments' ? initial.itemId !== String(itemId) || !itemId : !!initial.itemId)
      )
        return finish('unavailable', '请在对应账号主页或这条作品的详情页开始采集。');
      if (active) return finish('unavailable', '当前页面已有采集任务，请先停止或等待它完成。');
      active = true;
      const positions = new Map();
      let openedFollowersDialog = null;
      const remember = (element) => {
        if (element && !positions.has(element))
          positions.set(element, { left: element.scrollLeft, top: element.scrollTop });
      };
      remember(doc.scrollingElement || doc.documentElement);
      const cancelled = () => signal?.aborted || route(win.location.href)?.key !== initial.key;
      const safePause = async (ms) => {
        // Short slices keep stop/route changes responsive without touching requests.
        for (let elapsed = 0; elapsed < ms && !cancelled(); elapsed += 150)
          await pause(Math.min(150, ms - elapsed));
      };
      try {
        if (kind === 'posts') {
          const videos =
            firstVisible('[data-e2e="videos-tab"]') ||
            [...doc.querySelectorAll('[role="tab"]')].find(
              (element) =>
                visible(element) && /^(Videos|作品|视频)$/i.test(element.textContent.trim()),
            );
          if (videos && videos.getAttribute('aria-selected') !== 'true') {
            nativeClick(videos);
            await safePause(700);
          }
          const selected = firstVisible('[role="tab"][aria-selected="true"]');
          if (selected && /Liked|Reposts|喜欢|转发/i.test(selected.textContent))
            return finish('unavailable', '无法切回账号的作品列表，请先点 Videos 再开始。');
        }
        if (kind === 'followers' && !nativeDialog()) {
          const opener = firstVisible('[data-e2e="followers"]');
          if (!opener || !nativeClick(opener))
            return finish(
              'unavailable',
              '这个页面未提供可打开的公开粉丝列表；可手动打开粉丝列表后再试。',
            );
          await safePause(1200);
          openedFollowersDialog = nativeDialog();
          if (!openedFollowersDialog)
            return finish(
              'unavailable',
              '粉丝列表未打开，可能未公开或需要登录；可手动打开后再试。',
            );
        }
        if (kind === 'followers') {
          const dialog = nativeDialog();
          const tab = [
            ...(dialog?.querySelectorAll('[role="tab"],[data-e2e="followers-tab"]') || []),
          ].find(
            (element) =>
              visible(element) &&
              /^(Followers|粉丝)(\s*[\d,.万KM]+)?$/i.test(element.textContent.trim()),
          );
          if (tab && tab.getAttribute('aria-selected') !== 'true') {
            nativeClick(tab);
            await safePause(700);
          }
        }
        if (kind === 'comments' && !commentsArea()) {
          // These are site comment-open controls, never like/follow/share buttons.
          const opener = firstVisible('[data-e2e="browse-comment"],[data-e2e="comment-icon"]');
          if (opener) {
            nativeClick(opener);
            await safePause(900);
          }
          if (!commentsArea())
            return finish('unavailable', '未找到公开评论列表；请展开这条作品的评论后重试。');
        }
        let stale = 0,
          lastFingerprint = '',
          cycles = 0;
        const expanded = new WeakSet();
        while (now() - started < (kind === 'posts' ? 8 * 60 * 1000 : 4 * 60 * 1000)) {
          if (cancelled())
            return finish(
              'cancelled',
              signal?.aborted ? '已停止，保留此前采集到的数据。' : '页面已切换，已停止本次采集。',
            );
          await rescan();
          const snapshot = (await getSnapshot()) || {};
          current = coverage(snapshot, kind, chosenLimit);
          const fingerprint = JSON.stringify([
            current.count,
            current.expected,
            current.topLevelComplete,
            current.repliesComplete,
            snapshot.pagination,
          ]);
          const unchanged = fingerprint === lastFingerprint;
          lastFingerprint = fingerprint;
          onProgress({ ...current, status: 'collecting', reason: '', startedAt });
          if (cancelled())
            return finish(
              'cancelled',
              signal?.aborted ? '已停止，保留此前采集到的数据。' : '页面已切换，已停止本次采集。',
            );
          if (current.statusCode)
            return finish(
              current.count ? 'partial' : 'unavailable',
              `平台列表返回错误码 ${current.statusCode}，本次仅保留已读取的 ${current.count} 条数据，覆盖未完成。`,
            );
          if (current.isTruncated && current.topLevelComplete)
            return finish(
              'partial',
              `平台限制了公开列表的展示范围，已读取 ${current.count}${current.expected !== null ? ` / ${current.expected}` : ''} 条；这只是可访问样本。`,
            );
          if (
            kind === 'followers' &&
            current.topLevelComplete &&
            current.expected !== null &&
            current.count < current.expected
          )
            return finish(
              'partial',
              `公开粉丝列表已到底，但只读取 ${current.count} / ${current.expected} 条；本次按部分样本分析。`,
            );
          if (current.complete)
            return finish(
              'complete',
              kind === 'comments'
                ? '已读取当前公开评论及已声明的回复，分页已结束。'
                : '当前公开列表的分页已结束。',
            );
          if (current.count >= chosenLimit)
            return finish('partial', `已达到本次 ${chosenLimit} 条上限，这是样本，不能代表全部。`);
          if (kind === 'comments') {
            const area = commentsArea();
            const more = [
              ...(area?.querySelectorAll(
                'button,[role="button"],[data-e2e="view-more-1"],[data-e2e="view-more-2"]',
              ) || []),
            ].find(
              (element) =>
                visible(element) &&
                !isOwn(element) &&
                !expanded.has(element) &&
                /^(?:View\s+(?:\d+\s+|more\s+)?repl(?:y|ies)|View\s+\d+\s+more|查看(?:更多|\d+条?)?回复|展开(?:\d+条?)?回复)/i.test(
                  element.textContent.trim(),
                ),
            );
            if (more) {
              expanded.add(more);
              nativeClick(more);
              await safePause(800);
            }
          }
          const element = scrollTarget(kind);
          if (!element)
            return finish(
              current.count ? 'partial' : 'unavailable',
              '列表已关闭或页面结构不支持继续采集，已保留读到的数据。',
            );
          const bottom = Math.max(0, element.scrollHeight - element.clientHeight);
          // Long lists can require many scrolls before the native loading
          // sentinel is visible. Unchanged data above the bottom is not a stall.
          stale = unchanged && element.scrollTop >= bottom - 4 ? stale + 1 : 0;
          // Never scroll the profile behind a followers modal when its own list
          // has not become scrollable. Wait for native rendering instead.
          if (kind !== 'followers' || nativeDialog()?.contains(element)) {
            remember(element);
            if (kind === 'followers' && bottom > 0 && [2, 5, 8].includes(stale)) {
              // A request may have been loading when the first bottom event
              // fired. Leave the 200px loading zone and re-enter after its
              // native 200ms throttle, rather than emitting fake wheel events.
              moveScroll(element, Math.max(0, bottom - Math.max(280, element.clientHeight * 0.6)));
              await safePause(300);
              if (cancelled())
                return finish(
                  'cancelled',
                  signal?.aborted
                    ? '已停止，保留此前采集到的数据。'
                    : '页面已切换，已停止本次采集。',
                );
              if (element.isConnected !== false && nativeDialog()?.contains(element))
                moveScroll(element, Math.max(0, element.scrollHeight - element.clientHeight));
            } else
              moveScroll(
                element,
                Math.min(bottom, element.scrollTop + Math.max(element.clientHeight * 0.8, 480)),
              );
          }
          if (stale >= 12)
            return finish(
              current.count ? 'partial' : 'unavailable',
              current.isTruncated
                ? `平台限制了公开列表的展示范围，已读取 ${current.count}${current.expected !== null ? ` / ${current.expected}` : ''} 条；这只是可访问样本。`
                : current.topLevelComplete && !current.repliesComplete
                  ? '一级评论已到底，部分回复未公开或未能加载；本次仅分析已读取的评论。'
                  : '列表暂时没有加载出新数据，未取得完整分页结束证据；本次仅分析已读取的样本。',
            );
          await safePause(cycles++ === 0 ? 1200 : 900);
        }
        return finish('partial', '已达到本次采集时限，保留已读取的样本，可稍后继续。');
      } finally {
        // Do not move the user back after they navigate elsewhere.
        if (route(win.location.href)?.key === initial.key) {
          // Leave manually opened native dialogs alone. Close only the exact
          // dialog this collection opened, without using a global Escape key.
          if (openedFollowersDialog && nativeDialog() === openedFollowersDialog) {
            const close = [
              ...openedFollowersDialog.querySelectorAll(
                'button,[role="button"],[aria-label],[title],[data-e2e]',
              ),
            ].find((element) => {
              if (!visible(element) || isOwn(element)) return false;
              const label =
                element.getAttribute('aria-label') ||
                element.getAttribute('title') ||
                element.textContent.trim();
              return (
                /^(?:close(?: dialog)?|关闭)$/i.test(label) ||
                /^(?:close|close-icon|close-button|follow-popup-close)$/.test(
                  element.getAttribute('data-e2e') || '',
                )
              );
            });
            if (close && nativeClick(close)) await pause(150);
          }
          if (route(win.location.href)?.key === initial.key)
            for (const [element, position] of positions) {
              if (element.isConnected !== false) {
                element.scrollTop = position.top;
                element.scrollLeft = position.left;
              }
            }
        }
        active = false;
      }
    }
    return { collect, CAPS, DEFAULTS };
  }
  return { create, coverage, route, CAPS, DEFAULTS };
});
