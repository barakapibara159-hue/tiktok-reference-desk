(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && root.document && !root.__CANZHAO_COLLECTOR_V1__) {
    root.__CANZHAO_COLLECTOR_V1__ = true;
    api.install(root);
  }
})(typeof window === 'object' ? window : null, function () {
  'use strict';
  const CHANNEL = 'CANZHAO_CAPTURE_V1';
  const LIMITS = Object.freeze({
    bytes: 4 * 1024 * 1024,
    nodes: 25000,
    depth: 18,
    items: 1500,
    children: 4000,
  });
  const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj || {}, key);
  const object = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
  const text = (value, max = 4000) => (typeof value === 'string' ? value.slice(0, max) : '');
  const first = (...values) =>
    values.find((value) => value !== undefined && value !== null && value !== '');

  function number(value) {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean')
      return null;
    if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
    if (typeof value !== 'string') return null;
    const input = value.trim().replace(/[,\s]/g, '');
    const match = /^(\d+(?:\.\d+)?)\s*([kmb万亿]?)$/i.exec(input);
    if (!match) return null;
    const factor = { k: 1e3, m: 1e6, b: 1e9, 万: 1e4, 亿: 1e8 }[match[2].toLowerCase()] || 1;
    const result = Number(match[1]) * factor;
    return Number.isFinite(result) ? result : null;
  }

  // Numeric TikTok IDs exceed JS integer precision. Reject rounded numbers.
  function id(value) {
    if (typeof value === 'number')
      return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
    return typeof value === 'string' && /^\d{5,30}$/.test(value) ? value : null;
  }

  function url(value) {
    if (Array.isArray(value)) return url(value.find((entry) => typeof entry === 'string'));
    if (object(value))
      return url(first(value.urlList, value.url_list, value.UrlList, value.url, value.Url));
    if (typeof value !== 'string' || value.length > 12000) return '';
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'https:' && !parsed.username && !parsed.password
        ? parsed.href
        : '';
    } catch {
      return '';
    }
  }

  function normalizeAuthor(raw) {
    if (!object(raw)) return null;
    if (object(raw.user)) raw = raw.user;
    const uniqueId = text(first(raw.uniqueId, raw.unique_id, raw.uniqueID), 128).replace(/^@/, '');
    const authorId = id(first(raw.id, raw.uid, raw.authorId));
    if (!uniqueId && !authorId) return null;
    const region = text(first(raw.region, raw.countryCode, raw.country_code), 100).trim() || null;
    return {
      id: authorId || '',
      uniqueId,
      nickname: text(first(raw.nickname, raw.nickName), 200),
      avatar: authorAvatar(raw),
      region,
      regionSource: region ? '公开作者数据字段' : null,
    };
  }

  function authorAvatar(raw) {
    // A present but empty/invalid thumbnail must not hide a usable larger URL.
    // Both web hydration and snake_case author payloads can wrap URL lists.
    const findUrl = (value, depth = 0) => {
      if (depth > 3) return '';
      if (typeof value === 'string') return url(value);
      const candidates = Array.isArray(value)
        ? value.slice(0, 16)
        : object(value)
          ? [value.urlList, value.url_list, value.UrlList, value.url, value.Url]
          : [];
      for (const candidate of candidates) {
        const found = findUrl(candidate, depth + 1);
        if (found) return found;
      }
      return '';
    };
    for (const candidate of [
      raw.avatarThumb,
      raw.avatarMedium,
      raw.avatarLarger,
      raw.avatar_thumb,
      raw.avatar_medium,
      raw.avatar_larger,
      raw.avatar_url,
      raw.avatar,
    ]) {
      const found = findUrl(candidate);
      if (found) return found;
    }
    return '';
  }

  function mergeAuthor(earlier, later) {
    if (!earlier) return later;
    if (!later) return earlier;
    const merged = { ...earlier, ...later };
    for (const key of ['id', 'uniqueId', 'nickname', 'avatar', 'region', 'regionSource'])
      merged[key] = later[key] || earlier[key];
    return merged;
  }

  // TikTok's top-level playAddr answers a plain request with an empty stub, so a
  // download needs the best non-DASH rendition instead: one direct address and
  // its /aweme/v1/play/ form, which TikTok re-signs for whoever asks.
  function videoUrls(video) {
    const list = (value) => {
      if (Array.isArray(value)) return value.slice(0, 20).flatMap(list);
      if (object(value))
        return list(first(value.urlList, value.url_list, value.UrlList, value.url, value.Url));
      const address = url(value);
      return address ? [address] : [];
    };
    const best =
      (Array.isArray(video.bitrateInfo) ? video.bitrateInfo.slice(0, 100) : [])
        .filter(
          (entry) =>
            object(entry) &&
            Number.isFinite(entry.QualityType) &&
            String(entry.Format || '').toLowerCase() !== 'dash',
        )
        .sort((a, b) => a.QualityType - b.QualityType)
        .map((entry) => list(first(entry.PlayAddr, entry.playAddr, entry.play_addr)))
        .find((urls) => urls.length) || [];
    const aweme = (address) => address.includes('/aweme/v1/play/');
    return [
      ...new Set(
        [
          best.find((address) => !aweme(address)),
          best.find(aweme),
          ...list(first(video.playAddr, video.play_addr)),
          ...list(first(video.downloadAddr, video.download_addr)),
        ].filter(Boolean),
      ),
    ].slice(0, 3);
  }

  function mergeItem(earlier, later) {
    if (!earlier) return later;
    const merged = {
      ...earlier,
      ...later,
      author: mergeAuthor(earlier.author, later.author),
      stats: {},
    };
    for (const key of ['views', 'likes', 'comments', 'shares', 'saves'])
      merged.stats[key] = later.stats[key] ?? earlier.stats[key] ?? null;
    for (const key of ['description', 'cover', 'downloadUrl'])
      merged[key] = later[key] || earlier[key];
    for (const key of ['createTime', 'duration']) merged[key] = later[key] ?? earlier[key] ?? null;
    if (!later.images.length) merged.images = earlier.images;
    if (!later.downloadUrls?.length) merged.downloadUrls = earlier.downloadUrls || [];
    return merged;
  }

  function normalizeItem(raw, authors = new Map()) {
    if (!object(raw)) return null;
    if (object(raw.itemStruct)) raw = raw.itemStruct;
    const itemId = id(first(raw.id, raw.aweme_id, raw.itemId));
    if (!itemId) return null;
    const video = object(raw.video) ? raw.video : {};
    const photo = first(raw.imagePost, raw.image_post_info, raw.imagePostInfo);
    const stats = {
      ...(object(raw.statistics) ? raw.statistics : {}),
      ...(object(raw.stats) ? raw.stats : {}),
      ...(object(raw.statsV2) ? raw.statsV2 : {}),
    };
    // Avoid collecting comment IDs and unrelated hydration entities as videos.
    if (!own(raw, 'video') && !photo && !own(stats, 'playCount') && !own(stats, 'play_count'))
      return null;
    let author = normalizeAuthor(raw.author);
    const authorRef =
      typeof raw.author === 'string' ? raw.author : first(raw.authorId, raw.author_id);
    if (!author && authorRef) author = authors.get(String(authorRef)) || null;
    if (author) {
      const known = authors.get(author.uniqueId) || authors.get(author.id);
      if (known) author = mergeAuthor(known, author);
    }
    author ||= { id: '', uniqueId: '', nickname: '', avatar: '', region: null, regionSource: null };
    const images = (
      Array.isArray(photo?.images) ? photo.images : Array.isArray(raw.images) ? raw.images : []
    )
      .slice(0, 100)
      .map((image) => url(first(image.displayImage, image.imageURL, image.image_url, image)))
      .filter(Boolean);
    let duration = number(first(video.duration, raw.duration));
    // TikTok web video.duration uses seconds; aweme payloads use milliseconds.
    if (duration !== null && own(raw, 'aweme_id')) duration /= 1000;
    if (duration !== null && duration > 86400) duration = null;
    let createTime = number(first(raw.createTime, raw.create_time));
    if (createTime !== null && createTime > 1e12) createTime /= 1000;
    if (createTime !== null && (createTime < 946684800 || createTime > 4102444800))
      createTime = null;
    const kind = photo || images.length ? 'photo' : 'video';
    const downloadUrls = kind === 'video' ? videoUrls(video) : [];
    const handle = author.uniqueId && /^[\w.-]+$/.test(author.uniqueId) ? author.uniqueId : '_';
    return {
      id: itemId,
      kind,
      url: `https://www.tiktok.com/@${handle}/${kind}/${itemId}`,
      description: text(first(raw.desc, raw.description, raw.title)),
      author,
      createTime,
      duration,
      isPinned: raw.isPinnedItem === true || raw.isPinned === true,
      stats: {
        views: number(first(stats.playCount, stats.play_count, stats.viewCount)),
        likes: number(first(stats.diggCount, stats.digg_count, stats.likeCount)),
        comments: number(first(stats.commentCount, stats.comment_count)),
        shares: number(first(stats.shareCount, stats.share_count)),
        saves: number(first(stats.collectCount, stats.collect_count, stats.bookmarkCount)),
      },
      cover: url(first(video.cover, video.originCover, video.dynamicCover, images[0])),
      downloadUrl: downloadUrls[0] || '',
      downloadUrls,
      images,
      source: 'page-json',
      capturedAt: new Date().toISOString(),
    };
  }

  function routeKey(pageUrl) {
    try {
      return new URL(pageUrl).pathname.replace(/\/+$/, '') || '/';
    } catch {
      return '/';
    }
  }

  function matchesRoute(item, pageUrl) {
    const route = routeKey(pageUrl);
    const match = /^\/@([^/]+)(?:\/(video|photo)\/(\d+))?\/?$/.exec(route);
    if (!match) return true;
    if (match[3]) return item.id === match[3];
    // An unknown author cannot establish membership in a creator profile.
    return item.author?.uniqueId?.toLowerCase() === decodeURIComponent(match[1]).toLowerCase();
  }

  function extract(data, pageUrl = '', options = {}) {
    const stack = [{ value: data, depth: 0 }],
      candidates = [],
      authors = new Map(),
      preferredAuthors = [];
    const seen = new Set();
    let visited = 0;
    while (stack.length && visited++ < LIMITS.nodes) {
      const { value, depth } = stack.pop();
      if (!value || typeof value !== 'object' || seen.has(value) || depth > LIMITS.depth) continue;
      seen.add(value);
      if (Array.isArray(value)) {
        for (let i = Math.min(value.length, LIMITS.children) - 1; i >= 0; i--)
          stack.push({ value: value[i], depth: depth + 1 });
        continue;
      }
      if (own(value, 'uniqueId') || own(value, 'unique_id') || own(value, 'uniqueID')) {
        const author = normalizeAuthor(value);
        if (author) {
          for (const key of [author.id, author.uniqueId].filter(Boolean)) {
            const existing = authors.get(key);
            authors.set(key, mergeAuthor(existing, author));
          }
        }
      }
      if (object(value.userInfo?.user)) preferredAuthors.push(value.userInfo.user);
      if (own(value, 'video') || own(value, 'imagePost') || own(value, 'image_post_info'))
        candidates.push(value);
      for (const child of Object.values(value).slice(0, LIMITS.children).reverse()) {
        if (child && typeof child === 'object') stack.push({ value: child, depth: depth + 1 });
      }
    }
    const records = new Map();
    for (const candidate of candidates) {
      const record = normalizeItem(candidate, authors);
      if (record && (options.allItems || !pageUrl || matchesRoute(record, pageUrl)))
        records.set(record.id, mergeItem(records.get(record.id), record));
      if (records.size >= LIMITS.items) break;
    }
    const route = /^\/@([^/]+)/.exec(routeKey(pageUrl));
    const handle = route ? decodeURIComponent(route[1]).toLowerCase() : '';
    let author =
      [...preferredAuthors.map(normalizeAuthor), ...authors.values()]
        .filter(Boolean)
        .find((value) => handle && value.uniqueId.toLowerCase() === handle) || null;
    if (author) author = authors.get(author.uniqueId) || author;
    return {
      items: [...records.values()],
      author,
      visited,
      truncated: !!stack.length,
      regionEvidence: regionEvidence(data, pageUrl),
    };
  }

  function regionEvidence(data, pageUrl) {
    const handle = /^\/@([^/]+)/.exec(routeKey(pageUrl))?.[1];
    if (!handle) return null;
    const scope = data?.__DEFAULT_SCOPE__;
    const profiles = [
      [
        scope?.['webapp.user-detail']?.userInfo?.user,
        '__DEFAULT_SCOPE__["webapp.user-detail"].userInfo.user',
      ],
      [data?.userInfo?.user, 'userInfo.user'],
      [data?.user, 'user'],
      ...Object.entries(data?.UserModule?.users || {})
        .slice(0, 100)
        .map(([key, value]) => [value, `UserModule.users["${text(key, 128)}"]`]),
    ];
    const match = profiles.find(
      ([value]) =>
        normalizeAuthor(value)?.uniqueId?.toLowerCase() ===
        decodeURIComponent(handle).toLowerCase(),
    );
    if (!match) return null;
    const [profile, sourcePath] = match;
    return {
      handle: decodeURIComponent(handle),
      profileSeen: true,
      sourcePath,
      fields: ['region', 'countryCode', 'country_code'].map((key) => ({
        key,
        present: own(profile, key),
        value: text(profile[key], 100) || null,
      })),
      viewerRegion: text(scope?.['webapp.app-context']?.region, 100) || null,
      checkedAt: new Date().toISOString(),
    };
  }

  function parse(json, pageUrl, options) {
    if (typeof json !== 'string' || json.length > LIMITS.bytes) return { items: [], author: null };
    try {
      return extract(JSON.parse(json), pageUrl, options);
    } catch {
      return { items: [], author: null };
    }
  }

  function isRelevantApi(input, origin) {
    try {
      const parsed = new URL(typeof input === 'string' ? input : input?.url || input?.href, origin);
      return (
        parsed.origin === origin &&
        /^\/api\/(?:post|item|user|comment|recommend|search|challenge|music|explore)\//.test(
          parsed.pathname,
        )
      );
    } catch {
      return false;
    }
  }

  function install(win) {
    let currentRoute = routeKey(win.location.href);
    let lastScripts = new WeakMap();
    const identities = new Map(),
      parents = new Map();
    let relationClick = null;
    // Observe only native list-open actions. This is not a command channel and
    // never initiates requests or clicks from MAIN.
    win.document.addEventListener(
      'click',
      (event) => {
        const element = event.target?.closest?.(
          '[data-e2e="followers"],[data-e2e="following"],[data-e2e="followers-tab"],[data-e2e="following-tab"]',
        );
        if (!element) return;
        relationClick = {
          kind: element.getAttribute('data-e2e').startsWith('followers')
            ? 'followers'
            : 'following',
          route: routeKey(win.location.href),
          at: Date.now(),
        };
      },
      true,
    );
    const relation = () => {
      try {
        const visible = (element) =>
          element &&
          element.getClientRects().length &&
          !element.closest('[hidden],[aria-hidden="true"]');
        let dialogSeen = false;
        for (const dialog of win.document.querySelectorAll(
          '[role="dialog"],[data-e2e="follow-info-popup"]',
        )) {
          if (!visible(dialog)) continue;
          dialogSeen = true;
          const selected = [
            ...dialog.querySelectorAll(
              '[role="tab"][aria-selected="true"],[data-e2e="followers-tab"][aria-selected="true"],h1,h2,[data-e2e="follow-popup-title"]',
            ),
          ].filter(visible);
          if (
            selected.some((element) =>
              /^(?:Following|关注)(?:\s*[\d,.万KM]+)?$/i.test(element.textContent.trim()),
            )
          )
            return '';
          if (
            selected.some((element) =>
              /^(?:Followers|粉丝)(?:\s*[\d,.万KM]+)?$/i.test(element.textContent.trim()),
            )
          )
            return 'followers';
        }
        // Native list requests can start before the modal is painted.
        if (
          relationClick?.kind === 'followers' &&
          relationClick.route === routeKey(win.location.href) &&
          (dialogSeen || Date.now() - relationClick.at < 3000)
        )
          return 'followers';
        return '';
      } catch {
        return '';
      }
    };
    const publish = (result, pageUrl) => {
      if (routeKey(pageUrl) !== routeKey(win.location.href)) return;
      if (!result.items.length && !result.author) return;
      win.postMessage(
        {
          channel: CHANNEL,
          pageUrl,
          routeKey: routeKey(pageUrl),
          items: result.items,
          author: result.author,
          regionEvidence: result.regionEvidence,
        },
        win.location.origin,
      );
    };
    const processData = (data, pageUrl, requestUrl = '', requestRelation = '') => {
      if (routeKey(pageUrl) !== routeKey(win.location.href)) return;
      publish(extract(data, pageUrl, { allItems: true }), pageUrl);
      const research = win.CanzhaoResearch;
      if (!research) return;
      const target = research.route(pageUrl);
      if (!target) return;
      const key = target.handle.toLowerCase();
      const found = research.profileIdentity(data, pageUrl);
      if (found) {
        const known = identities.get(key);
        identities.set(
          key,
          known && (!known.id || !found.id || known.id === found.id)
            ? { ...known, ...found, secUid: found.secUid || known.secUid, id: found.id || known.id }
            : found,
        );
        if (identities.size > 100) identities.delete(identities.keys().next().value);
      }
      const result = research.extract(data, {
        pageUrl,
        requestUrl,
        author: identities.get(key),
        relation: requestRelation,
        parents,
        hydration: !requestUrl,
      });
      if (!result) return;
      for (const entry of result.comments) {
        parents.set(entry.id, entry.itemId);
        if (parents.size > 6000) parents.delete(parents.keys().next().value);
      }
      win.postMessage(result, win.location.origin);
    };
    const processJson = (json, pageUrl, requestUrl = '', requestRelation = '') => {
      if (typeof json !== 'string' || json.length > LIMITS.bytes) return;
      try {
        processData(JSON.parse(json), pageUrl, requestUrl, requestRelation);
      } catch {
        /* Invalid JSON is ignored. */
      }
    };
    const scan = () => {
      const pageUrl = win.location.href;
      for (const script of win.document.querySelectorAll(
        'script#__UNIVERSAL_DATA_FOR_REHYDRATION__,script#SIGI_STATE,script#__NEXT_DATA__,script[type="application/json"]',
      )) {
        const json = script.textContent || '';
        if (!json || json.length > LIMITS.bytes || lastScripts.get(script) === json) continue;
        lastScripts.set(script, json);
        // ISOLATED content applies current profile/tab visibility. Liked tabs can
        // legitimately contain other creators, so MAIN keeps a bounded pool.
        processJson(json, pageUrl);
      }
    };
    const readResponse = async (response, pageUrl, requestUrl, requestRelation) => {
      try {
        if (!response.ok || Number(response.headers.get('content-length') || 0) > LIMITS.bytes)
          return;
        const type = response.headers.get('content-type') || '';
        if (type && !/json|text\/plain/.test(type)) return;
        const clone = response.clone();
        let body = '';
        if (clone.body?.getReader) {
          const reader = clone.body.getReader(),
            decoder = new TextDecoder();
          let bytes = 0;
          while (true) {
            const result = await reader.read();
            if (result.done) break;
            bytes += result.value.byteLength;
            if (bytes > LIMITS.bytes) {
              reader.cancel().catch(() => {});
              return;
            }
            body += decoder.decode(result.value, { stream: true });
          }
          body += decoder.decode();
        } else body = await clone.text();
        processJson(body, pageUrl, requestUrl, requestRelation);
      } catch {
        /* Passive observation must never change TikTok request behavior. */
      }
    };
    if (typeof win.fetch === 'function') {
      const originalFetch = win.fetch;
      win.fetch = function (...args) {
        const pageUrl = win.location.href;
        const relevant = isRelevantApi(args[0], win.location.origin);
        const requestRelation = relevant ? relation() : '';
        const result = originalFetch.apply(this, args);
        if (relevant)
          result
            .then((response) => {
              void readResponse(response, pageUrl, args[0], requestRelation);
            })
            .catch(() => {});
        return result;
      };
    }
    if (win.XMLHttpRequest?.prototype) {
      const originalOpen = win.XMLHttpRequest.prototype.open;
      const requests = new WeakMap();
      win.XMLHttpRequest.prototype.open = function (method, requestUrl, ...rest) {
        requests.set(this, {
          relevant: isRelevantApi(requestUrl, win.location.origin),
          pageUrl: win.location.href,
          requestUrl,
          relation: relation(),
        });
        if (!this.__canzhaoObserved) {
          this.__canzhaoObserved = true;
          this.addEventListener('load', () => {
            const request = requests.get(this);
            if (!request?.relevant || this.status < 200 || this.status >= 300) return;
            try {
              if (this.responseType === 'json') {
                // The JSON already exists in page memory; traversal is bounded.
                processData(this.response, request.pageUrl, request.requestUrl, request.relation);
              } else if (!this.responseType || this.responseType === 'text')
                processJson(
                  this.responseText,
                  request.pageUrl,
                  request.requestUrl,
                  request.relation,
                );
            } catch {
              /* Opaque response. */
            }
          });
        }
        return originalOpen.call(this, method, requestUrl, ...rest);
      };
    }
    // No command listener exists in MAIN world. Only passive page data can cross.
    win.addEventListener('DOMContentLoaded', scan, { once: true });
    let scheduled = false;
    const observer = new win.MutationObserver((records) => {
      if (
        scheduled ||
        !records.some((record) =>
          [...record.addedNodes].some(
            (node) =>
              node.nodeName === 'SCRIPT' || (node.nodeType === 1 && node.querySelector?.('script')),
          ),
        )
      )
        return;
      scheduled = true;
      win.setTimeout(() => {
        scheduled = false;
        scan();
      }, 350);
    });
    observer.observe(win.document, { childList: true, subtree: true });
    win.setInterval(() => {
      const nextRoute = routeKey(win.location.href);
      if (nextRoute !== currentRoute) {
        currentRoute = nextRoute;
        lastScripts = new WeakMap();
        parents.clear();
        scan();
      }
    }, 650);
    scan();
  }

  return {
    CHANNEL,
    LIMITS,
    number,
    id,
    url,
    normalizeAuthor,
    normalizeItem,
    routeKey,
    matchesRoute,
    extract,
    parse,
    isRelevantApi,
    install,
  };
});
