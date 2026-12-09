(() => {
  'use strict';
  if (globalThis.__CANZHAO_CONTENT_V1__) return;
  globalThis.__CANZHAO_CONTENT_V1__ = true;
  const CHANNEL = 'CANZHAO_CAPTURE_V1';
  const records = new Map();
  const capturedPool = new Map();
  let currentRoute = location.pathname,
    currentScope = 'videos',
    clickedScope = '',
    visibleIds = new Set(),
    pendingReset = false;
  let ingestError = '',
    regionEvidence = null,
    regionReference = null,
    regionLookupStatus = '',
    regionLookupMessage = '';
  let routeGeneration = 0,
    regionLookupRoute = '',
    regionLookupRequest = null;
  const itemRegions = new Map();
  let itemRegionBusy = false,
    itemRegionRetryAt = 0;
  let author = null,
    ingestTimer = null,
    renderTimer = null,
    floating = null,
    minimized = false,
    profileBadge = null,
    filtersOpen = false;
  const selectedIds = new Set(),
    cardViews = new Map(),
    originalStyles = new Map(),
    cardFlowStyles = new Map(),
    itemCategories = new Map(),
    filteredCards = new Map();
  const cardLayout = globalThis.CanzhaoCardLayout?.create(window);
  let pageTheme = null,
    themeSwitchBusy = false;
  let profileRecovery = null;
  let searchUsers = null;
  const isUsersSearch = () => !!globalThis.CanzhaoSearchUsers?.route(window);
  const trafficClient = globalThis.CanzhaoTrafficClient;
  function trafficMessage() {
    const state = trafficClient?.read() || {};
    const seconds = Math.max(
      0,
      Math.ceil(((Number(state.cooldownUntil) || 0) - Date.now()) / 1000),
    );
    if (seconds) return `暂缓请求，${seconds} 秒后继续。`;
    return Number(state.pending) > 0 ? '作品正在排队载入…' : '';
  }
  let pageState = { favoriteIds: [], savedAuthors: [], jobs: [], bridge: {} },
    drawer = null,
    stateRequest = null,
    stateRefreshQueued = false,
    stateRevision = 0,
    lastStateAt = 0;
  const filters = {
    sort: 'original',
    direction: 'desc',
    days: 'all',
    kind: 'all',
    duration: 'all',
    query: '',
  };
  let layoutCards = [],
    toastText = '',
    toastError = false,
    uiBusy = false,
    pendingFavorite = null,
    extensionInvalid = false;
  const RELOAD_NOTICE = '插件已更新，刷新页面后再收藏。';
  let researchAbort = null;
  let researchData = { users: new Map(), comments: new Map(), pagination: {} };
  const safeText = (value, max = 4000) => (typeof value === 'string' ? value.slice(0, max) : '');
  const validId = (value) => typeof value === 'string' && /^\d{5,30}$/.test(value);
  const metric = (value) =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
  function parseCount(input) {
    if (typeof input !== 'string') return null;
    const match = /^(\d+(?:\.\d+)?)\s*([kmb万亿]?)$/i.exec(input.trim().replace(/[,\s]/g, ''));
    return match
      ? Number(match[1]) *
          ({ k: 1000, m: 1000000, b: 1e9, 万: 10000, 亿: 1e8 }[match[2].toLowerCase()] || 1)
      : null;
  }
  function safeUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password && url.href.length <= 12000
        ? url.href
        : '';
    } catch {
      return '';
    }
  }
  function authorValue(value) {
    if (!value || typeof value !== 'object') return null;
    const uniqueId = safeText(value.uniqueId, 128);
    const id = validId(value.id) ? value.id : '';
    if (!id && !uniqueId) return null;
    const region = safeText(value.region, 100) || null;
    return {
      id,
      uniqueId,
      nickname: safeText(value.nickname, 200),
      avatar: safeUrl(value.avatar),
      region,
      regionSource: region ? safeText(value.regionSource, 200) || '公开作者数据字段' : null,
    };
  }
  function profileHandle() {
    const handle = /^\/@([^/]+)\/?$/.exec(currentRoute)?.[1];
    try {
      return handle ? decodeURIComponent(handle).toLowerCase() : '';
    } catch {
      return '';
    }
  }
  function cleanRegionReference(value) {
    const handle = profileHandle();
    if (
      !value ||
      !handle ||
      value.source !== 'video-locationCreated' ||
      !/^[A-Z]{2}$/.test(value.code || '') ||
      !validId(value.itemId)
    )
      return null;
    if (
      safeText(value.authorHandle, 128).toLowerCase() !== handle ||
      author?.uniqueId?.toLowerCase() !== handle
    )
      return null;
    const sourceUrl = safeUrl(value.sourceUrl);
    let parsed;
    try {
      parsed = new URL(sourceUrl);
    } catch {
      return null;
    }
    const match = /^\/@([^/]+)\/(?:video|photo)\/(\d+)\/?$/.exec(parsed.pathname);
    try {
      if (
        parsed.hostname !== 'www.tiktok.com' ||
        !match ||
        decodeURIComponent(match[1]).toLowerCase() !== handle ||
        match[2] !== value.itemId
      )
        return null;
    } catch {
      return null;
    }
    return {
      code: value.code,
      source: value.source,
      sourceUrl,
      itemId: value.itemId,
      authorHandle: handle,
      createTime: metric(value.createTime),
      checkedAt: safeText(value.checkedAt, 50),
    };
  }
  // 头像机房只对当前主页这个号有意义。
  function avatarZone() {
    const handle = profileHandle();
    if (!handle || author?.uniqueId?.toLowerCase() !== handle || !author.avatar) return null;
    return globalThis.CanzhaoRegion?.avatarZone(author.avatar) || null;
  }
  function regionName(code) {
    if (!/^[A-Z]{2}$/.test(code || '')) return safeText(code, 100);
    const flag = String.fromCodePoint(...[...code].map((char) => 127397 + char.charCodeAt(0)));
    let name = code;
    try {
      name = new Intl.DisplayNames(['zh-CN'], { type: 'region' }).of(code) || code;
    } catch {}
    return `${flag} ${name}`;
  }
  async function requestRegionReference(manual = false) {
    const route = currentRoute,
      generation = routeGeneration,
      handle = profileHandle();
    if (!handle || !author || author.uniqueId.toLowerCase() !== handle || author.region) return;
    if (!manual && regionLookupRoute === route) return;
    if (regionLookupRequest?.generation === generation) return;
    if (![...records.values()].some((item) => item.author?.uniqueId?.toLowerCase() === handle)) {
      if (manual) {
        regionLookupMessage = '先在该达人的作品列表载入一条作品，再重新查询。';
        if (drawer?.view === 'region') renderRegionSource(drawer);
      }
      return;
    }
    const request = { route, generation };
    regionLookupRequest = request;
    regionLookupRoute = route;
    regionLookupStatus = 'loading';
    regionLookupMessage = '';
    renderControls();
    if (drawer?.view === 'region') renderRegionSource(drawer);
    try {
      if (manual) {
        const reset = pendingReset;
        pendingReset = false;
        const synced = await send({
          type: 'INGEST',
          items: [...records.values()],
          author,
          pageUrl: location.href,
          reset,
          scopeKey: `${currentRoute}::${currentScope}`,
        });
        if (!synced?.ok) throw Error(synced?.error || '页面同步失败，请刷新后重试');
      }
      if (generation !== routeGeneration || route !== location.pathname) return;
      const result = await pageSend({ type: 'PAGE_REGION', force: manual });
      if (
        generation !== routeGeneration ||
        route !== location.pathname ||
        handle !== profileHandle()
      )
        return;
      if (!result?.ok) throw Error(result?.error || '地区查询暂未完成');
      const reference = cleanRegionReference(result.reference);
      if (reference) regionReference = reference;
      regionLookupStatus = reference ? 'found' : 'unavailable';
      regionLookupMessage = reference
        ? ''
        : safeText(result.message, 500) || '这次作品详情没有返回地区，可稍后重新查询。';
    } catch (error) {
      if (generation !== routeGeneration || route !== location.pathname) return;
      regionLookupStatus = 'unavailable';
      regionLookupMessage = safeText(error.message, 500);
    } finally {
      if (regionLookupRequest === request) regionLookupRequest = null;
      if (generation === routeGeneration && route === location.pathname) {
        renderControls();
        if (drawer?.view === 'region') renderRegionSource(drawer);
      }
    }
  }
  function routeMatches(record) {
    const match = /^\/@([^/]+)(?:\/(video|photo)\/(\d+))?\/?$/.exec(location.pathname);
    if (!match) return true;
    if (match[3]) return record.id === match[3];
    if (
      currentScope === 'liked' ||
      currentScope === 'favorites' ||
      currentScope === 'visible-mixed'
    )
      return visibleIds.has(record.id);
    if (visibleIds.has(record.id)) return true;
    return record.author?.uniqueId?.toLowerCase() === decodeURIComponent(match[1]).toLowerCase();
  }
  function cleanRecord(value) {
    if (!value || !validId(value.id) || !['video', 'photo'].includes(value.kind)) return null;
    const sourceUrl = safeUrl(value.url);
    if (!sourceUrl) return null;
    const parsed = new URL(sourceUrl);
    if (
      !/(^|\.)tiktok\.com$/.test(parsed.hostname) ||
      !new RegExp(`/(video|photo)/${value.id}$`).test(parsed.pathname)
    )
      return null;
    const result = {
      id: value.id,
      kind: value.kind,
      url: sourceUrl,
      description: safeText(value.description),
      author: authorValue(value.author),
      createTime: metric(value.createTime),
      duration: metric(value.duration),
      isPinned: value.isPinned === true,
      stats: {},
      cover: safeUrl(value.cover),
      downloadUrl: safeUrl(value.downloadUrl),
      images: Array.isArray(value.images)
        ? value.images.slice(0, 100).map(safeUrl).filter(Boolean)
        : [],
      source: value.source === 'page-json' ? 'page-json' : 'page-dom',
      capturedAt: new Date().toISOString(),
    };
    for (const key of ['views', 'likes', 'comments', 'shares', 'saves'])
      result.stats[key] = metric(value.stats?.[key]);
    return result;
  }
  function resetRoute() {
    if (location.pathname === currentRoute) return false;
    researchAbort?.abort();
    researchAbort = null;
    researchData = { users: new Map(), comments: new Map(), pagination: {} };
    const routeOwner = (route) => /^\/@([^/]+)(?:\/|$)/.exec(route)?.[1]?.toLowerCase();
    const sameOwner =
      !!routeOwner(currentRoute) && routeOwner(currentRoute) === routeOwner(location.pathname);
    // A detail modal and its profile reuse one document. Keep that creator's
    // captured data for the return trip; only current-route records are rendered.
    const retained = sameOwner
      ? [...capturedPool.values(), ...records.values()].filter(
          (item) => item.author?.uniqueId?.toLowerCase() === routeOwner(location.pathname),
        )
      : [];
    const retainedAuthor = sameOwner ? author : null;
    const target = /^\/@([^/]+)\/(?:video|photo)\/(\d+)\/?$/.exec(location.pathname);
    const carried = target && (records.get(target[2]) || capturedPool.get(target[2]));
    const keep =
      carried?.author?.uniqueId?.toLowerCase() === target?.[1].toLowerCase() ? carried : null;
    clearPageUI();
    regionEvidence = null;
    regionReference = null;
    regionLookupStatus = '';
    regionLookupMessage = '';
    regionLookupRoute = '';
    regionLookupRequest = null;
    itemRegionRetryAt = 0;
    routeGeneration++;
    currentRoute = location.pathname;
    records.clear();
    capturedPool.clear();
    author = null;
    for (const item of retained) mergeRecord(item, capturedPool);
    if (retainedAuthor?.uniqueId?.toLowerCase() === routeOwner(currentRoute))
      author = retainedAuthor;
    if (keep) {
      records.set(keep.id, keep);
      capturedPool.set(keep.id, keep);
      author = keep.author;
    }
    currentScope = 'videos';
    clickedScope = '';
    visibleIds.clear();
    pendingReset = true;
    for (const badge of document.querySelectorAll('[data-canzhao-badge],[data-canzhao-multiple]'))
      badge.remove();
    scheduleIngest();
    renderFloating();
    return true;
  }
  function send(message) {
    const failed = (error) => {
      if (
        !globalThis.chrome?.runtime?.id ||
        /extension context invalidated|context invalidated/i.test(error?.message || '')
      ) {
        if (!extensionInvalid) {
          extensionInvalid = true;
          stateRevision++;
        }
        renderControls();
        renderNotices();
        return { ok: false, error: RELOAD_NOTICE };
      }
      return { ok: false, error: '插件暂时未响应，请稍后重试。' };
    };
    if (extensionInvalid) return Promise.resolve({ ok: false, error: RELOAD_NOTICE });
    try {
      return chrome.runtime.sendMessage(message).catch(failed);
    } catch (error) {
      return Promise.resolve(failed(error));
    }
  }
  function scheduleIngest() {
    clearTimeout(ingestTimer);
    if (isUsersSearch()) return;
    ingestTimer = setTimeout(() => {
      if (isUsersSearch()) return;
      const reset = pendingReset,
        generation = routeGeneration,
        route = currentRoute;
      pendingReset = false;
      void send({
        type: 'INGEST',
        items: [...records.values()],
        author,
        pageUrl: location.href,
        reset,
        scopeKey: `${currentRoute}::${currentScope}`,
      }).then((result) => {
        if (generation !== routeGeneration || route !== location.pathname) return;
        ingestError = result?.ok === false ? result.error || '同步失败，请刷新页面重试' : '';
        renderNotices();
        if (result?.ok) void requestRegionReference();
      });
    }, 250);
  }
  function mergeRecord(record, destination = records) {
    const previous = destination.get(record.id);
    if (!previous) {
      if (destination.size < 3000) destination.set(record.id, record);
      return;
    }
    const primary =
      previous.source === 'page-json' && record.source === 'page-dom' ? previous : record;
    const secondary = primary === previous ? record : previous;
    const merged = {
      ...secondary,
      ...primary,
      stats: {},
      author: primary.author || secondary.author,
    };
    for (const key of ['views', 'likes', 'comments', 'shares', 'saves'])
      merged.stats[key] = primary.stats[key] ?? secondary.stats[key] ?? null;
    for (const key of ['description', 'cover', 'downloadUrl'])
      merged[key] = primary[key] || secondary[key];
    for (const key of ['duration', 'createTime'])
      merged[key] = primary[key] ?? secondary[key] ?? null;
    if (!primary.images.length) merged.images = secondary.images;
    if (merged.author && secondary.author)
      merged.author = {
        ...secondary.author,
        ...merged.author,
        region: merged.author.region || secondary.author.region,
        regionSource: merged.author.regionSource || secondary.author.regionSource,
      };
    destination.set(record.id, merged);
  }
  window.addEventListener('message', (event) => {
    if (event.data?.channel === 'CANZHAO_RESEARCH_V1') {
      receiveResearch(event);
      return;
    }
    if (
      event.source !== window ||
      event.origin !== location.origin ||
      event.data?.channel !== CHANNEL
    )
      return;
    resetRoute();
    if (isUsersSearch()) return;
    const data = event.data;
    try {
      if (new URL(data.pageUrl).pathname !== currentRoute) return;
    } catch {
      return;
    }
    if (!Array.isArray(data.items) || data.items.length > 1500) return;
    refreshScope();
    for (const value of data.items) {
      const record = cleanRecord(value);
      if (record) {
        mergeRecord(record, capturedPool);
        if (routeMatches(record)) mergeRecord(record);
      }
    }
    const nextAuthor = authorValue(data.author),
      handle = /^\/@([^/]+)/.exec(currentRoute)?.[1];
    if (
      nextAuthor &&
      handle &&
      nextAuthor.uniqueId.toLowerCase() === decodeURIComponent(handle).toLowerCase()
    ) {
      const sameAccount =
        author?.uniqueId.toLowerCase() === nextAuthor.uniqueId.toLowerCase() &&
        !(author.id && nextAuthor.id && author.id !== nextAuthor.id);
      if (!sameAccount) author = nextAuthor;
      else {
        const previous = author;
        author = { ...previous, ...nextAuthor };
        for (const key of ['id', 'nickname', 'avatar'])
          author[key] = nextAuthor[key] || previous[key];
        if (!nextAuthor.region) {
          author.region = previous.region;
          author.regionSource = previous.regionSource;
        }
      }
    }
    const evidence = data.regionEvidence;
    if (
      evidence?.profileSeen === true &&
      safeText(evidence.handle, 128).toLowerCase() ===
        decodeURIComponent(handle || '').toLowerCase()
    ) {
      regionEvidence = {
        handle: safeText(evidence.handle, 128),
        sourcePath: safeText(evidence.sourcePath, 250),
        fields: (Array.isArray(evidence.fields) ? evidence.fields : [])
          .filter((f) => ['region', 'countryCode', 'country_code'].includes(f.key))
          .slice(0, 3)
          .map((f) => ({
            key: f.key,
            present: f.present === true,
            value: safeText(f.value, 100) || null,
          })),
        viewerRegion: safeText(evidence.viewerRegion, 100) || regionEvidence?.viewerRegion || null,
        checkedAt: safeText(evidence.checkedAt, 50),
      };
    }
    scheduleIngest();
    scheduleRender();
  });
  function receiveResearch(event) {
    const data = event.data;
    if (
      event.source !== window ||
      event.origin !== location.origin ||
      data?.channel !== 'CANZHAO_RESEARCH_V1'
    )
      return;
    try {
      if (new URL(data.pageUrl).pathname !== location.pathname) return;
    } catch {
      return;
    }
    resetRoute();
    const owner = /^\/@([^/]+)/.exec(currentRoute)?.[1]?.toLowerCase(),
      detailId = /\/(?:video|photo)\/(\d+)/.exec(currentRoute)?.[1];
    const target = data.target || {},
      sameOwner =
        (target.handle || '').toLowerCase() === owner ||
        (!!author?.id && target.authorId === author.id);
    if (['posts', 'followers'].includes(data.kind)) {
      if (!sameOwner || detailId) return;
    } else if (
      !['comments', 'replies'].includes(data.kind) ||
      !detailId ||
      target.itemId !== detailId
    )
      return;
    if (data.pagination?.verifiedTarget === true)
      researchData.pagination[data.kind] = data.pagination;
    for (const user of (Array.isArray(data.users) ? data.users : []).slice(0, 1000)) {
      const handle = safeText(user.handle || user.uniqueId, 128);
      if (!/^[\w.-]{1,128}$/.test(handle)) continue;
      if (researchData.users.size >= 3000 && !researchData.users.has(handle.toLowerCase())) break;
      researchData.users.set(handle.toLowerCase(), { ...user, handle, uniqueId: handle });
    }
    for (const comment of (Array.isArray(data.comments) ? data.comments : []).slice(0, 1000)) {
      if (!validId(comment.id) || comment.itemId !== detailId) continue;
      if (researchData.comments.size >= 3000 && !researchData.comments.has(comment.id)) break;
      researchData.comments.set(comment.id, { ...comment, text: safeText(comment.text, 1000) });
    }
  }
  function researchSnapshot(kind) {
    if (kind === 'posts') {
      const items = [...records.values()].filter(
        (x) => x.author?.uniqueId?.toLowerCase() === author?.uniqueId?.toLowerCase(),
      );
      return { count: items.length, items, pagination: researchData.pagination.posts };
    }
    const comments = [...researchData.comments.values()],
      users = [...researchData.users.values()];
    return {
      count: kind === 'followers' ? users.length : comments.length,
      users,
      comments,
      pagination: researchData.pagination[kind],
      replyPagination: researchData.pagination.replies,
    };
  }
  function countFrom(element, selectors) {
    for (const selector of selectors) {
      const value = parseCount(element.querySelector(selector)?.textContent || '');
      if (value !== null) return value;
    }
    return null;
  }
  function domAuthor() {
    const handle = /^\/@([^/]+)/.exec(location.pathname)?.[1];
    if (!handle) return null;
    const uniqueId = decodeURIComponent(handle);
    const region =
      document
        .querySelector('[data-e2e="user-region"],[data-e2e="user-country"]')
        ?.textContent?.trim() || null;
    return {
      id: '',
      uniqueId,
      nickname: document.querySelector('[data-e2e="user-subtitle"]')?.textContent?.trim() || '',
      avatar: safeUrl(document.querySelector('[data-e2e="user-avatar"] img')?.src),
      region,
      regionSource: region ? '主页公开地区标签' : null,
    };
  }
  function anchors() {
    return [...document.querySelectorAll('a[href*="/video/"],a[href*="/photo/"]')].slice(0, 3000);
  }
  function scopeLabel(element) {
    if (!element) return '';
    const marker = `${element.getAttribute('data-e2e') || ''} ${element.textContent || ''}`
      .trim()
      .toLowerCase();
    if (/liked-tab|^liked$|^喜欢$|^已赞$/.test(marker)) return 'liked';
    if (/favorites-tab|favorite-tab|^favorites$|^收藏$/.test(marker)) return 'favorites';
    if (/videos-tab|video-tab|^videos$|^视频$/.test(marker)) return 'videos';
    return '';
  }
  function refreshScope() {
    const listed = anchors().filter((anchor) => {
      const ownHidden = !!anchor.closest('[data-canzhao-filtered]');
      return (
        (ownHidden ||
          (anchor.getClientRects().length && !anchor.closest('[hidden],[aria-hidden="true"]'))) &&
        (ownHidden ||
          cardViews.has(anchor) ||
          anchor.querySelector('img,video,[data-e2e="video-views"]'))
      );
    });
    visibleIds = new Set(
      listed.map((anchor) => /\/(?:video|photo)\/(\d+)/.exec(anchor.href)?.[1]).filter(Boolean),
    );
    const selected = [
      ...document.querySelectorAll(
        '[role="tab"][aria-selected="true"],[data-e2e$="-tab"][aria-selected="true"],[data-e2e$="-tab"][data-state="active"]',
      ),
    ]
      .map(scopeLabel)
      .find(Boolean);
    const handle = /^\/@([^/]+)\/?$/.exec(currentRoute)?.[1];
    const mixed =
      handle &&
      listed.some((anchor) => {
        const creator = /\/@([^/]+)\/(?:video|photo)\//.exec(anchor.href)?.[1];
        return creator && creator.toLowerCase() !== handle.toLowerCase();
      });
    // DOM membership is a fallback when TikTok omits selected-tab attributes.
    const scope = selected || clickedScope || (mixed ? 'visible-mixed' : 'videos');
    if (scope === currentScope) return;
    clearPageUI();
    currentScope = scope;
    records.clear();
    pendingReset = true;
    for (const badge of document.querySelectorAll('[data-canzhao-badge],[data-canzhao-multiple]'))
      badge.remove();
  }
  function scanDOM() {
    resetRoute();
    if (searchUsers?.scan()) {
      floating?.host.remove();
      floating = null;
      return;
    }
    refreshScope();
    for (const record of capturedPool.values()) if (routeMatches(record)) mergeRecord(record);
    const domProfile = domAuthor();
    if (domProfile)
      author = author
        ? {
            ...domProfile,
            ...author,
            region: author.region || domProfile.region,
            regionSource: author.regionSource || domProfile.regionSource,
          }
        : domProfile;
    for (const anchor of anchors()) {
      let parsed;
      try {
        parsed = new URL(anchor.href);
      } catch {
        continue;
      }
      if (!/(^|\.)tiktok\.com$/.test(parsed.hostname)) continue;
      const match = /^\/@([^/]+)\/(video|photo)\/(\d+)\/?$/.exec(parsed.pathname);
      if (!match || !validId(match[3])) continue;
      const card =
        anchor.closest(
          '[data-e2e="user-post-item"],[data-e2e="recommend-list-item-container"],[data-e2e="search_top-item"]',
        ) || anchor;
      const img = anchor.querySelector('img'),
        video = anchor.querySelector('video'),
        time = card.querySelector('time[datetime]');
      const timestamp = time ? Date.parse(time.getAttribute('datetime')) / 1000 : null;
      const itemAuthor =
        author?.uniqueId?.toLowerCase() === decodeURIComponent(match[1]).toLowerCase()
          ? author
          : {
              id: '',
              uniqueId: decodeURIComponent(match[1]),
              nickname: '',
              avatar: '',
              region: null,
              regionSource: null,
            };
      const record = cleanRecord({
        id: match[3],
        kind: match[2],
        url: `${parsed.origin}${parsed.pathname.replace(/\/$/, '')}`,
        description: img?.alt || anchor.getAttribute('title') || '',
        author: itemAuthor,
        createTime: Number.isFinite(timestamp) ? timestamp : null,
        duration: Number.isFinite(video?.duration) ? video.duration : null,
        stats: {
          views: countFrom(card, ['[data-e2e="video-views"]', '[data-e2e="play-count"]']),
          likes: countFrom(card, ['[data-e2e="like-count"]']),
          comments: countFrom(card, ['[data-e2e="comment-count"]']),
          shares: countFrom(card, ['[data-e2e="share-count"]']),
          saves: countFrom(card, ['[data-e2e="collect-count"]']),
        },
        cover: img?.currentSrc || img?.src || video?.poster || '',
        downloadUrl: '',
        images: [],
        source: 'page-dom',
      });
      if (record && routeMatches(record)) mergeRecord(record);
    }
    profileRecovery?.check(false);
    scheduleIngest();
    scheduleRender();
  }
  const formatCount = (value) =>
    value === null || value === undefined
      ? '—'
      : Math.abs(value) < 10000
        ? new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 }).format(value)
        : // From 100万 up the decimal is dropped so a value still fits its fifth of a narrow card.
          new Intl.NumberFormat('zh-CN', {
            notation: 'compact',
            maximumFractionDigits: Math.abs(value) < 1e6 ? 1 : 0,
          }).format(value);
  const formatDate = (value) =>
    value
      ? new Date(value * 1000).toLocaleString('zh-CN', {
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        })
      : '发布时间未知';
  const formatDuration = (value) =>
    value === null || value === undefined
      ? '时长未知'
      : `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, '0')}`;
  // Shadow-DOM styles live in content-styles.js; light defaults keep tests and fallbacks readable.
  const STYLES = globalThis.CanzhaoContentStyles || {};
  const BASE_CSS = STYLES.base || '';
  function node(tag, text, attrs = {}) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
    return el;
  }
  function button(label, action, attrs = {}) {
    const el = node('button', label, { type: 'button', ...attrs });
    el.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.isTrusted) action(event);
    });
    return el;
  }
  async function pageSend(message) {
    return send({ ...message, pageUrl: location.href });
  }
  function statusMessage() {
    return extensionInvalid
      ? RELOAD_NOTICE
      : toastError
        ? toastText
        : ingestError || trafficMessage() || toastText;
  }
  function reloadPage() {
    location.reload();
  }
  function renderNotices() {
    if (floating) {
      const message = floating.shadow.querySelector('.message');
      message.textContent = statusMessage();
      message.classList.toggle('danger', extensionInvalid || toastError);
      floating.shadow.querySelector('.reload-context').hidden = !extensionInvalid;
    }
    if (profileBadge) {
      const message = profileBadge.shadow.querySelector('.traffic-status');
      message.textContent = !floating || extensionInvalid || toastError ? statusMessage() : '';
      message.hidden = !message.textContent;
      message.classList.toggle('danger', extensionInvalid || toastError);
      message.style.color =
        extensionInvalid || toastError
          ? 'var(--canzhao-danger, #e5302f)'
          : 'var(--canzhao-muted, #8a8b91)';
      profileBadge.shadow.querySelector('.reload-context').hidden = !extensionInvalid;
    }
  }
  // True while the page an async step started on is still the current one.
  function samePage(route, generation) {
    return route === currentRoute && route === location.pathname && generation === routeGeneration;
  }
  function showMessage(text, error = false) {
    toastText = text || '';
    toastError = error;
    renderNotices();
  }
  // Views relative to this account's loaded median; like rate = likes / views.
  // Needs at least 8 loaded works with views, otherwise no multiple is shown.
  function accountBaseline() {
    const handle = profileHandle();
    const own = [...records.values()].filter(
      (r) => !handle || r.author?.uniqueId?.toLowerCase() === handle,
    );
    const views = own
      .map((r) => r.stats?.views)
      .filter((v) => Number.isFinite(v) && v >= 0)
      .sort((a, b) => a - b);
    const rates = own
      .filter((r) => Number.isFinite(r.stats?.likes) && r.stats?.views > 0)
      .map((r) => r.stats.likes / r.stats.views)
      .sort((a, b) => a - b);
    const mid = (list) =>
      list.length
        ? list.length % 2
          ? list[(list.length - 1) / 2]
          : (list[list.length / 2 - 1] + list[list.length / 2]) / 2
        : null;
    return {
      known: views.length,
      total: own.length,
      medianViews: views.length >= 8 ? mid(views) : null,
      medianRate: rates.length >= 8 ? mid(rates) : null,
    };
  }
  function renderPerf(view, item, baseline) {
    const views = item.stats?.views,
      likes = item.stats?.likes,
      tips = [];
    let multiple = '',
      level = '';
    if (baseline.medianViews > 0 && Number.isFinite(views)) {
      const ratio = views / baseline.medianViews;
      multiple = ratio >= 10 ? `${Math.round(ratio)}×` : `${ratio.toFixed(1)}×`;
      level = ratio >= 10 ? 'hot' : ratio >= 2 ? 'up' : '';
      tips.push(
        `封面角标 ${multiple}：播放是已读取 ${baseline.known} 条作品中位数 ${formatCount(baseline.medianViews)} 的 ${multiple.slice(0, -1)} 倍`,
      );
    }
    const rate = views > 0 && Number.isFinite(likes) ? (likes / views) * 100 : null;
    const text =
      rate !== null
        ? `赞 ${rate >= 10 ? rate.toFixed(0) : rate.toFixed(1)}%`
        : multiple
          ? '赞 —'
          : '';
    if (rate !== null) tips.push('点赞率 = 点赞 ÷ 播放');
    // The cover badge ignores the pointer so the native cover still opens the
    // video; its explanation lives on the like-rate text below.
    const stamp = `${multiple}|${level}|${text}|${tips.join('；')}`;
    if (view.perfStamp === stamp) return;
    view.perfStamp = stamp;
    view.multipleLabel.textContent = multiple;
    view.multipleLabel.className = `m${level ? ' ' + level : ''}`;
    view.multiple.style.display = multiple ? 'block' : 'none';
    view.perf.replaceChildren(...(text ? [node('span', text, { class: 'rate' })] : []));
    view.perf.title = tips.join('；');
  }
  const cleanCategory = (value) =>
    typeof value === 'string' ? value.replace(/\0/g, '').trim().slice(0, 80).trim() : '';
  function rememberCategories(list) {
    if (!Array.isArray(list)) return;
    for (const value of list)
      if (value?.id && Object.hasOwn(value, 'category'))
        itemCategories.set(String(value.id), cleanCategory(value.category));
  }
  // Hashtags stay in the original text, only visually quieter.
  function captionNodes(text) {
    return String(text)
      .split(/(#[^\s#]+)/)
      .filter(Boolean)
      .map((part) =>
        part.startsWith('#') && part.length > 1
          ? node('span', part, { class: 'tag' })
          : document.createTextNode(part),
      );
  }
  function favoriteLabel(kind, id, saved) {
    if (pendingFavorite?.kind === kind && (kind === 'author' || pendingFavorite.ids.includes(id)))
      return pendingFavorite.favorite ? '收藏中…' : '取消中…';
    return kind === 'author' ? (saved ? '★ 已收藏' : '☆ 收藏达人') : saved ? '★ 已收藏' : '☆ 收藏';
  }
  function clearPageUI() {
    cardLayout?.update([]);
    for (const [element, styles] of originalStyles) {
      element.style.order = styles.order;
      element.style.display = styles.display;
      element.removeAttribute('data-canzhao-filtered');
    }
    originalStyles.clear();
    filteredCards.clear();
    closeCategoryMenu();
    for (const view of cardViews.values()) {
      view.top.remove();
      view.badge.remove();
      view.multiple.remove();
      view.place.remove();
    }
    cardViews.clear();
    layoutCards = [];
    selectedIds.clear();
    for (const [element, style] of cardFlowStyles) {
      for (const [key, value] of Object.entries(style)) element.style[key] = value;
    }
    cardFlowStyles.clear();
    profileBadge?.host.remove();
    profileBadge = null;
    filtersOpen = false;
    Object.assign(filters, {
      sort: 'original',
      direction: 'desc',
      days: 'all',
      kind: 'all',
      duration: 'all',
      query: '',
      outlier: false,
    });
    if (floating) {
      floating.host.remove();
      floating = null;
    }
    closeDrawer();
    toastText = '';
    toastError = false;
    lastStateAt = 0;
  }
  function cardElement(anchor) {
    const known = anchor.closest(
      '[data-e2e="user-post-item"],[data-e2e="recommend-list-item-container"],[data-e2e="search_top-item"]',
    );
    let candidate = known || anchor;
    for (
      let depth = 0;
      candidate?.parentElement && depth < 5;
      depth++, candidate = candidate.parentElement
    ) {
      const parent = candidate.parentElement;
      if (
        ['grid', 'inline-grid', 'flex', 'inline-flex'].includes(getComputedStyle(parent).display)
      ) {
        const siblings = [...parent.children].filter(
          (el) => el === candidate || el.querySelector('a[href*="/video/"],a[href*="/photo/"]'),
        );
        if (siblings.length > 1 || parent.getAttribute('data-e2e') === 'user-post-item-list')
          return { element: candidate, grid: parent, sortable: true };
      }
      if (candidate === document.body || candidate.getAttribute('role') === 'main') break;
    }
    return { element: known || anchor, grid: null, sortable: false };
  }
  function visibleCards() {
    const cards = [],
      seen = new Set();
    if (/^\/@[^/]+\/(?:video|photo)\/\d+/.test(currentRoute)) return cards;
    for (const anchor of anchors()) {
      const id = /\/(?:video|photo)\/(\d+)/.exec(anchor.href)?.[1],
        item = records.get(id);
      const ownHidden = anchor.closest('[data-canzhao-filtered]'),
        knownView = cardViews.get(anchor);
      // TikTok may unmount media or mark it aria-hidden when our filter hides a card.
      // Keep those cards in the filter set so a later scan cannot restore them accidentally.
      if (
        !item ||
        (!knownView && !ownHidden && !anchor.querySelector('img,video,[data-e2e="video-views"]'))
      )
        continue;
      if (
        !ownHidden &&
        (anchor.closest('[hidden],[aria-hidden="true"]') || !anchor.getClientRects().length)
      )
        continue;
      const info = cardElement(anchor);
      if (seen.has(info.element)) continue;
      seen.add(info.element);
      cards.push({ ...info, anchor, item });
    }
    // TikTok's virtualized grid can unmount the link inside a card we hid
    // (it has no size). Keep such cards in the set so they stay hidden instead
    // of flashing back on the next scan, until the filter changes.
    for (const [element, id] of filteredCards) {
      const item = records.get(id);
      if (
        seen.has(element) ||
        !item ||
        !element.isConnected ||
        !element.hasAttribute('data-canzhao-filtered')
      )
        continue;
      const grid = element.parentElement,
        sortable =
          !!grid &&
          ['grid', 'inline-grid', 'flex', 'inline-flex'].includes(getComputedStyle(grid).display);
      seen.add(element);
      cards.push({ element, grid: sortable ? grid : null, sortable, anchor: null, item });
    }
    return cards;
  }
  // Cached per layout pass so the ≥2× filter does not rescan every record per card.
  let filterBaseline = { medianViews: null };
  function matchesFilters(item) {
    if (
      filters.outlier &&
      !(
        filterBaseline.medianViews > 0 &&
        Number.isFinite(item.stats?.views) &&
        item.stats.views / filterBaseline.medianViews >= 2
      )
    )
      return false;
    if (
      filters.query &&
      !`${item.description} ${item.author?.uniqueId || ''}`
        .toLowerCase()
        .includes(filters.query.toLowerCase())
    )
      return false;
    if (filters.kind !== 'all' && item.kind !== filters.kind) return false;
    if (
      filters.days !== 'all' &&
      (!item.createTime || item.createTime < Date.now() / 1000 - Number(filters.days) * 86400)
    )
      return false;
    if (
      filters.duration === 'short' &&
      (item.duration === null || item.duration > 15 || item.kind !== 'video')
    )
      return false;
    if (
      filters.duration === 'medium' &&
      (item.duration === null || item.duration <= 15 || item.duration > 60 || item.kind !== 'video')
    )
      return false;
    if (
      filters.duration === 'long' &&
      (item.duration === null || item.duration <= 60 || item.kind !== 'video')
    )
      return false;
    return true;
  }
  function sortValue(item) {
    if (filters.sort === 'createTime' || filters.sort === 'duration') return item[filters.sort];
    if (filters.sort === 'engagement')
      return item.stats.views > 0 && item.stats.likes !== null
        ? item.stats.likes / item.stats.views
        : null;
    return item.stats[filters.sort];
  }
  function applyLayout() {
    filterBaseline = accountBaseline();
    if (filters.outlier && !(filterBaseline.medianViews > 0)) filters.outlier = false;
    layoutCards = visibleCards();
    const activeElements = new Set(layoutCards.map((card) => card.element));
    for (const [element, styles] of originalStyles)
      if (!activeElements.has(element)) {
        element.style.order = styles.order;
        element.style.display = styles.display;
        element.removeAttribute('data-canzhao-filtered');
        originalStyles.delete(element);
        filteredCards.delete(element);
      }
    const groups = new Map();
    for (const card of layoutCards) {
      if (!originalStyles.has(card.element))
        originalStyles.set(card.element, {
          order: card.element.style.order,
          display: card.element.style.display,
        });
      const original = originalStyles.get(card.element),
        matches = matchesFilters(card.item);
      card.element.style.display = matches ? original.display : 'none';
      card.element.toggleAttribute('data-canzhao-filtered', !matches);
      if (matches) filteredCards.delete(card.element);
      else filteredCards.set(card.element, card.item.id);
      if (!matches) selectedIds.delete(card.item.id);
      if (card.sortable) {
        if (!groups.has(card.grid)) groups.set(card.grid, []);
        groups.get(card.grid).push(card);
      }
    }
    for (const group of groups.values()) {
      const ranked = [...group].sort((a, b) => {
        const x = sortValue(a.item),
          y = sortValue(b.item);
        if (x === null || x === undefined) return y === null || y === undefined ? 0 : 1;
        if (y === null || y === undefined) return -1;
        return (x - y) * (filters.direction === 'asc' ? 1 : -1);
      });
      const ranks = new Map(ranked.map((card, index) => [card.element, String(index + 1)]));
      for (const card of group)
        card.element.style.order =
          filters.sort === 'original'
            ? originalStyles.get(card.element).order
            : ranks.get(card.element);
    }
    const activeIds = new Set(layoutCards.map((card) => card.item.id));
    const detailId = /^\/@[^/]+\/(?:video|photo)\/(\d+)/.exec(currentRoute)?.[1];
    if (detailId && records.has(detailId)) activeIds.add(detailId);
    for (const id of selectedIds) if (!activeIds.has(id)) selectedIds.delete(id);
  }
  function renderBadges() {
    if (!document.body) return;
    const active = new Set(layoutCards.map((card) => card.anchor));
    for (const [anchor, view] of cardViews)
      if (!anchor.isConnected || !records.has(view.id) || !active.has(anchor)) {
        if (categoryMenuUI?.isOpenFor(view)) closeCategoryMenu();
        view.top.remove();
        view.badge.remove();
        view.multiple.remove();
        view.place.remove();
        cardViews.delete(anchor);
      }
    const elements = new Set(layoutCards.map((card) => card.element));
    for (const [element, style] of cardFlowStyles)
      if (!elements.has(element)) {
        for (const [key, value] of Object.entries(style)) element.style[key] = value;
        cardFlowStyles.delete(element);
      }
    const baseline = accountBaseline();
    for (const { anchor, item, element } of layoutCards) {
      if (!anchor) continue; // a hidden card whose native link TikTok unmounted
      let view = cardViews.get(anchor);
      if (
        view &&
        (view.id !== item.id ||
          !view.top.isConnected ||
          !view.badge.isConnected ||
          !view.multiple.isConnected ||
          !view.place.isConnected)
      ) {
        if (categoryMenuUI?.isOpenFor(view)) closeCategoryMenu();
        view.top.remove();
        view.badge.remove();
        view.multiple.remove();
        view.place.remove();
        cardViews.delete(anchor);
        view = null;
      }
      if (!view) {
        // Keep the native media and title intact. Our footer occupies its own space.
        // Restore these exact inline values when the card leaves; the cover badge
        // needs a positioned card, so static cards become relative meanwhile.
        if (!cardFlowStyles.has(element)) {
          cardFlowStyles.set(element, {
            height: element.style.height,
            overflow: element.style.overflow,
            position: element.style.position,
          });
          if (['static', ''].includes(getComputedStyle(element).position))
            element.style.position = 'relative';
        }
        element.style.height = 'auto';
        element.style.overflow = 'visible';
        const top = node('div', undefined, {
          'data-canzhao-owned': '',
          'data-canzhao-controls': item.id,
        });
        top.style.cssText = 'display:block;position:relative;width:100%;margin:6px 0 10px;';
        const shadow = top.attachShadow({ mode: 'closed' });
        shadow.innerHTML = `<style>${BASE_CSS}${STYLES.cardRow}</style><div class="row"></div><div class="cat"></div>`;
        const check = button(
          '□',
          () => {
            selectedIds.has(item.id) ? selectedIds.delete(item.id) : selectedIds.add(item.id);
            renderControls();
          },
          {
            role: 'checkbox',
            'aria-label': `勾选作品 ${item.id}`,
            class: 'check',
            'aria-checked': 'false',
          },
        );
        const save = button('☆', (event) => toggleFavorite(item.id, event), {
          'aria-label': `收藏作品 ${item.id}`,
          class: 'save',
        });
        const pick = button('▾', () => toggleCategoryMenu(cardTarget(view)), {
          'aria-label': `选择分类收藏作品 ${item.id}`,
          class: 'pick',
          'aria-haspopup': 'menu',
          'aria-expanded': 'false',
          title: '收藏到分类',
        });
        const download = button('↓', () => runAction('DOWNLOAD', [item.id]), {
          'aria-label': `下载作品 ${item.id}`,
          title: '下载到 下载/参照',
        });
        const fav = node('span', undefined, { class: 'fav' });
        fav.append(save, pick);
        const icons = node('span', undefined, { class: 'icons' });
        icons.append(fav, download);
        const perf = node('span', '', { class: 'perf' });
        shadow.querySelector('.row').append(check, perf, icons);
        // Any other control in this row dismisses an open category menu.
        shadow.addEventListener(
          'pointerdown',
          (event) => {
            if (categoryMenuUI?.isOpen() && event.target !== pick) closeCategoryMenu();
          },
          true,
        );
        const multiple = node('div', undefined, {
          'data-canzhao-multiple': item.id,
          'data-canzhao-owned': '',
        });
        multiple.style.cssText =
          'display:none;position:absolute;top:6px;left:6px;z-index:3;margin:0;pointer-events:none;';
        const multipleShadow = multiple.attachShadow({ mode: 'closed' });
        multipleShadow.innerHTML = `<style>${STYLES.cover || ''}</style><span class="m"></span>`;
        // Publish location on the cover's bottom-right. The host is a zero-height box whose
        // padding-top (a % of card width) equals the cover height, so it follows resizes.
        const place = node('div', undefined, {
          'data-canzhao-place': item.id,
          'data-canzhao-owned': '',
        });
        place.style.cssText =
          'display:none;position:absolute;top:0;left:0;width:100%;height:0;z-index:3;margin:0;pointer-events:none;';
        const placeShadow = place.attachShadow({ mode: 'closed' });
        placeShadow.innerHTML = `<style>${STYLES.place || ''}</style><span class="p"></span>`;
        const badge = node('div', undefined, {
          'data-canzhao-badge': item.id,
          'data-canzhao-owned': '',
        });
        badge.style.cssText = 'display:block;position:relative;width:100%;margin-top:6px;';
        const badgeShadow = badge.attachShadow({ mode: 'closed' });
        badgeShadow.innerHTML = `<style>${BASE_CSS}${STYLES.cardBody}</style><div class="cap"><p class="caption"></p><button class="more" hidden>展开</button></div><div class="stats"></div>`;
        for (const host of [top, badge]) {
          host.addEventListener('click', (e) => {
            e.stopPropagation();
            e.preventDefault();
          });
          host.addEventListener('pointerdown', (e) => e.stopPropagation());
        }
        element.append(multiple, place, badge, top);
        view = {
          id: item.id,
          top,
          badge,
          multiple,
          place,
          placeLabel: placeShadow.querySelector('.p'),
          fav: shadow.querySelector('.fav'),
          multipleLabel: multipleShadow.querySelector('.m'),
          check,
          save,
          pick,
          download,
          cat: shadow.querySelector('.cat'),
          perf: shadow.querySelector('.perf'),
          caption: badgeShadow.querySelector('.caption'),
          more: badgeShadow.querySelector('.more'),
          stats: badgeShadow.querySelector('.stats'),
        };
        cardViews.set(anchor, view);
        const toggleCaption = () => {
          if (!view.caption.classList.contains('long')) return;
          const open = !view.caption.classList.contains('expanded');
          view.caption.classList.toggle('expanded', open);
          view.more.textContent = open ? '收起' : '展开';
          view.more.setAttribute('aria-expanded', String(open));
        };
        view.caption.addEventListener('click', toggleCaption);
        view.more.addEventListener('click', toggleCaption);
      }
      const caption =
        item.description || anchor.querySelector('img')?.alt || anchor.getAttribute('title') || '';
      if (view.caption.textContent !== caption) {
        view.caption.replaceChildren(...captionNodes(caption));
        view.caption.classList.remove('expanded');
        view.more.textContent = '展开';
        view.more.setAttribute('aria-expanded', 'false');
      }
      if (!view.caption.classList.contains('expanded')) {
        const long = view.caption.scrollHeight > view.caption.clientHeight + 1;
        view.caption.classList.toggle('long', long);
        view.more.hidden = !long;
      }
      renderPerf(view, item, baseline);
      renderPlace(view, item, anchor, element);
      const values = [
        ['播放', 'views'],
        ['点赞', 'likes'],
        ['评论', 'comments'],
        ['转发', 'shares'],
        ['收藏', 'saves'],
      ];
      const stamp = values.map(([, key]) => formatCount(item.stats[key])).join('|');
      if (view.stamp !== stamp) {
        view.stats.replaceChildren(
          ...values.map(([label, key]) => {
            const cell = node('span', undefined, { class: 'metric' });
            cell.append(node('small', label), node('strong', formatCount(item.stats[key])));
            return cell;
          }),
        );
        view.stamp = stamp;
      }
    }
    cardLayout?.update(
      layoutCards
        .map(({ element, grid, anchor }) => ({
          element,
          grid,
          caption: cardViews.get(anchor)?.caption,
        }))
        .filter((entry) => entry.caption),
    );
    renderControls();
    requestItemRegions();
  }
  // 达人主页：每条作品封面右下角标发布地。只查当前主页这个号的作品，每次 3 条、新的优先。
  function renderPlace(view, item, anchor, element) {
    const handle = profileHandle(),
      code =
        handle && item.author?.uniqueId?.toLowerCase() === handle
          ? itemRegions.get(item.id)?.code || ''
          : '';
    if (!code) {
      view.place.style.display = 'none';
      return;
    }
    const card = element.getBoundingClientRect(),
      cover = anchor.getBoundingClientRect();
    const ratio =
      card.width > 0 && cover.bottom > card.top ? (cover.bottom - card.top) / card.width : 4 / 3;
    const padding = (ratio * 100).toFixed(2) + '%',
      label = regionName(code);
    if (view.place.style.paddingTop !== padding) view.place.style.paddingTop = padding;
    if (view.placeLabel.textContent !== label) view.placeLabel.textContent = label;
    view.place.style.display = 'block';
  }
  function requestItemRegions() {
    const handle = profileHandle(),
      now = Date.now();
    if (itemRegionBusy || extensionInvalid || !handle || now < itemRegionRetryAt) return;
    const ids = layoutCards
      .filter((card) => card.anchor && card.item.author?.uniqueId?.toLowerCase() === handle)
      .map((card) => card.item)
      .filter((item) => {
        const known = itemRegions.get(item.id);
        return !known || (!known.code && known.retryAt <= now);
      })
      .sort((a, b) => (Number(b.createTime) || 0) - (Number(a.createTime) || 0))
      .slice(0, 3)
      .map((item) => item.id);
    if (!ids.length) return;
    itemRegionBusy = true;
    const route = currentRoute,
      generation = routeGeneration;
    void (async () => {
      try {
        const result = await pageSend({ type: 'PAGE_ITEM_REGIONS', ids });
        if (!result?.ok) throw Error(result?.error || '发布地查询失败');
        for (const id of ids) {
          const value = result.regions?.[id],
            code = /^[A-Z]{2}$/.test(value?.code || '') ? value.code : '';
          itemRegions.set(id, {
            code,
            retryAt: code
              ? 0
              : Date.now() +
                (value?.status === 'pending'
                  ? 15000
                  : value?.status === 'missing'
                    ? 3600000
                    : 300000),
          });
        }
        if (itemRegions.size > 5000)
          for (const key of [...itemRegions.keys()].slice(0, 1000)) itemRegions.delete(key);
      } catch {
        if (samePage(route, generation)) itemRegionRetryAt = Date.now() + 60000;
      } finally {
        itemRegionBusy = false;
        if (samePage(route, generation)) renderBadges();
      }
    })();
  }
  function authorCapsule() {
    const wrap = node('span', undefined, { class: 'author-fav' }),
      pick = button(
        '▾',
        () =>
          toggleCategoryMenu({
            key: 'author',
            pick,
            owner: profileBadge?.host,
            current: () => cleanCategory(savedAuthor()?.category),
            choose: saveAuthorToCategory,
          }),
        {
          class: 'author-pick',
          'aria-label': '选择分类收藏达人',
          'aria-haspopup': 'menu',
          'aria-expanded': 'false',
          title: '收藏达人到分类',
        },
      );
    wrap.append(button('☆ 收藏达人', toggleAuthorFavorite, { class: 'save-author' }), pick);
    return wrap;
  }
  function renderProfileBadge() {
    const handle = profileHandle();
    if (!handle) {
      profileBadge?.host.remove();
      profileBadge = null;
      return;
    }
    const name =
      document.querySelector('[data-e2e="user-title"]') ||
      document.querySelector('[data-e2e="user-subtitle"]');
    if (!name) return;
    if (!profileBadge?.host.isConnected) {
      const host = node('span', undefined, {
        'data-canzhao-owned': '',
        id: 'canzhao-profile-meta',
      });
      host.style.cssText = 'display:inline-flex;vertical-align:middle;margin:6px 0 6px 12px;';
      const shadow = host.attachShadow({ mode: 'closed' });
      shadow.innerHTML = `<style>${BASE_CSS}${STYLES.profile}</style><div class="row"></div>`;
      shadow.querySelector('.row').append(
        button('', openRegionSource, { class: 'region', 'aria-label': '查看账号地区来源' }),
        button('', openRegionSource, {
          class: 'zone',
          'aria-label': '查看头像机房来源',
          hidden: '',
        }),
        authorCapsule(),
        node('span', '', { class: 'author-cat' }),
        button('Codex 分析', () => openResearch('account', []), {
          class: 'account-analysis',
          'aria-label': '分析当前账号',
        }),
        node('span', '', { class: 'baseline' }),
      );
      const traffic = node('span', '', { class: 'traffic-status', role: 'status' });
      traffic.style.cssText = 'font-size:12px;color:var(--canzhao-muted, #8a8b91);';
      shadow.querySelector('.row').append(
        traffic,
        button('刷新页面', reloadPage, {
          class: 'reload-context',
          'aria-label': '刷新 TikTok 页面',
          hidden: '',
        }),
      );
      name.after(host);
      profileBadge = { host, shadow };
    }
    const reference = cleanRegionReference(regionReference);
    const region = author?.region
      ? regionName(author.region) + ' · 账号'
      : reference
        ? regionName(reference.code) + ' · 内容'
        : regionLookupStatus === 'loading'
          ? '地区读取中…'
          : '地区未知';
    const field = profileBadge.shadow.querySelector('.region');
    field.textContent = region;
    field.title =
      reference && !author?.region
        ? '内容地区 = 最新一条作品的发布地 · 点击查看来源'
        : '账号地区 · 点击查看来源';
    const zone = avatarZone(),
      zoneField = profileBadge.shadow.querySelector('.zone');
    if (zoneField) {
      const text = zone && zone.zone !== 'default' ? zone.label + ' · 头像' : '';
      if (zoneField.textContent !== text) zoneField.textContent = text;
      zoneField.hidden = !text;
      zoneField.title = zone ? `头像机房 ${zone.bucket} · 点击查看说明` : '';
    }
    const saved = pageState.savedAuthors?.some(
        (a) => a.uniqueId?.toLowerCase() === author?.uniqueId?.toLowerCase() && a.favorite === true,
      ),
      save = profileBadge.shadow.querySelector('.save-author');
    const base = accountBaseline(),
      line = profileBadge.shadow.querySelector('.baseline');
    if (line) {
      const text =
        base.medianViews !== null
          ? `中位播放 ${formatCount(Math.round(base.medianViews))}${base.medianRate !== null ? ` · 赞率 ${(base.medianRate * 100).toFixed(1)}%` : ''}`
          : '';
      if (line.textContent !== text) line.textContent = text;
      line.title = text ? `基于已读取的 ${base.known} 条作品，不是账号全部作品` : '';
    }
    save.parentElement.classList.toggle('on', !!saved);
    const authorPick = profileBadge.shadow.querySelector('.author-pick');
    authorPick.disabled = !author || uiBusy || extensionInvalid;
    const authorCategory = saved ? cleanCategory(savedAuthor()?.category) : '',
      catLine = profileBadge.shadow.querySelector('.author-cat');
    if (catLine.textContent !== (authorCategory ? `# ${authorCategory}` : ''))
      catLine.textContent = authorCategory ? `# ${authorCategory}` : '';
    catLine.title = authorCategory ? `达人手动分类：${authorCategory}` : '';
    save.textContent = favoriteLabel('author', null, saved);
    save.title = extensionInvalid ? RELOAD_NOTICE : saved ? '取消收藏此达人' : '收藏此达人';
    save.setAttribute('aria-pressed', String(!!saved));
    save.disabled = !author || uiBusy || extensionInvalid;
    renderNotices();
  }
  function renderControls() {
    for (const view of cardViews.values()) {
      const selected = selectedIds.has(view.id),
        saved = pageState.favoriteIds?.includes(view.id);
      view.check.textContent = selected ? '✓' : '□';
      view.check.setAttribute('aria-checked', String(selected));
      const label = favoriteLabel('item', view.id, saved),
        pending = label.endsWith('…');
      view.save.textContent = pending ? '…' : saved ? '★' : '☆';
      view.save.classList.toggle('saved', saved);
      view.fav.classList.toggle('on', !!saved);
      view.save.setAttribute('aria-pressed', String(!!saved));
      view.save.disabled = uiBusy || extensionInvalid;
      view.pick.disabled = uiBusy || extensionInvalid;
      view.download.disabled = uiBusy || extensionInvalid;
      view.save.title = extensionInvalid
        ? RELOAD_NOTICE
        : pending
          ? label
          : saved
            ? '已收藏 · 点击取消'
            : '收藏此作品';
      const category = saved ? itemCategories.get(view.id) || '' : '',
        tag = category ? `# ${category}` : '';
      if (view.cat.textContent !== tag) {
        view.cat.textContent = tag;
        view.cat.title = category ? `手动分类：${category}` : '';
      }
    }
    renderProfileBadge();
    if (!floating) return;
    const root = floating.shadow,
      matching = layoutCards.filter((card) => matchesFilters(card.item)),
      eligible = matching.map((card) => card.item.id);
    const detailId = /^\/@[^/]+\/(?:video|photo)\/(\d+)/.exec(currentRoute)?.[1];
    if (detailId && records.has(detailId) && !eligible.includes(detailId)) eligible.push(detailId);
    root.querySelector('.select-all').textContent =
      eligible.length && eligible.every((id) => selectedIds.has(id)) ? '☑ 取消全选' : '☐ 全选';
    root.querySelector('.selected').textContent = `已选 ${selectedIds.size} 条`;
    root.querySelector('.batch-actions').hidden = !selectedIds.size;
    for (const el of root.querySelectorAll('[data-batch]'))
      el.disabled = uiBusy || extensionInvalid || !selectedIds.size;
    root.querySelector('.count').textContent = `${matching.length}/${layoutCards.length} 条`;
    root.querySelector('.count').title =
      `已读取 ${records.size} 条；仅排序当前已加载列表，向下滚动可载入更多`;
    root.querySelector('.coverage').textContent =
      `已读取 ${records.size} 条 · 当前列表 ${matching.length}/${layoutCards.length} 条`;
    root.querySelector('.direction').textContent = filters.direction === 'desc' ? '↓' : '↑';
    root.querySelector('.direction').title =
      filters.direction === 'desc' ? '降序 / 最新在前' : '升序 / 最早在前';
    const busy = (pageState.jobs || []).filter((j) =>
      ['queued', 'running'].includes(j.status),
    ).length;
    root.querySelector('.jobs').textContent = busy ? `任务 ${busy}` : '任务';
    root.querySelector('.connection').textContent = pageState.bridge?.connected ? '●' : '○';
    root.querySelector('.connection').classList.toggle('on', !!pageState.bridge?.connected);
    root.querySelector('.connection').title = pageState.bridge?.connected
      ? '本地库已连接'
      : '本地库未连接';
    root.querySelector('.filter-panel').hidden = !filtersOpen;
    const outlier = root.querySelector('.outlier'),
      canOutlier = filterBaseline.medianViews > 0;
    outlier.setAttribute('aria-pressed', String(!!filters.outlier));
    outlier.disabled = !canOutlier;
    outlier.title = canOutlier
      ? `只显示播放 ≥ 已读取作品中位数 ${formatCount(Math.round(filterBaseline.medianViews))} 的 2 倍`
      : '已读取少于 8 条作品，暂无倍数';
    root.querySelector('.more').setAttribute('aria-expanded', String(filtersOpen));
    root.querySelector('.list-only').hidden = !!detailId;
    root.querySelector('.selection').hidden = !!detailId || !selectedIds.size;
    if (detailId && records.has(detailId)) renderDetailItem(records.get(detailId));
    renderThemeButton();
  }
  function renderThemeButton() {
    const control = floating?.shadow.querySelector('.theme-toggle');
    if (!control) return;
    const mode = pageTheme?.read() || 'light',
      target = mode === 'dark' ? '浅色' : '深色';
    control.textContent = themeSwitchBusy ? '…' : mode === 'dark' ? '☀' : '☾';
    control.setAttribute('aria-label', `切换为${target}模式`);
    control.title = `当前${mode === 'dark' ? '深色' : '浅色'}模式，切换为${target}`;
    control.disabled = themeSwitchBusy;
    control.dataset.mode = mode;
  }
  async function togglePageTheme() {
    if (themeSwitchBusy) return;
    themeSwitchBusy = true;
    renderThemeButton();
    try {
      if (!pageTheme) throw Error('主题模块未加载，请刷新页面。');
      await pageTheme.set(pageTheme.read() === 'dark' ? 'light' : 'dark');
    } catch (error) {
      showMessage(error.message || '主题切换失败，请稍后重试。');
    } finally {
      themeSwitchBusy = false;
      renderThemeButton();
    }
  }
  function toolbarGrid() {
    const profile = /^\/@[^/]+\/?$/.test(currentRoute);
    if (profile)
      return (
        document.querySelector('[data-e2e="user-post-item-list"]') ||
        layoutCards.find((card) => card.grid)?.grid
      );
    return null;
  }
  function detailMount() {
    if (!/^\/@[^/]+\/(?:video|photo)\/\d+/.test(currentRoute)) return null;
    const visible = (selector) =>
      [...document.querySelectorAll(selector)].find(
        (el) => el.getClientRects().length && !el.closest('[hidden],[aria-hidden="true"]'),
      );
    // The caption itself lives in a clamped, fixed-height wrapper. Insert after
    // the entire description section so the native title stays readable.
    const description = visible('[class*="DivDescriptionContentWrapper"]');
    if (description) return { element: description, position: 'after' };
    const main = visible('[class*="DivMainContent"]');
    if (main) return { element: main, position: 'prepend' };
    return null;
  }
  function ensureFloating() {
    if (!document.body) return;
    if (isUsersSearch()) {
      floating?.host.remove();
      floating = null;
      return;
    }
    const grid = toolbarGrid(),
      detail = detailMount();
    if ((profileRecovery?.state().active || trafficMessage()) && !grid && !detail) {
      floating?.host.remove();
      floating = null;
      return;
    }
    const place = (host) => {
      host.toggleAttribute('data-docked', !!grid);
      if (grid) {
        if (host.nextSibling !== grid) grid.before(host);
        host.style.cssText =
          'display:block;width:100%;margin:10px 0 12px;position:relative;z-index:20;';
      } else if (detail) {
        if (detail.position === 'after') {
          if (detail.element.nextSibling !== host) detail.element.after(host);
        } else if (detail.element.firstChild !== host) detail.element.prepend(host);
        host.style.cssText =
          'display:block;flex-shrink:0;width:auto;margin:8px 16px;position:relative;z-index:2;';
      } else {
        if (host.parentElement !== document.body) document.body.append(host);
        host.style.cssText =
          'position:fixed;right:18px;bottom:18px;width:min(360px,calc(100vw - 36px));z-index:2147483000;';
      }
    };
    if (floating?.host.isConnected) {
      place(floating.host);
      return;
    }
    const host = node('div', undefined, { id: 'canzhao-desk-helper', 'data-canzhao-owned': '' }),
      shadow = host.attachShadow({ mode: 'closed' });
    shadow.innerHTML = `<style>${BASE_CSS}${STYLES.toolbar}</style><section class="panel" aria-label="参照页内工具栏"><div class="row main"><span class="brand">参照</span><span class="connection"></span><div class="list-only"><select class="sort" aria-label="参照排序"><option value="original">原页面顺序</option><option value="views">按播放量</option><option value="likes">按点赞量</option><option value="comments">按评论数</option><option value="shares">按转发数</option><option value="saves">按收藏数</option><option value="createTime">按发布时间</option><option value="duration">按时长</option><option value="engagement">按点赞率</option></select><button class="direction" aria-label="切换排序方向">↓</button><button class="more" aria-expanded="false">筛选</button><button class="outlier" aria-pressed="false">只看 ≥2×</button><span class="count"></span></div><div class="row nav"></div></div><div class="filter-panel" hidden><div class="row"><input class="search" type="search" aria-label="筛选当前作品" placeholder="搜索作品…"><select class="days" aria-label="发布时间范围"><option value="all">全部时间</option><option value="7">最近 7 天</option><option value="30">最近 30 天</option><option value="90">最近 90 天</option><option value="180">最近半年</option></select><select class="duration" aria-label="时长筛选"><option value="all">全部时长</option><option value="short">≤ 15 秒</option><option value="medium">15–60 秒</option><option value="long">&gt; 60 秒</option></select></div><div class="row" style="margin-top:6px"><span class="coverage grow"></span><button class="reset">重置筛选</button></div></div><div class="row selection"><button class="select-all">☐ 全选</button><div class="batch-actions" hidden><span class="selected"></span></div></div><div class="detail"></div><div class="message" role="status"></div></section>`;
    const nav = shadow.querySelector('.nav');
    nav.append(
      button('灵感库', openLibrary),
      button('任务', openJobs, { class: 'jobs' }),
      button('☾', togglePageTheme, { class: 'theme-toggle icon', 'aria-label': '切换为深色模式' }),
      button(
        '↻',
        () => {
          if (profileRecovery?.check(false).active) {
            profileRecovery.retry();
            return;
          }
          scanDOM();
          void refreshPageState(true);
          showMessage('已更新页面数据');
        },
        { 'aria-label': '刷新', title: '刷新页面数据', class: 'icon' },
      ),
    );
    shadow.querySelector('.more').addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      filtersOpen = !filtersOpen;
      renderControls();
    });
    shadow.querySelector('.outlier').addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!(filterBaseline.medianViews > 0)) return;
      filters.outlier = !filters.outlier;
      applyLayout();
      renderBadges();
      renderFloating();
    });
    shadow.querySelector('.direction').addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      filters.direction = filters.direction === 'desc' ? 'asc' : 'desc';
      applyLayout();
      renderBadges();
      renderControls();
    });
    const selectAll = button(
      '☐ 全选',
      () => {
        const ids = layoutCards.filter((c) => matchesFilters(c.item)).map((c) => c.item.id);
        const all = ids.length && ids.every((id) => selectedIds.has(id));
        for (const id of ids) all ? selectedIds.delete(id) : selectedIds.add(id);
        renderControls();
      },
      { class: 'select-all' },
    );
    shadow.querySelector('.select-all').remove();
    shadow.querySelector('.list-only').append(selectAll);
    const batchPick = button(
      '▾',
      () =>
        toggleCategoryMenu({
          key: 'batch',
          pick: batchPick,
          owner: host,
          current: () => '',
          choose: saveSelectedToCategory,
        }),
      {
        'data-batch': '',
        class: 'batch-pick',
        'aria-label': '选择分类收藏所选',
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
        title: '收藏所选到分类',
      },
    );
    const batchSave = node('span', undefined, { class: 'fav' });
    batchSave.append(
      button('收藏所选', () => runAction('SAVE_ITEMS', [...selectedIds]), { 'data-batch': '' }),
      batchPick,
    );
    shadow.querySelector('.batch-actions').append(
      batchSave,
      button('下载所选', () => runAction('DOWNLOAD', [...selectedIds]), {
        'data-batch': '',
        class: 'primary',
      }),
    );
    shadow.querySelector('.reset').addEventListener('click', () => {
      Object.assign(filters, {
        sort: 'original',
        direction: 'desc',
        days: 'all',
        kind: 'all',
        duration: 'all',
        query: '',
        outlier: false,
      });
      for (const key of ['sort', 'days', 'duration'])
        shadow.querySelector('.' + key).value = filters[key];
      shadow.querySelector('.search').value = '';
      applyLayout();
      renderBadges();
      renderFloating();
    });
    shadow.querySelector('.search').addEventListener('input', (e) => {
      filters.query = e.target.value;
      applyLayout();
      renderBadges();
      renderFloating();
    });
    for (const key of ['sort', 'days', 'duration'])
      shadow.querySelector('.' + key).addEventListener('change', (e) => {
        filters[key] = e.target.value;
        applyLayout();
        renderBadges();
        renderFloating();
      });
    const message = shadow.querySelector('.message'),
      statusRow = node('div', undefined, { class: 'row' });
    message.replaceWith(statusRow);
    statusRow.append(
      message,
      button('刷新页面', reloadPage, {
        class: 'reload-context',
        'aria-label': '刷新 TikTok 页面',
        hidden: '',
      }),
    );
    place(host);
    floating = { host, shadow };
    renderNotices();
  }
  function renderDetailItem(item) {
    const detail = floating.shadow.querySelector('.detail');
    const stamp = JSON.stringify([
      item.id,
      item.createTime,
      item.duration,
      item.stats,
      selectedIds.has(item.id),
      pageState.favoriteIds?.includes(item.id),
      uiBusy,
      extensionInvalid,
    ]);
    if (detail.dataset.stamp === stamp) return;
    detail.dataset.stamp = stamp;
    detail.replaceChildren(
      node(
        'div',
        `发布于 ${formatDate(item.createTime)}${item.kind === 'video' ? ' · 时长 ' + formatDuration(item.duration) : ''}`,
        { class: 'meta' },
      ),
      node(
        'div',
        `播放 ${formatCount(item.stats.views)} · 点赞 ${formatCount(item.stats.likes)} · 评论 ${formatCount(item.stats.comments)} · 转发 ${formatCount(item.stats.shares)} · 收藏 ${formatCount(item.stats.saves)}`,
        { class: 'stats' },
      ),
    );
    const row = node('div', undefined, { class: 'row' }),
      chosen = selectedIds.has(item.id),
      saved = pageState.favoriteIds?.includes(item.id);
    row.append(
      button(
        chosen ? '✓' : '□',
        () => {
          chosen ? selectedIds.delete(item.id) : selectedIds.add(item.id);
          renderControls();
        },
        {
          role: 'checkbox',
          'aria-label': `勾选作品 ${item.id}`,
          'aria-checked': String(chosen),
          class: 'check',
        },
      ),
      button(favoriteLabel('item', item.id, saved), (event) => toggleFavorite(item.id, event), {
        'aria-label': `收藏作品 ${item.id}`,
        'aria-pressed': String(!!saved),
        title: extensionInvalid ? RELOAD_NOTICE : saved ? '取消收藏此作品' : '收藏此作品',
      }),
      button('↓ 下载', () => runAction('DOWNLOAD', [item.id]), {
        'aria-label': `下载作品 ${item.id}`,
      }),
      button('提取文案', () => openCopy(item.id), { 'aria-label': `提取文案 ${item.id}` }),
      button('首帧', () => runAction('EXTRACT_FRAME', [item.id]), {
        'aria-label': `提取首帧 ${item.id}`,
      }),
      button('Codex 分析', () => openAnalysis([item.id]), { 'aria-label': `分析作品 ${item.id}` }),
    );
    for (const control of row.querySelectorAll('button:not([role="checkbox"])'))
      control.disabled = uiBusy || extensionInvalid;
    detail.append(row);
  }
  function renderFloating() {
    ensureFloating();
    renderControls();
    if (!floating) return;
    const detailId = /^\/@[^/]+\/(?:video|photo)\/(\d+)/.exec(currentRoute)?.[1];
    if (!detailId) floating.shadow.querySelector('.detail').replaceChildren();
    renderNotices();
    void refreshPageState();
  }
  function refreshPageState(force = false) {
    if (extensionInvalid || isUsersSearch()) return Promise.resolve();
    // A forced read requested during an older read must run after it, rather
    // than disappearing. Revisions keep pre-mutation snapshots off the UI.
    if (stateRequest) {
      if (force) stateRefreshQueued = true;
      return stateRequest;
    }
    if (!force && Date.now() - lastStateAt < 12000) return Promise.resolve();
    stateRequest = (async () => {
      try {
        do {
          stateRefreshQueued = false;
          const route = currentRoute,
            generation = routeGeneration,
            revision = stateRevision;
          const result = await pageSend({ type: 'PAGE_STATE' });
          lastStateAt = Date.now();
          if (result?.ok && !uiBusy && revision === stateRevision && samePage(route, generation)) {
            pageState = result;
            rememberCategories(result.items);
            const reference = cleanRegionReference(result.regionReference);
            if (reference) {
              regionReference = reference;
              regionLookupStatus = 'found';
            }
            renderControls();
            if (drawer?.view === 'jobs') renderJobs(drawer);
            if (drawer?.view === 'region') renderRegionSource(drawer);
          }
        } while (stateRefreshQueued && !extensionInvalid);
      } finally {
        stateRequest = null;
      }
    })();
    return stateRequest;
  }
  // Without the local library, videos are fetched here inside the page (same
  // session and Referer as the player) and saved by the browser.
  async function savePlanned(plan) {
    const failures = [];
    for (const [index, entry] of plan.entries()) {
      showMessage(`正在下载视频 ${index + 1}/${plan.length}…`);
      const outcome = await globalThis.CanzhaoPageDownload.save(entry, {
        fetch: (...args) => fetch(...args),
        send: pageSend,
        createObjectURL: (blob) => URL.createObjectURL(blob),
        revokeObjectURL: (url) => URL.revokeObjectURL(url),
        setTimer: (fn, delay) => setTimeout(fn, delay),
        link(url, name) {
          const anchor = node('a', '', { href: url, download: name, hidden: '' });
          document.documentElement.append(anchor);
          anchor.click();
          anchor.remove();
        },
      });
      if (!outcome.ok) failures.push({ status: 'error', message: outcome.error });
    }
    return failures;
  }
  async function runAction(action, ids, extra = {}) {
    if (extensionInvalid) {
      showMessage(RELOAD_NOTICE, true);
      return { ok: false, error: RELOAD_NOTICE };
    }
    if (uiBusy) return { ok: false, error: '正在提交，请稍候' };
    if (!ids.length && !['SAVE_AUTHOR', 'UPDATE_AUTHOR'].includes(action)) {
      showMessage('先勾选需要处理的作品。');
      return { ok: false };
    }
    if (ids.length > 100 && ['DOWNLOAD', 'EXTRACT_FRAME'].includes(action)) {
      showMessage('单批最多 100 条，请减少勾选后提交。');
      return { ok: false };
    }
    const favoriteAction =
      ['SAVE_ITEMS', 'SAVE_AUTHOR'].includes(action) ||
      (['UPDATE_ITEM', 'UPDATE_AUTHOR'].includes(action) &&
        typeof extra.patch?.favorite === 'boolean');
    pendingFavorite = favoriteAction
      ? {
          kind: action.endsWith('AUTHOR') ? 'author' : 'item',
          ids: [...ids],
          favorite: action.startsWith('SAVE') || extra.patch.favorite,
        }
      : null;
    uiBusy = true;
    stateRevision++;
    renderControls();
    const route = currentRoute,
      generation = routeGeneration;
    if (pendingFavorite) showMessage(pendingFavorite.favorite ? '正在收藏…' : '正在取消收藏…');
    if (['DOWNLOAD', 'EXTRACT_FRAME'].includes(action))
      showMessage(`正在补齐 ${ids.length} 条作品的下载地址并提交任务…`);
    try {
      // Flush the visible page before resolving IDs in the background; never send arbitrary media URLs.
      const reset = pendingReset;
      pendingReset = false;
      const synced = await send({
        type: 'INGEST',
        items: [...records.values()],
        author,
        pageUrl: location.href,
        reset,
        scopeKey: `${currentRoute}::${currentScope}`,
      });
      if (synced?.ok === false) throw Error(synced.error);
      if (!samePage(route, generation))
        return { ok: false, error: '页面已切换，请在当前页面重新操作。' };
      const result = await pageSend({ type: 'PAGE_ACTION', action, ids, ...extra });
      if (!result?.ok) throw Error(result?.error || '操作失败，请刷新页面重试');
      if (!samePage(route, generation)) return result;
      stateRevision++;
      // These are confirmed saved-library values from the mutation response,
      // so favorite feedback need not wait for job/connection status reads.
      if (Array.isArray(result.items)) {
        pageState.favoriteIds = result.items
          .filter((item) => item.favorite === true)
          .map((item) => item.id);
        rememberCategories(result.items);
      }
      if (Array.isArray(result.authors)) pageState.savedAuthors = result.authors;
      const failed = result.jobs?.filter((job) => job.status === 'error') || [];
      const planned = result.pageDownloads || [];
      if (planned.length) failed.push(...(await savePlanned(planned)));
      if (!samePage(route, generation)) return result;
      showMessage(
        failed.length
          ? `${failed.length} 项失败：${failed[0].message || '请查看任务'}`
          : planned.length
            ? `已保存 ${planned.length} 个视频到浏览器下载目录的“参照”文件夹。`
            : result.warning ||
              (['DOWNLOAD', 'EXTRACT_FRAME'].includes(action)
                ? `已提交 ${ids.length} 条，进度可在“任务”中查看。`
                : '已收藏，保存在你的灵感库。'),
        !!failed.length,
      );
      void refreshPageState(true);
      return result;
    } catch (error) {
      if (samePage(route, generation)) showMessage(error.message, true);
      return { ok: false, error: error.message };
    } finally {
      uiBusy = false;
      pendingFavorite = null;
      renderControls();
    }
  }
  async function toggleFavorite(id, event) {
    closeCategoryMenu();
    if (event?.detail > 1) return;
    const route = currentRoute,
      generation = routeGeneration;
    if (pageState.favoriteIds?.includes(id)) {
      const result = await runAction('UPDATE_ITEM', [id], { patch: { favorite: false } });
      if (result.ok && samePage(route, generation)) showMessage('已取消此作品收藏。');
    } else await runAction('SAVE_ITEMS', [id]);
  }
  // ▾ beside ☆: save into a manual category (never the AI category). The menu
  // is a fixed layer on <body>, outside native anchors, so it cannot navigate.
  let categoryMenuUI = null;
  const menuUI = () =>
    (categoryMenuUI ??=
      globalThis.CanzhaoCategoryMenu?.create({
        document,
        window,
        node,
        button,
        css: `${BASE_CSS}${STYLES.menu || ''}`,
        clean: cleanCategory,
      }) || null);
  function closeCategoryMenu(restoreFocus = false) {
    categoryMenuUI?.close(restoreFocus);
  }
  // Menu targets: a card (one work), the toolbar batch (selected works) or the account.
  function cardTarget(view) {
    return {
      key: view,
      pick: view.pick,
      owner: view.top,
      current: () =>
        pageState.favoriteIds?.includes(view.id) ? itemCategories.get(view.id) || '' : '',
      choose: (name) => saveToCategory(view.id, name),
    };
  }
  function categoryChoices(library) {
    const kept = (value) => value && value.favorite !== false;
    const values = [
      ...(library?.items || []),
      ...(library?.authors || []),
      ...(pageState.savedAuthors || []),
    ]
      .filter(kept)
      .map((value) => cleanCategory(value.category));
    return [...new Set(values.filter(Boolean))].sort((a, b) =>
      a.localeCompare(b, 'zh-CN', { numeric: true }),
    );
  }
  async function toggleCategoryMenu(target) {
    const ui = menuUI();
    if (!ui) return;
    if (ui.isOpenFor(target.key)) {
      ui.close(true);
      return;
    }
    ui.close();
    if (uiBusy || extensionInvalid || !target.pick.isConnected) return;
    const route = currentRoute,
      generation = routeGeneration;
    await ui.open(target, async () => {
      let library = null;
      try {
        library = await pageSend({ type: 'PAGE_LIBRARY' });
      } catch {}
      return samePage(route, generation)
        ? categoryChoices(library?.ok === false ? null : library)
        : null;
    });
  }
  async function saveToCategory(id, category) {
    closeCategoryMenu();
    const value = cleanCategory(category),
      route = currentRoute,
      generation = routeGeneration;
    const current = () => samePage(route, generation);
    // Save first (keeps the existing favorite semantics), then write only the manual category.
    if (!pageState.favoriteIds?.includes(id)) {
      const saved = await runAction('SAVE_ITEMS', [id]);
      if (!saved.ok || !current()) return saved;
    }
    const result = await runAction('UPDATE_ITEM', [id], { patch: { category: value } });
    if (result.ok) {
      itemCategories.set(id, value);
      if (current()) {
        renderControls();
        showMessage(result.warning || (value ? `已收藏到「${value}」。` : '已移回未分类。'));
      }
    }
    return result;
  }
  async function saveSelectedToCategory(name) {
    closeCategoryMenu();
    const ids = [...selectedIds],
      value = cleanCategory(name),
      route = currentRoute,
      generation = routeGeneration;
    // One explicit save that also writes the manual category for every selected work.
    const result = await runAction('SAVE_ITEMS', ids, { category: value });
    if (result.ok) {
      for (const id of ids) itemCategories.set(id, value);
      if (samePage(route, generation)) {
        renderControls();
        showMessage(
          result.warning ||
            (value ? `已收藏 ${ids.length} 条到「${value}」。` : `已收藏 ${ids.length} 条。`),
        );
      }
    }
    return result;
  }
  const savedAuthor = () =>
    pageState.savedAuthors?.find(
      (a) => a.uniqueId?.toLowerCase() === author?.uniqueId?.toLowerCase() && a.favorite === true,
    );
  async function saveAuthorToCategory(name) {
    closeCategoryMenu();
    const value = cleanCategory(name),
      route = currentRoute,
      generation = routeGeneration,
      handle = author?.uniqueId;
    const current = () => samePage(route, generation);
    if (!handle) return { ok: false };
    if (!savedAuthor()) {
      const saved = await runAction('SAVE_AUTHOR', []);
      if (!saved.ok || !current()) return saved;
    }
    let result;
    try {
      result = await pageSend({
        type: 'PAGE_LIBRARY_UPDATE',
        kind: 'author',
        id: handle,
        patch: { category: value },
      });
    } catch (error) {
      result = { ok: false, error: error.message };
    }
    if (!current()) return result;
    if (result?.ok === false) {
      showMessage(result.error || '分类保存失败，请重试', true);
      return result;
    }
    if (Array.isArray(result?.authors)) {
      pageState.savedAuthors = result.authors;
      stateRevision++;
    }
    renderControls();
    showMessage(
      result?.synced === false
        ? '分类已保存在浏览器，等待本地连接同步'
        : value
          ? `已收藏达人到「${value}」。`
          : '达人已移回未分类。',
    );
    return result;
  }
  async function toggleAuthorFavorite(event) {
    closeCategoryMenu();
    if (event?.detail > 1) return;
    const route = currentRoute,
      generation = routeGeneration;
    const saved = pageState.savedAuthors?.some(
      (a) => a.uniqueId?.toLowerCase() === author?.uniqueId?.toLowerCase() && a.favorite === true,
    );
    const result = await runAction(
      saved ? 'UPDATE_AUTHOR' : 'SAVE_AUTHOR',
      [],
      saved ? { patch: { favorite: false } } : {},
    );
    if (result.ok && samePage(route, generation))
      showMessage(saved ? '已取消达人收藏。' : '已收藏达人。');
  }
  function closeDrawer() {
    if (!drawer) return;
    const previous = drawer;
    drawer = null;
    previous.host.remove();
    if (previous.focus?.isConnected) previous.focus.focus?.({ preventScroll: true });
  }
  function createDrawer(title, view) {
    closeDrawer();
    const host = node('div', undefined, { 'data-canzhao-owned': '', id: 'canzhao-inline-drawer' });
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483600;pointer-events:none;';
    const shadow = host.attachShadow({ mode: 'closed' });
    shadow.innerHTML = `<style>${BASE_CSS}${STYLES.drawer}</style><div class="scrim"></div><aside class="drawer" role="dialog" aria-modal="true"><header class="header"><div class="row"><h2 class="grow"></h2></div><p class="muted">参照 · 当前 TikTok 页面内</p></header><div class="content"></div></aside>`;
    shadow.querySelector('h2').textContent = title;
    shadow.querySelector('[role="dialog"]').setAttribute('aria-label', title);
    const close = button('×', closeDrawer, { class: 'close', 'aria-label': '关闭参照面板' });
    shadow.querySelector('.header .row').append(close);
    shadow.querySelector('.scrim').addEventListener('click', closeDrawer);
    shadow.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeDrawer();
      }
      if (e.key === 'Tab') {
        const focusables = [
          ...shadow.querySelectorAll('button,input,select,textarea,a[href]'),
        ].filter((el) => !el.disabled && !el.hidden);
        const first = focusables[0],
          last = focusables.at(-1);
        if (e.shiftKey && shadow.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && shadow.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    });
    const focus = document.activeElement;
    document.body.append(host);
    drawer = { host, shadow, body: shadow.querySelector('.content'), view, focus };
    close.focus({ preventScroll: true });
    return drawer;
  }
  function openRegionSource() {
    const panel = createDrawer('地区信息来源', 'region');
    renderRegionSource(panel);
  }
  function renderRegionSource(panel) {
    if (drawer !== panel) return;
    panel.body.replaceChildren();
    const reference = cleanRegionReference(regionReference);
    const title = author?.region
      ? `账号地区：${regionName(author.region)}（${author.region}）`
      : reference
        ? `内容地区（最新作品发布地）：${regionName(reference.code)}`
        : regionLookupStatus === 'loading'
          ? '正在读取作品详情中的地区…'
          : '暂未获取地区';
    panel.body.append(
      node('h3', title),
      node('p', `达人：@${author?.uniqueId || '未知'}`, { class: 'intro' }),
    );
    if (author?.region)
      panel.body.append(
        node('p', `来源：${author.regionSource || '作者资料字段'}`, { class: 'intro' }),
      );
    if (reference) {
      panel.body.append(
        node(
          'p',
          '取自该达人已载入作品中最新的一条（按发布时间）；最新一条没有地区字段时才看下一条。',
          { class: 'intro' },
        ),
      );
      panel.body.append(
        node('pre', `webapp.video-detail.itemInfo.itemStruct.locationCreated = ${reference.code}`, {
          class: 'report',
        }),
      );
      panel.body.append(
        node('p', `来源作品：${reference.itemId}`, { class: 'tile' }),
        node('p', `作品发布时间：${formatDate(reference.createTime)}`, { class: 'intro' }),
      );
      panel.body.append(
        node('a', '查看来源作品', { href: reference.sourceUrl }),
        node('p', reference.sourceUrl, { class: 'report' }),
      );
      if (reference.checkedAt)
        panel.body.append(node('p', `查询时间：${reference.checkedAt}`, { class: 'muted' }));
      panel.body.append(
        node(
          'p',
          '这是最新作品的发布地，不是账号登录 IP；TikTok 网页不公开登录 IP。账号资料有明确地区时优先显示账号地区。',
          { class: 'notice' },
        ),
      );
    }
    if (regionLookupMessage && !author?.region)
      panel.body.append(node('p', regionLookupMessage, { class: 'notice', role: 'status' }));
    const zone = avatarZone();
    if (zone) {
      panel.body.append(
        node('h3', `头像机房：${zone.label}`),
        node('p', zone.note, { class: 'intro' }),
      );
      if (zone.bucket)
        panel.body.append(node('pre', `头像网址存储桶 = ${zone.bucket}`, { class: 'report' }));
      panel.body.append(
        node(
          'p',
          '内容地区看的是作品在哪发，头像机房看的是账号数据存在哪个大区。两个对得上更可信；对不上（比如头像在亚太、作品在美国发）多半是挂节点发的号。',
          { class: 'notice' },
        ),
      );
    }
    if (regionEvidence) {
      panel.body.append(
        node('h3', '作者资料字段'),
        node('p', regionEvidence.sourcePath, { class: 'report' }),
      );
      for (const field of regionEvidence.fields)
        panel.body.append(
          node('p', `${field.key}：${field.present ? field.value || '空值' : '字段不存在'}`, {
            class: 'tile',
          }),
        );
      if (regionEvidence.viewerRegion)
        panel.body.append(
          node(
            'p',
            `页面运行环境 webapp.app-context.region：${regionEvidence.viewerRegion}。这是访问环境字段，不能当作这个达人的账号地区。`,
            { class: 'notice' },
          ),
        );
      panel.body.append(node('p', `读取时间：${regionEvidence.checkedAt}`, { class: 'muted' }));
    }
    if (!reference && !author?.region)
      panel.body.append(
        node(
          'p',
          '作者资料未返回地区时，会查询该达人最新一条作品的详情；有 locationCreated 时显示为最新作品发布地。',
          { class: 'notice' },
        ),
      );
    const retry = button(regionLookupStatus === 'loading' ? '正在查询…' : '重新查询地区', () => {
      scanDOM();
      void requestRegionReference(true);
    });
    retry.disabled = regionLookupStatus === 'loading';
    panel.body.append(retry);
  }
  function openAnalysis(ids) {
    openResearch('item', ids);
  }
  function openResearch(scope, ids) {
    if (!globalThis.CanzhaoAnalysisUI) {
      showMessage('分析模块尚未加载，请刷新 TikTok 页面。');
      return;
    }
    globalThis.CanzhaoAnalysisUI.open(
      {
        node,
        button,
        createDrawer,
        route: () => location.pathname,
        author: () => author,
        items: () => [...records.values()],
        snapshot: researchSnapshot,
        isCurrent: (panel) => drawer === panel,
        send: pageSend,
        rescan: scanDOM,
        refresh: () => refreshPageState(true),
        openJobs,
        bridgeReady: async () => {
          await refreshPageState(true);
          return !!pageState.bridge?.connected;
        },
        begin: () => {
          researchAbort?.abort();
          return (researchAbort = new AbortController());
        },
        abort: () => researchAbort?.abort(),
        finish: (controller) => {
          if (researchAbort === controller) researchAbort = null;
        },
        sync: async () => {
          scanDOM();
          const reset = pendingReset;
          pendingReset = false;
          const result = await send({
            type: 'INGEST',
            items: [...records.values()],
            author,
            pageUrl: location.href,
            reset,
            scopeKey: `${currentRoute}::${currentScope}`,
          });
          if (!result?.ok) throw Error(result?.error || '页面同步失败');
        },
      },
      scope,
      ids,
    );
  }
  async function openJobs() {
    const panel = createDrawer('处理任务', 'jobs');
    panel.body.textContent = '正在读取任务…';
    await refreshPageState(true);
    if (drawer === panel) renderJobs(panel);
  }
  function jobPaths(job) {
    const value = job.result || {};
    const cached =
      Array.isArray(value.localFiles) && value.localFiles.length ? value.localFiles : null;
    return [
      ...new Set(
        [
          ...(cached
            ? cached
            : [job.path, value.path, ...(Array.isArray(value.files) ? value.files : [])]),
          value.promptPath,
          value.firstFrame,
          value.analysisPath,
          value.reportPath,
          ...(Array.isArray(value.frames) ? value.frames : []),
        ].filter((p) => typeof p === 'string' && /\.(md|jpe?g|png|webp)$/i.test(p)),
      ),
    ];
  }
  function renderJobs(panel) {
    const body = panel.body;
    body.replaceChildren();
    body.append(node('p', '下载、首帧与分析都在本地处理。列表会自动更新。', { class: 'intro' }));
    const jobs = pageState.jobs || [];
    if (!jobs.length) {
      body.append(
        node('p', '还没有处理任务。在作品卡片或工具栏点下载、首帧或分析。', { class: 'empty' }),
      );
      return;
    }
    for (const job of jobs.slice(0, 100)) {
      const tile = node('article', undefined, { class: 'tile' }),
        heading = node('div', undefined, { class: 'row' });
      const title =
        job.type === 'research'
          ? `${job.scope === 'account' ? '账号' : '作品'}${job.mode === 'interaction' ? '互动' : '内容'}分析`
          : {
              download: '下载',
              frame: '提取首帧',
              analysis: 'Codex 分析',
              classify: '收藏 AI 分类',
              copywriting: '提取文案',
            }[job.type] || job.type;
      heading.append(
        node('strong', title),
        node(
          'span',
          { queued: '排队中', running: '处理中', done: '已完成', error: '失败' }[job.status] ||
            job.status,
          { class: 'status ' + (job.status === 'error' ? 'error' : '') },
        ),
      );
      tile.append(
        heading,
        node(
          'p',
          job.type === 'research'
            ? `@${job.authorHandle || ''}`
            : job.type === 'classify'
              ? `收藏库 · ${job.kind === 'authors' ? '达人' : '作品'}`
              : `作品 ${job.itemId || ''}`,
        ),
        node('p', job.message || ''),
      );
      const actions = node('div', undefined, { class: 'row actions' });
      if (job.type === 'copywriting' && job.itemId)
        actions.append(button('查看文案', () => openCopy(job.itemId)));
      for (const path of jobPaths(job))
        actions.append(
          button(path.endsWith('.md') ? '查看报告' : '查看图片', () => openAsset(path)),
        );
      if (job.type === 'research' && ['queued', 'running'].includes(job.status))
        actions.append(
          button('停止分析', async () => {
            const result = await pageSend({ type: 'PAGE_RESEARCH_CANCEL', jobId: job.id });
            showMessage(
              result?.ok ? '已请求停止，当前步骤结束后停止。' : result?.error || '停止失败',
            );
            await refreshPageState(true);
          }),
        );
      if (
        ['classify', 'copywriting'].includes(job.type) &&
        ['queued', 'running'].includes(job.status)
      )
        actions.append(
          button('停止任务', async () => {
            const result = await pageSend({ type: 'PAGE_AI_CANCEL', jobId: job.id });
            showMessage(
              result?.ok ? '已请求停止，当前步骤结束后停止。' : result?.error || '停止失败',
            );
            await refreshPageState(true);
          }),
        );
      tile.append(actions);
      body.append(tile);
    }
  }
  async function openAsset(path) {
    const panel = createDrawer(path.endsWith('.md') ? '分析报告' : '首帧 / 图片', 'asset');
    panel.body.textContent = '正在读取本地文件…';
    const result = await pageSend({ type: 'PAGE_ASSET', path });
    if (drawer !== panel) return;
    panel.body.replaceChildren();
    if (!result?.ok) {
      panel.body.textContent = result?.error || '读取失败';
      return;
    }
    if (result.dataUrl) {
      panel.body.append(
        node('img', undefined, { src: result.dataUrl, alt: '素材库实际图片', class: 'preview' }),
      );
    } else if (globalThis.CanzhaoAnalysisUI)
      globalThis.CanzhaoAnalysisUI.renderReport(panel.body, result.text || '');
    else panel.body.append(node('pre', result.text || '', { class: 'report' }));
    panel.body.append(button('返回任务', openJobs));
  }
  // Local first frames/images for library thumbnails, one read at a time and cached.
  const assetImages = new Map();
  let assetTail = Promise.resolve();
  function assetImage(path) {
    if (!assetImages.has(path)) {
      const work = assetTail
        .then(() => pageSend({ type: 'PAGE_ASSET', path }))
        .then(
          (result) =>
            result?.ok &&
            typeof result.dataUrl === 'string' &&
            result.dataUrl.startsWith('data:image/')
              ? result.dataUrl
              : null,
          () => null,
        );
      assetTail = work;
      assetImages.set(path, work);
    }
    return assetImages.get(path);
  }
  async function openLibrary() {
    if (!globalThis.CanzhaoLibraryUI) {
      showMessage('灵感库模块尚未加载，请刷新 TikTok 页面。');
      return;
    }
    return globalThis.CanzhaoLibraryUI.open({
      node,
      button,
      createDrawer,
      isCurrent: (panel) => drawer === panel,
      send: pageSend,
      runAction,
      openNote,
      openAsset,
      formatDate,
      openCopy,
      openJobs,
      freshCover: (id) => records.get(id)?.cover || '',
      assetImage,
    });
  }
  function openCopy(id) {
    if (!globalThis.CanzhaoCurationUI) {
      showMessage('文案模块尚未加载，请刷新 TikTok 页面。');
      return;
    }
    const item = records.get(id) || pageState.items?.find((item) => item.id === id),
      generation = routeGeneration,
      route = currentRoute;
    return globalThis.CanzhaoCurationUI.openCopy(
      {
        node,
        button,
        createDrawer,
        isCurrent: (panel) =>
          drawer === panel && route === location.pathname && generation === routeGeneration,
        item,
        openJobs,
        send: async (message) => {
          if (route !== location.pathname || generation !== routeGeneration)
            return { ok: false, error: '页面已切换，请重新打开文案面板。' };
          if (message.type === 'PAGE_COPYWRITING' && records.has(id)) {
            const result = await send({
              type: 'INGEST',
              items: [...records.values()],
              author,
              pageUrl: location.href,
              scopeKey: `${currentRoute}::${currentScope}`,
            });
            if (!result?.ok) return result;
            if (route !== location.pathname || generation !== routeGeneration)
              return { ok: false, error: '页面已切换，请重新打开文案面板。' };
          }
          return pageSend(message);
        },
      },
      id,
    );
  }
  function openNote(item) {
    const panel = createDrawer('标签与备注', 'note');
    const tags = node('input', undefined, {
      'aria-label': '素材标签',
      placeholder: '标签，用逗号分隔',
      style: 'width:100%;margin-bottom:12px',
    });
    tags.value = (item.tags || []).join(', ');
    const note = node('textarea', undefined, {
      'aria-label': '素材备注',
      placeholder: '这个作品哪里值得参考？',
    });
    note.value = item.note || '';
    const status = node('p', '', { class: 'notice', role: 'status' });
    panel.body.append(
      node('p', item.description || item.id, { class: 'intro' }),
      tags,
      note,
      button(
        '保存',
        async () => {
          const result = await runAction('UPDATE_ITEM', [item.id], {
            patch: {
              tags: tags.value
                .split(/[,，]/)
                .map((s) => s.trim())
                .filter(Boolean),
              note: note.value,
            },
          });
          if (result.ok) openLibrary();
          else status.textContent = result.error || '保存失败';
        },
        { class: 'primary' },
      ),
      status,
    );
  }
  function scheduleRender() {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(() => {
      if (!document.body) return;
      applyLayout();
      renderBadges();
      renderFloating();
    }, 180);
  }
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type === 'RESCAN') {
      scanDOM();
      respond({ ok: true });
    }
    if (message?.type === 'SHOW_INLINE') {
      minimized = false;
      scanDOM();
      applyLayout();
      renderBadges();
      renderFloating();
      floating?.host.scrollIntoView({ behavior: 'smooth', block: 'center' });
      respond({ ok: true });
    }
  });
  setInterval(() => {
    if (document.body && (!document.hidden || drawer?.view === 'jobs')) void refreshPageState();
  }, 12000);
  document.addEventListener(
    'click',
    (event) => {
      if (!/^\/@[^/]+\/?$/.test(location.pathname)) return;
      const candidate = event.target.closest?.('[role="tab"],[data-e2e$="-tab"]');
      const scope = scopeLabel(candidate);
      if (!scope) return;
      clickedScope = scope;
      if (scope !== currentScope) {
        clearPageUI();
        currentScope = scope;
        records.clear();
        pendingReset = true;
        scheduleIngest();
        for (const badge of document.querySelectorAll(
          '[data-canzhao-badge],[data-canzhao-multiple]',
        ))
          badge.remove();
      }
      setTimeout(scanDOM, 250);
    },
    true,
  );
  let scanTimer = null;
  const observer = new MutationObserver((mutations) => {
    const relevant = mutations.some(
      (mutation) =>
        !mutation.target.closest?.(
          '[data-canzhao-owned],[data-canzhao-badge],#canzhao-desk-helper',
        ) &&
        [...mutation.addedNodes].some(
          (node) =>
            node.nodeType === 1 &&
            !node.hasAttribute?.('data-canzhao-badge') &&
            !node.hasAttribute?.('data-canzhao-owned') &&
            node.id !== 'canzhao-desk-helper',
        ),
    );
    if (!relevant) return;
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scanDOM, 500);
  });
  observer.observe(document, { childList: true, subtree: true });
  document.addEventListener('DOMContentLoaded', scanDOM, { once: true });
  pageTheme = globalThis.CanzhaoTheme?.create(window, { onChange: renderThemeButton });
  searchUsers = globalThis.CanzhaoSearchUsers?.create({ window, send });
  profileRecovery = globalThis.CanzhaoProfileRecovery?.create(window, {
    getScope: () => currentScope,
    isResearchActive: () => !!researchAbort,
    getTrafficState: () => trafficClient?.read() || {},
    onRetry: () => {
      delete researchData.pagination.posts;
      showMessage('正在重新载入作品…');
    },
    onRecovered: () => {
      scanDOM();
      showMessage('作品已载入。');
    },
    onChange: scheduleRender,
  });
  trafficClient?.subscribe(() => {
    profileRecovery?.check(false);
    scheduleRender();
  });
  let observedSearch = location.search;
  setInterval(() => {
    const queryChanged = observedSearch !== location.search;
    observedSearch = location.search;
    if (resetRoute() || queryChanged) scanDOM();
  }, 500);
  scanDOM();
})();
