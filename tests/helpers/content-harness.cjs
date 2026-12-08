'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const HANDLE = 'synthetic.creator';
const ORIGIN = 'https://www.tiktok.com';
const IDS = ['7410624923157916971', '7410624923157916972', '7410624923157916973'];
function item(index, overrides = {}) {
  const id = IDS[index];
  return {
    id,
    kind: 'video',
    url: `${ORIGIN}/@${HANDLE}/video/${id}`,
    description: ['Alpha reference', 'Beta reference', 'Gamma reference'][index],
    author: {
      id: '7101234567890123456',
      uniqueId: HANDLE,
      nickname: 'Synthetic creator',
      region: 'JP',
      regionSource: '公开作者数据字段',
      favorite: false,
    },
    favorite: false,
    createTime: [1725739200, 1725825600, 1725912000][index],
    duration: [42, 6, 18][index],
    stats: {
      views: [100, 900, 300][index],
      likes: [10, 90, 30][index],
      comments: 5,
      shares: 1,
      saves: 2,
    },
    cover: `${ORIGIN}/synthetic-cover-${index}.jpg`,
    downloadUrl: '',
    images: [],
    source: 'page-json',
    capturedAt: '2026-09-13T00:00:00.000Z',
    ...overrides,
  };
}
function cardsHTML(items) {
  return items
    .map(
      (record) =>
        `<div data-e2e="user-post-item" data-fixture-id="${record.id}" style="height:320px;overflow:hidden"><a href="${record.url}" style="display:block;height:270px;overflow:hidden"><img alt="${record.description}" src="${record.cover}"><strong data-e2e="video-views">${record.stats.views}</strong></a><p data-fixture-title>${record.description}</p></div>`,
    )
    .join('');
}
function harness({
  items = IDS.map((_, i) => item(i)),
  tab = 'Videos',
  trustedClicks = true,
  traffic = {},
} = {}) {
  const dom = new JSDOM(
    `<!doctype html><html><body>
    <main><section data-e2e="user-page"><h1 data-e2e="user-title">${HANDLE}</h1><h2 data-e2e="user-subtitle">Synthetic creator</h2>
    <div role="tablist"><button role="tab" data-e2e="videos-tab" aria-selected="${tab === 'Videos'}">Videos</button><button role="tab" data-e2e="liked-tab" aria-selected="${tab === 'Liked'}">Liked</button></div>
    <div data-e2e="user-post-item-list" style="display:grid;grid-template-columns:repeat(3,1fr)">${cardsHTML(items)}</div>
    </section></main></body></html>`,
    { url: `${ORIGIN}/@${HANDLE}`, runScripts: 'outside-only', pretendToBeVisual: true },
  );
  const { window } = dom,
    { document } = window;
  let recoveryNow = Date.now();
  window.Date.now = () => recoveryNow;
  document.hasFocus = () => true;
  const timers = new Map(),
    intervals = new Map(),
    messages = [],
    runtimeListeners = [],
    shadows = [],
    reloads = [];
  let timerId = 0;
  window.setTimeout = (fn, delay) => {
    const id = ++timerId;
    timers.set(id, { fn, delay });
    return id;
  };
  window.clearTimeout = (id) => timers.delete(id);
  window.setInterval = (fn, delay) => {
    const id = ++timerId;
    intervals.set(id, { fn, delay });
    return id;
  };
  window.clearInterval = (id) => intervals.delete(id);
  window.requestAnimationFrame = (fn) => window.setTimeout(fn, 0);
  window.cancelAnimationFrame = window.clearTimeout;
  // Timers and mutations are explicit so UI work cannot silently loop or depend on wall time.
  window.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  window.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  window.scrollTo = () => {};
  window.HTMLElement.prototype.scrollIntoView = function () {};
  const attachShadow = window.Element.prototype.attachShadow;
  window.Element.prototype.attachShadow = function (options) {
    const shadow = attachShadow.call(this, options);
    shadows.push(shadow);
    return shadow;
  };
  window.Element.prototype.getClientRects = function () {
    let current = this;
    while (current?.nodeType === 1) {
      if (
        current.hidden ||
        current.style?.display === 'none' ||
        current.getAttribute('aria-hidden') === 'true'
      )
        return [];
      current = current.parentElement;
    }
    return [
      { x: 300, y: 250, top: 250, left: 300, bottom: 550, right: 1000, width: 700, height: 300 },
    ];
  };
  window.Element.prototype.getBoundingClientRect = function () {
    return (
      this.getClientRects()[0] || {
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        bottom: 0,
        right: 0,
        width: 0,
        height: 0,
      }
    );
  };
  const stored = {
    items: [],
    authors: [],
    jobs: [],
    collection: {},
    regionResults: {},
    bridge: {
      connected: true,
      tools: { ffmpeg: true, ytDlp: true, codex: true },
      libraryPath: '/synthetic/library',
    },
  };
  const collections = [];
  let pageItems = [],
    pageAuthor = null;
  const reply = (message) => {
    if (message.type === 'INGEST') {
      pageItems = message.items;
      pageAuthor = message.author;
      return { ok: true };
    }
    if (message.type === 'PAGE_STATE')
      return {
        ok: true,
        items: pageItems,
        authors: pageAuthor ? [pageAuthor] : [],
        pageUrl: window.location.href,
        tabId: 1,
        favoriteIds: stored.items.filter((x) => x.favorite === true).map((x) => x.id),
        savedAuthors: stored.authors,
        jobs: stored.jobs,
        bridge: stored.bridge,
      };
    if (message.type === 'PAGE_ITEM_REGIONS')
      return {
        ok: true,
        regions: Object.fromEntries(
          message.ids.map((id) => [
            id,
            stored.itemRegions?.[id] || { code: null, status: 'missing' },
          ]),
        ),
      };
    if (message.type === 'PAGE_LIBRARY')
      return { ok: true, items: stored.items, authors: stored.authors, synced: true };
    if (message.type === 'PAGE_LIBRARY_UPDATE') {
      if (stored.failCategory) return { ok: false, error: '分类保存失败' };
      const entry =
        message.kind === 'item'
          ? stored.items.find((x) => x.id === message.id)
          : stored.authors.find((a) => a.uniqueId === message.id);
      if (!entry?.favorite) return { ok: false, error: '尚未收藏' };
      entry.category = message.patch.category;
      return { ok: true, items: stored.items, authors: stored.authors, synced: true };
    }

    if (message.type.startsWith('PAGE_RESEARCH_')) {
      if (stored.failResearch === message.type)
        return { ok: false, error: 'Synthetic research rejection' };
      if (message.type === 'PAGE_RESEARCH_MEDIA')
        return { ok: true, count: message.ids.length, resolved: message.ids.length };
      if (message.type === 'PAGE_RESEARCH_REGIONS')
        return {
          ok: true,
          users: message.users.map((user) => ({
            ...user,
            ...stored.regionResults[(user.handle || user.uniqueId).toLowerCase()],
          })),
        };
      if (message.type === 'PAGE_RESEARCH_START') {
        const job = {
          id: 'research-' + (stored.jobs.length + 1),
          type: 'research',
          scope: message.scope,
          mode: message.mode,
          authorHandle: window.location.pathname.match(/^\/@([^/]+)/)?.[1],
          itemIds: message.ids,
          status: 'queued',
        };
        stored.jobs.push(job);
        return { ok: true, jobs: [job] };
      }
      if (message.type === 'PAGE_RESEARCH_CANCEL') {
        stored.jobs = stored.jobs.map((job) =>
          job.id === message.jobId ? { ...job, status: 'cancelled' } : job,
        );
        return { ok: true };
      }
    }
    if (message.type === 'PAGE_SAVE_MEDIA') return stored.saveMedia?.(message) ?? { ok: true };
    if (message.type === 'PAGE_MEDIA_REFRESH')
      return stored.refreshMedia?.(message) ?? { ok: false, error: '没有新的地址' };
    if (message.type === 'PAGE_ACTION') {
      if (stored.failAction === message.action)
        return { ok: false, error: 'Synthetic backend rejection' };
      // Models the background without the local library: videos come back as a plan.
      if (message.action === 'DOWNLOAD' && stored.pageDownloads)
        return { ok: true, jobs: [], pageDownloads: stored.pageDownloads(message.ids) };
      const selected = [
        ...new Map(
          [...stored.items, ...pageItems]
            .filter((x) => message.ids?.includes(x.id))
            .map((x) => [x.id, x]),
        ).values(),
      ];
      if (message.action === 'SAVE_ITEMS') {
        const map = new Map(stored.items.map((x) => [x.id, x]));
        for (const record of selected)
          map.set(record.id, {
            ...record,
            ...map.get(record.id),
            favorite: true,
            ...(message.category !== undefined ? { category: message.category.trim() } : {}),
          });
        stored.items = [...map.values()];
      }
      const handle = window.location.pathname.match(/^\/@([^/]+)/)?.[1]?.toLowerCase();
      if (message.action === 'SAVE_AUTHOR' && pageAuthor) {
        const map = new Map(stored.authors.map((a) => [a.uniqueId.toLowerCase(), a]));
        map.set(handle, { ...map.get(handle), ...pageAuthor, favorite: true });
        stored.authors = [...map.values()];
      }
      if (message.action === 'UPDATE_AUTHOR') {
        if (
          typeof message.patch?.favorite !== 'boolean' ||
          !stored.authors.some((a) => a.uniqueId.toLowerCase() === handle)
        )
          return { ok: false, error: 'Synthetic invalid author favorite' };
        stored.authors = stored.authors.map((a) =>
          a.uniqueId.toLowerCase() === handle ? { ...a, favorite: message.patch.favorite } : a,
        );
      }
      if (message.action === 'UPDATE_ITEM')
        stored.items = stored.items.map((x) =>
          message.ids.includes(x.id) ? { ...x, ...message.patch } : x,
        );
      if (['DOWNLOAD', 'EXTRACT_FRAME'].includes(message.action))
        stored.jobs.push(
          ...selected.map((x) => ({
            id: 'synthetic-' + x.id,
            itemId: x.id,
            type: message.action === 'DOWNLOAD' ? 'download' : 'frame',
            status: 'queued',
          })),
        );
      // stored.offline models the background keeping edits in the browser until the local service returns.
      return {
        ok: true,
        items: stored.items,
        authors: stored.authors,
        jobs: stored.jobs,
        ...(stored.offline
          ? { synced: false, warning: '编辑已保存在浏览器，等待本地连接同步' }
          : { synced: true }),
      };
    }
    return { ok: true };
  };
  window.chrome = {
    runtime: {
      id: 'synthetic-extension',
      getURL: (value) => 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/' + value,
      sendMessage: async (message) => {
        messages.push(JSON.parse(JSON.stringify(message)));
        return reply(message);
      },
      onMessage: { addListener: (listener) => runtimeListeners.push(listener) },
    },
  };
  let trafficState = { pending: 0, cooldownUntil: 0, ...traffic };
  const trafficSubscribers = new Set();
  window.CanzhaoTrafficClient = {
    read: () => ({ ...trafficState }),
    subscribe: (fn) => {
      trafficSubscribers.add(fn);
      return () => trafficSubscribers.delete(fn);
    },
    refresh: async () => ({ ...trafficState }),
  };
  function setTraffic(patch) {
    trafficState = { ...trafficState, ...patch };
    for (const fn of trafficSubscribers) fn({ ...trafficState });
  }
  function publish(data) {
    window.dispatchEvent(
      new window.MessageEvent('message', {
        source: window,
        origin: ORIGIN,
        data: { pageUrl: window.location.href, ...data },
      }),
    );
  }
  // Exercise the real analysis panel with deterministic collector results. The
  // native scrolling/pagination controller has its own focused tests.
  window.CanzhaoCollection = {
    collect: async (options) => {
      const config = stored.collection[options.kind] || {};
      collections.push({
        kind: options.kind,
        author: JSON.parse(JSON.stringify(options.author)),
        itemId: options.itemId,
        limit: options.limit,
        signal: options.signal,
      });
      if (config.wait) await config.wait;
      if (config.error) throw Error(config.error);
      if (config.records)
        publish({
          channel: 'CANZHAO_CAPTURE_V1',
          items: config.records,
          author: config.records[0]?.author || options.author,
        });
      publish({
        channel: 'CANZHAO_RESEARCH_V1',
        kind: options.kind,
        target: {
          handle: options.author.uniqueId,
          authorId: options.author.id,
          itemId: options.itemId,
        },
        users: config.users || [],
        comments: config.comments || [],
        pagination: config.pagination,
      });
      await options.rescan();
      const snapshot = options.getSnapshot(),
        count = snapshot.count || 0;
      const coverage = {
        kind: options.kind,
        collected: count,
        count,
        limit: options.limit,
        expected: null,
        complete: false,
        status: count ? 'partial' : 'unavailable',
        reason: count ? 'Synthetic bounded sample' : 'Synthetic list unavailable',
        ...config.coverage,
      };
      options.onProgress(coverage);
      return coverage;
    },
  };
  window.eval(fs.readFileSync(path.resolve(__dirname, '../../extension/analysis-ui.js'), 'utf8'));
  window.eval(fs.readFileSync(path.resolve(__dirname, '../../extension/card-layout.js'), 'utf8'));
  window.eval(fs.readFileSync(path.resolve(__dirname, '../../extension/theme.js'), 'utf8'));
  let recoverySource = fs.readFileSync(
    path.resolve(__dirname, '../../extension/profile-recovery.js'),
    'utf8',
  );
  if (trustedClicks)
    recoverySource = recoverySource.replace('if (event.isTrusted) retry();', 'retry();');
  window.eval(recoverySource);
  window.eval(fs.readFileSync(path.resolve(__dirname, '../../extension/curation-ui.js'), 'utf8'));
  window.eval(fs.readFileSync(path.resolve(__dirname, '../../extension/library-ui.js'), 'utf8'));
  window.eval(fs.readFileSync(path.resolve(__dirname, '../../extension/search-users.js'), 'utf8'));
  window.eval(
    fs.readFileSync(path.resolve(__dirname, '../../extension/content-styles.js'), 'utf8'),
  );
  window.eval(fs.readFileSync(path.resolve(__dirname, '../../extension/region.js'), 'utf8'));
  window.eval(fs.readFileSync(path.resolve(__dirname, '../../extension/category-menu.js'), 'utf8'));
  window.eval(fs.readFileSync(path.resolve(__dirname, '../../extension/page-download.js'), 'utf8'));
  let source = fs.readFileSync(path.resolve(__dirname, '../../extension/content.js'), 'utf8');
  // JSDOM does not navigate documents; record the native reload boundary while
  // retaining the real button handler and its trusted-event requirement.
  window.__recordReload = () => reloads.push(window.location.href);
  source = source.replace('location.reload();', 'window.__recordReload();');
  // JSDOM cannot create trusted input events. Remove only this gate inside the test VM;
  // runtime source remains unchanged, and a separate test exercises the intact gate.
  if (trustedClicks)
    source = source.replace('if (event.isTrusted) action(event);', 'action(event);');
  window.eval(source);
  async function flush(limit = 30) {
    for (let i = 0; i < limit; i++) {
      await new Promise((resolve) => setImmediate(resolve));
      if (!timers.size) return;
      const batch = [...timers];
      timers.clear();
      for (const [, timer] of batch) await timer.fn();
    }
    throw Error(`Synthetic timer loop did not settle (${timers.size} callbacks remain)`);
  }
  async function capture(records = items) {
    publish({ channel: 'CANZHAO_CAPTURE_V1', items: records, author: records[0]?.author });
    await flush();
  }
  function roots() {
    return [document, ...shadows.filter((shadow) => shadow.host.isConnected)];
  }
  function all(selector) {
    return roots().flatMap((root) => [...root.querySelectorAll(selector)]);
  }
  function control(text, selector = 'button') {
    return all(selector).find(
      (node) =>
        node.textContent.trim() === text ||
        node.getAttribute('aria-label') === text ||
        node.title === text,
    );
  }
  function rescan() {
    for (const listener of runtimeListeners) listener({ type: 'RESCAN' }, {}, () => {});
  }
  async function selectTab(name) {
    for (const element of document.querySelectorAll('[role="tab"]'))
      element.setAttribute('aria-selected', String(element.textContent === name));
    document.querySelector(`[data-e2e="${name.toLowerCase()}-tab"]`)?.click();
    rescan();
    await flush();
  }
  async function navigate(handle, nextItems = []) {
    document.querySelector('[data-fixture-detail]')?.remove();
    document.querySelector('[data-e2e="user-page"]').hidden = false;
    window.history.pushState({}, '', `${ORIGIN}/@${handle}`);
    document.querySelector('[data-e2e="user-title"]').textContent = handle;
    document.querySelector('[data-e2e="user-post-item-list"]').innerHTML = cardsHTML(nextItems);
    rescan();
    await flush();
  }
  async function openDetail(record, { hideProfile = false } = {}) {
    document.querySelector('[data-fixture-detail]')?.remove();
    const detail = document.createElement('section');
    detail.setAttribute('data-fixture-detail', '');
    detail.innerHTML =
      '<div data-e2e="browse-video"></div><div class="fixture-DivMainContent"><div class="fixture-DivDescriptionContentWrapper" style="height:80px;overflow:hidden"><div data-fixture-caption-clip style="height:48px;overflow:hidden"><p data-e2e="browse-video-desc"></p></div></div><section data-fixture-comments>Native comments</section></div>';
    detail.querySelector('[data-e2e="browse-video-desc"]').textContent = record.description;
    document.body.append(detail);
    // TikTok often retains the original profile DOM behind its detail modal.
    document.querySelector('[data-e2e="user-page"]').hidden = hideProfile;
    window.history.pushState({}, '', record.url);
    rescan();
    await flush();
    return detail;
  }
  return {
    window,
    document,
    shadows,
    messages,
    stored,
    collections,
    reloads,
    all,
    control,
    roots,
    flush,
    capture,
    publish,
    rescan,
    selectTab,
    navigate,
    openDetail,
    items,
    setTraffic,
    advance: (milliseconds) => {
      recoveryNow += milliseconds;
    },
    tickIntervals: async () => {
      for (const timer of [...intervals.values()]) await timer.fn();
      await flush();
    },
    close: () => {
      timers.clear();
      intervals.clear();
      dom.window.close();
    },
    snapshot: () =>
      roots()
        .map((root) => root.innerHTML || root.documentElement.outerHTML)
        .join('\n'),
  };
}
module.exports = { harness, item, IDS, HANDLE, ORIGIN };
