'use strict';
// The pairing file is written by the local library launcher. A fresh clone has
// none, and everything that does not need the local library still works.
try {
  importScripts('local-config.js');
} catch {}
importScripts('common.js', 'region.js', 'media.js', 'research.js', 'traffic.js', 'search-state.js');
const C = globalThis.Canzhao;
chrome.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });
let serial = Promise.resolve();
function lock(fn) {
  const p = serial.then(fn, fn);
  serial = p.catch(() => {});
  return p;
}
// Someone who never set up the local library is not told to connect it after every save.
const paired = async () => !!(await prefs()).bridgeToken;
async function prefs() {
  const s = await chrome.storage.local.get('settings');
  return {
    bridgeUrl: 'http://127.0.0.1:18765',
    bridgeToken: '',
    ...globalThis.CANZHAO_CONFIG,
    ...s.settings,
  };
}
async function bridge(path, method = 'GET', body) {
  const settings = await prefs();
  const u = new URL(settings.bridgeUrl || 'http://127.0.0.1:18765');
  if (
    u.protocol !== 'http:' ||
    u.hostname !== '127.0.0.1' ||
    u.pathname !== '/' ||
    u.username ||
    u.password ||
    u.search ||
    u.hash
  )
    throw Error('本地地址必须为 http://127.0.0.1:端口');
  if (!settings.bridgeToken)
    throw Error('请先运行“启动本地素材库.command”，然后在扩展管理页重新加载参照。');
  let res;
  try {
    res = await fetch(u.origin + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + settings.bridgeToken,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(6000),
    });
  } catch (e) {
    throw Error(
      e?.name === 'TimeoutError'
        ? '本地服务响应超时，请稍后重试。'
        : '本地服务未启动：请双击「启动本地素材库.command」。',
    );
  }
  const data = await res.json();
  if (!res.ok || data.ok === false) throw Error(data.error || '本地服务请求失败');
  return data;
}
async function health() {
  try {
    return { connected: true, ...(await bridge('/health')) };
  } catch (e) {
    return { connected: false, error: e.message };
  }
}
const keyAuthor = (a) => a.uniqueId?.toLowerCase() || a.id;
function combine(list, items) {
  const m = new Map((list || []).map((x) => [x.id, x]));
  for (const x of items) m.set(x.id, C.merge(m.get(x.id), x));
  return [...m.values()];
}
function authors(list, newAuthors) {
  const m = new Map((list || []).map((x) => [keyAuthor(x), x]));
  for (const a of newAuthors.filter(Boolean)) {
    const key = keyAuthor(a),
      old = m.get(key);
    // A later item-list response often omits fields present on the profile.
    // Never carry a country across conflicting stable account IDs.
    const differentIds = old && /^\d+$/.test(old.id) && /^\d+$/.test(a.id) && old.id !== a.id;
    if (!old || differentIds) {
      m.set(key, a);
      continue;
    }
    const merged = { ...old, ...a };
    for (const field of ['id', 'nickname', 'avatar'])
      if (!a[field] || (field !== 'avatar' && a[field] === a.uniqueId && old[field]))
        merged[field] = old[field];
    if (!a.region) {
      merged.region = old.region || null;
      merged.regionSource = old.regionSource || null;
    } else merged.regionSource = a.regionSource || null;
    m.set(key, merged);
  }
  return [...m.values()];
}
function favoriteLibrary(value = {}) {
  // Legacy library entries did not always record a boolean. Preserve their old
  // meaning; new job-only entries are explicitly false at insertion time.
  return {
    ...value,
    items: (value.items || []).map((x) => ({ ...x, favorite: x.favorite !== false })),
    authors: (value.authors || []).map((a) => ({ ...a, favorite: a.favorite !== false })),
  };
}
function categoryValue(value) {
  if (typeof value !== 'string' || value.includes('\0') || value.trim().length > 80)
    throw Error('分类名称需为 80 字以内的文字');
  return value.trim();
}
async function localLibrary() {
  return favoriteLibrary((await chrome.storage.local.get('library')).library);
}
async function syncLibrary() {
  let local = await localLibrary();
  if (local.dirty) {
    let batch = [],
      size = 0;
    for (const item of local.items) {
      const bytes = new TextEncoder().encode(JSON.stringify(item)).length;
      if (batch.length && (batch.length >= 100 || size + bytes > 500000)) {
        await bridge('/items', 'POST', { items: batch });
        batch = [];
        size = 0;
      }
      batch.push(item);
      size += bytes;
    }
    if (batch.length) await bridge('/items', 'POST', { items: batch });
    for (const author of local.authors) await bridge('/authors', 'POST', { author });
    local.dirty = false;
    await chrome.storage.local.set({ library: local });
  }
  const remote = favoriteLibrary(await bridge('/library'));
  // The desktop database is authoritative for notes and favourite toggles after sync.
  const merged = {
    items: combine(remote.items || [], local.items),
    authors: authors(local.authors, remote.authors || []),
    dirty: false,
  };
  for (const remoteItem of remote.items || []) {
    const i = merged.items.findIndex((x) => x.id === remoteItem.id);
    if (i >= 0)
      for (const k of [
        'favorite',
        'tags',
        'note',
        'category',
        'firstFrame',
        'localFiles',
        'analysisPath',
        'aiCategory',
        'copywriting',
      ])
        if (remoteItem[k] !== undefined) merged.items[i][k] = remoteItem[k];
  }
  await chrome.storage.local.set({ library: merged });
  return merged;
}
async function context(sender) {
  const [cache, s] = await Promise.all([
    chrome.storage.local.get('pages'),
    chrome.storage.session.get('lastTabId'),
  ]);
  const pages = cache.pages || {};
  const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  let pinned;
  try {
    pinned = Number(new URL(sender?.url).searchParams.get('sourceTab')) || undefined;
  } catch {}
  const isTikTok = !!C.url(active?.url);
  const tabId = pinned || (isTikTok ? active.id : s.lastTabId);
  let page = pages[tabId] || {
    items: [],
    authors: [],
    pageUrl: isTikTok && !pinned ? active.url : '',
  };
  if (
    isTikTok &&
    tabId === active.id &&
    page.pageUrl &&
    new URL(active.url).pathname !== new URL(page.pageUrl).pathname
  )
    page = { items: [], authors: [], pageUrl: active.url };
  return { ...page, tabId };
}
async function ingest(msg, sender) {
  const { given, tabId: id } = await currentPage(msg, sender);
  const parsed = (Array.isArray(msg.items) ? msg.items : [])
    .slice(0, 3000)
    .map(C.item)
    .filter(Boolean);
  const s = await chrome.storage.local.get('pages');
  const pages = s.pages || {};
  let p = pages[id];
  if (msg.reset === true || !p || !sameRoute(p.pageUrl, given.href))
    p = { items: [], authors: [], pageUrl: given.href };
  p.items = combine(p.items, parsed).slice(-3000);
  p.authors = authors(p.authors, [C.author(msg.author), ...parsed.map((x) => x.author)]);
  p.pageUrl = given.href;
  p.updatedAt = Date.now();
  pages[id] = p;
  const sorted = Object.keys(pages).sort((a, b) => pages[b].updatedAt - pages[a].updatedAt);
  for (const x of sorted.slice(12)) delete pages[x];
  await chrome.storage.local.set({ pages });
  await chrome.storage.session.set({ lastTabId: id });
  await rememberOpenedProfile(id, sender.documentId || '', given.href).catch(() => {});
  return { count: p.items.length };
}
async function saveItems(items, { importing = false, category } = {}) {
  if (!Array.isArray(items) || items.length > 3000) throw Error('单次最多保存 3000 条素材');
  const parsed = items.map(C.item).filter(Boolean);
  if (parsed.length !== items.length)
    throw Error('存在无效的视频链接或 ID，本次未保存；请检查导入数据');
  if (!parsed.length) throw Error('请先选择有效的视频或图集');
  const local = await localLibrary();
  local.items = combine(local.items, parsed);
  // C.merge intentionally preserves curation during capture; a user pressing
  // Save is an explicit state change and must also re-favorite a tombstone.
  const wanted = new Map(parsed.map((x) => [x.id, importing ? x.favorite !== false : true]));
  for (const item of local.items)
    if (wanted.has(item.id)) {
      item.favorite = wanted.get(item.id);
      if (category !== undefined) item.category = category;
    }
  local.dirty = true;
  await chrome.storage.local.set({ library: local });
  try {
    await syncLibrary();
    return { items: (await localLibrary()).items, synced: true };
  } catch (e) {
    return {
      items: local.items,
      synced: false,
      ...((await paired())
        ? { warning: '已收藏到浏览器；本地素材库连接后同步。' + e.message }
        : {}),
    };
  }
}
const downloadJob = (item, status, message) => ({
  id: crypto.randomUUID(),
  type: 'download',
  itemId: item.id,
  status,
  message,
});
const downloadFile = (item, suffix) =>
  `参照/${item.author.uniqueId.replace(/[^\w.-]/g, '_')}/${item.id}${suffix}`;
async function recordDownloads(jobs) {
  if (!jobs.length) return;
  const s = await chrome.storage.local.get('downloadJobs');
  await chrome.storage.local.set({
    downloadJobs: [...jobs, ...(s.downloadJobs || [])].slice(0, 300),
  });
}
// Without the local library the browser saves the files itself. Photo addresses
// are plain signed CDN links Chrome can download directly. A video address only
// answers inside the TikTok page (its session cookie plus Referer), so videos go
// back to the content script as a plan; see page-download.js.
// A video's validated addresses in the order worth trying. TikTok re-signs the
// /aweme/v1/play/ form for whoever asks, so it goes first.
function videoCandidates(item) {
  const urls = [
    ...new Set(
      [item.downloadUrl, ...(item.downloadUrls || [])]
        .map((value) => C.url(value, true))
        .filter(Boolean),
    ),
  ];
  urls.sort((a, b) => b.includes('/aweme/v1/play/') - a.includes('/aweme/v1/play/'));
  return urls.slice(0, 8);
}
async function browserDownload(items) {
  const jobs = [],
    pageDownloads = [];
  for (const item of items) {
    if (item.kind !== 'photo') {
      const urls = videoCandidates(item);
      if (urls.length) pageDownloads.push({ id: item.id, urls });
      else
        jobs.push(downloadJob(item, 'error', '没有读到这条视频的地址；请打开该视频，或稍后再试。'));
      continue;
    }
    const urls = (item.images || []).map((value) => C.url(value, true)).filter(Boolean);
    if (!urls.length) {
      jobs.push(downloadJob(item, 'error', '没有读到图集原图地址；请打开该图集后重试。'));
      continue;
    }
    for (const [i, url] of urls.entries()) {
      const job = downloadJob(item, 'running', '已交给 Chrome 下载，等待完成');
      try {
        job.downloadId = await chrome.downloads.download({
          url,
          filename: downloadFile(item, `_${i + 1}.jpg`),
          conflictAction: 'uniquify',
          saveAs: false,
        });
      } catch (e) {
        job.status = 'error';
        job.message = e.message;
      }
      jobs.push(job);
    }
  }
  await recordDownloads(jobs);
  return {
    jobs,
    pageDownloads,
    warning: '本地服务未连接：文件会进入 Chrome 下载目录，首帧和分析需要本地素材库。',
  };
}
// The planned addresses failed inside the page: read the work's public page again,
// whatever the age of the stored addresses, and return what it lists.
async function refreshPageMedia(msg, page) {
  const lib = await localLibrary();
  const item = [...page.items, ...lib.items].find((x) => x.id === msg.id);
  if (!item || item.kind === 'photo') throw Error('只能刷新当前页面已读取的视频');
  return { urls: videoCandidates(await resolveMedia(item, page, true)) };
}
// The content script fetched one planned video inside the page and hands over a
// blob: address of its own origin, or reports how that attempt ended.
async function savePageMedia(msg, page) {
  const lib = await localLibrary();
  const item = [...page.items, ...lib.items].find((x) => x.id === msg.id);
  if (!item || item.kind === 'photo') throw Error('只能保存当前页面已读取的视频');
  const record = (job) => lock(() => recordDownloads([job]));
  if (typeof msg.error === 'string') {
    await record(downloadJob(item, 'error', msg.error.slice(0, 300) || '下载失败'));
    return {};
  }
  if (msg.linked === true) {
    await record(downloadJob(item, 'done', '已由浏览器保存到下载目录'));
    return {};
  }
  const origin = new URL(page.pageUrl).origin;
  if (typeof msg.blobUrl !== 'string' || !/^blob:https:\/\/[\w.-]+\/[\w-]{1,64}$/.test(msg.blobUrl))
    throw Error('视频数据无效');
  if (!msg.blobUrl.startsWith(`blob:${origin}/`)) throw Error('视频数据不属于当前页面');
  const filename = downloadFile(item, '.mp4');
  const downloadId = await chrome.downloads.download({
    url: msg.blobUrl,
    filename,
    conflictAction: 'uniquify',
    saveAs: false,
  });
  // The data is already on this machine, so the download settles within moments.
  let state = 'in_progress';
  for (let waited = 0; state === 'in_progress' && waited < 60000; waited += 250) {
    const [entry] = await chrome.downloads.search({ id: downloadId });
    state = entry?.state || 'interrupted';
    if (state === 'in_progress') await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (state === 'interrupted') throw Error('浏览器未能保存视频');
  await record({
    ...downloadJob(
      item,
      state === 'complete' ? 'done' : 'running',
      state === 'complete' ? `已保存到下载目录：${filename}` : '已交给 Chrome 下载，等待完成',
    ),
    downloadId,
  });
  return { filename };
}
const sameRoute = (a, b) => {
  try {
    const x = new URL(a),
      y = new URL(b);
    return x.origin === y.origin && x.pathname === y.pathname;
  } catch {
    return false;
  }
};
async function currentPage(msg, sender) {
  if (
    sender.id !== chrome.runtime.id ||
    sender.frameId !== 0 ||
    !Number.isInteger(sender.tab?.id) ||
    sender.tab.id < 0 ||
    !C.url(sender.url) ||
    !C.url(msg.pageUrl) ||
    (sender.documentLifecycle !== undefined && sender.documentLifecycle !== 'active')
  )
    throw Error('仅支持当前 TikTok 页面内的参照操作');
  const given = new URL(msg.pageUrl),
    source = new URL(sender.url);
  if (source.origin !== given.origin) throw Error('页面已切换，请刷新参照数据后重试');
  const tab = await chrome.tabs.get(sender.tab.id);
  // Chrome can retain the initial document URL in MessageSender after pushState.
  // The live tab establishes the current route; the trusted sender still binds
  // this request to the same TikTok origin and active top-level document.
  if (tab?.id !== sender.tab.id || !C.url(tab?.url) || !sameRoute(tab.url, given.href))
    throw Error('页面已切换，请刷新参照数据后重试');
  return {
    given,
    tabId: sender.tab.id,
    documentId: typeof sender.documentId === 'string' ? sender.documentId : '',
    priority: tab.active === true,
  };
}
async function pageContext(msg, sender, requireCache = false) {
  const { given, tabId, documentId, priority } = await currentPage(msg, sender);
  const { pages = {} } = await chrome.storage.local.get('pages');
  const cached = pages[sender.tab.id];
  if (!cached || !sameRoute(cached.pageUrl, given.href)) {
    if (requireCache) throw Error('页面已切换，请刷新参照数据后重试');
    return { items: [], authors: [], pageUrl: given.href, tabId, documentId, priority };
  }
  return { ...cached, tabId, documentId, priority };
}
const searchState = CanzhaoSearchState.create({
  load: async () => (await chrome.storage.local.get('openedProfiles')).openedProfiles,
  save: (openedProfiles) => chrome.storage.local.set({ openedProfiles }),
});
const searchOpenPending = new Map(),
  visitedProfiles = new Map();
async function currentSearch(msg, sender) {
  if (
    sender.id !== chrome.runtime.id ||
    sender.frameId !== 0 ||
    !Number.isInteger(sender.tab?.id) ||
    sender.tab.id < 0 ||
    (sender.documentLifecycle !== undefined && sender.documentLifecycle !== 'active')
  )
    throw Error('仅支持当前 TikTok 顶层搜索页');
  const given = CanzhaoSearchState.route(msg.pageUrl);
  let source;
  try {
    source = new URL(sender.url);
  } catch {}
  if (!given || !source || source.origin !== given.origin || !C.url(sender.url))
    throw Error('搜索页面来源无效');
  const tab = await chrome.tabs.get(sender.tab.id),
    live = CanzhaoSearchState.route(tab?.url);
  if (tab?.id !== sender.tab.id || !live || live.key !== given.key)
    throw Error('搜索词已切换，请等待当前结果同步后重试');
  return {
    tabId: sender.tab.id,
    documentId: typeof sender.documentId === 'string' ? sender.documentId : '',
    key: given.key,
    pageUrl: msg.pageUrl,
  };
}
async function rememberOpenedProfile(tabId, documentId, pageUrl) {
  const handle = CanzhaoSearchState.profileHandle(pageUrl);
  if (!handle) return;
  const key = `${documentId}:${handle}`;
  if (visitedProfiles.get(tabId) === key) return;
  await searchState.mark([handle]);
  visitedProfiles.set(tabId, key);
  if (visitedProfiles.size > 200) visitedProfiles.delete(visitedProfiles.keys().next().value);
}
async function observeOpenProfiles() {
  // Only currently open, permitted TikTok tabs are inspected; no browser history.
  const tabs = await chrome.tabs.query({ url: ['https://*.tiktok.com/*'] });
  const handles = [
    ...new Set(
      (tabs || [])
        .slice(0, 3000)
        .map((tab) => CanzhaoSearchState.profileHandle(tab.url))
        .filter(Boolean),
    ),
  ];
  if (handles.length) await searchState.mark(handles, { onlyNew: true });
}
async function searchDispatch(msg, sender) {
  const owner = await currentSearch(msg, sender);
  if (msg.type === 'PAGE_SEARCH_SYNC' || msg.type === 'PAGE_SEARCH_STATE') {
    if (msg.type === 'PAGE_SEARCH_SYNC') searchState.sync(owner, msg.authors);
    await observeOpenProfiles();
    const lib = await localLibrary();
    await currentSearch(msg, sender);
    return searchState.state(owner, lib.authors);
  }
  if (msg.type === 'PAGE_SEARCH_FAVORITE') {
    if (typeof msg.favorite !== 'boolean') throw Error('收藏状态必须是布尔值');
    return lock(async () => {
      await currentSearch(msg, sender);
      const row = searchState.known(owner, msg.handle),
        lib = await localLibrary();
      const saved = lib.authors.find((a) => keyAuthor(a) === row.uniqueId);
      if (saved && !CanzhaoSearchState.sameIdentity(saved, row) && !msg.favorite)
        throw Error('账号身份已变化，请刷新搜索结果');
      const value = C.author({ ...row, favorite: msg.favorite });
      if (!value) throw Error('搜索账号资料无效');
      await currentSearch(msg, sender);
      if (!CanzhaoSearchState.sameIdentity(row, searchState.known(owner, msg.handle)))
        throw Error('账号身份已变化，请刷新搜索结果');
      lib.authors = authors(lib.authors, [value]);
      lib.dirty = true;
      await chrome.storage.local.set({ library: lib });
      let synced = true,
        confirmed = lib;
      try {
        confirmed = await syncLibrary();
      } catch {
        synced = false;
      }
      const actual = confirmed.authors.find((a) => keyAuthor(a) === row.uniqueId);
      return {
        uniqueId: row.uniqueId,
        favorite: CanzhaoSearchState.sameIdentity(row, actual) && actual?.favorite === true,
        synced,
        ...(!synced && (await paired())
          ? { warning: '收藏状态已保存在浏览器，本地素材库连接后同步。' }
          : {}),
      };
    });
  }
  if (msg.type === 'PAGE_SEARCH_OPEN') {
    const row = searchState.known(owner, msg.handle),
      key = CanzhaoSearchState.contextKey(owner) + ':' + row.uniqueId;
    if (searchOpenPending.has(key)) return searchOpenPending.get(key);
    const request = (async () => {
      await currentSearch(msg, sender);
      if (!CanzhaoSearchState.sameIdentity(row, searchState.known(owner, msg.handle)))
        throw Error('账号身份已变化，请刷新搜索结果');
      const tab = await chrome.tabs.create({
        url: `https://www.tiktok.com/@${row.uniqueId}`,
        active: false,
        openerTabId: owner.tabId,
      });
      if (!Number.isInteger(tab?.id) || tab.id < 0) throw Error('新标签页未创建成功，请重试');
      let lastOpenedAt;
      try {
        lastOpenedAt = await searchState.mark([row.uniqueId]);
      } catch {
        throw Error('主页已在新标签页打开，但打开记录保存失败；可切到新标签查看。');
      }
      return { uniqueId: row.uniqueId, lastOpenedAt, tabId: tab.id };
    })();
    searchOpenPending.set(key, request);
    try {
      return await request;
    } finally {
      searchOpenPending.delete(key);
    }
  }
  throw Error('不支持此搜索页操作');
}
const trafficOwner = (page, requestId) => ({
  tabId: page?.tabId ?? null,
  documentId: page?.documentId || '',
  route: page?.pageUrl ? CanzhaoTraffic.route(page.pageUrl) : '',
  requestId,
  priority: page?.priority === true,
});
async function currentTrafficOwner(owner) {
  if (owner.tabId === null) return true;
  try {
    const tab = await chrome.tabs.get(owner.tabId);
    return tab?.id === owner.tabId && !!C.url(tab.url) && sameRoute(tab.url, owner.route);
  } catch {
    return false;
  }
}
// One TikTok request at a time, starts spaced 2–3 s apart (native post lists and plugin HTML reads).
const traffic = CanzhaoTraffic.createScheduler({
  maxActive: 1,
  minInterval: 2000,
  maxInterval: 3000,
  validate: currentTrafficOwner,
  load: async () => (await chrome.storage.local.get('trafficState')).trafficState,
  save: (state) => chrome.storage.local.set({ trafficState: state }),
});
const htmlReader = CanzhaoTraffic.createHtmlReader({
  scheduler: traffic,
  fetch: (...args) => fetch(...args),
  validate: currentTrafficOwner,
  maxBytes: 4 * 1024 * 1024,
});
async function trafficDispatch(msg, sender) {
  let page;
  if (msg.type === 'PAGE_TRAFFIC_ACQUIRE' || msg.type === 'PAGE_TRAFFIC_STATUS') {
    const checked = await currentPage(msg, sender);
    page = { ...checked, pageUrl: checked.given.href };
  } else {
    // A same-document SPA navigation may have moved since the request started.
    // Allow only its bound old-route lease to be released, never a new acquire.
    if (
      sender.id !== chrome.runtime.id ||
      sender.frameId !== 0 ||
      !Number.isInteger(sender.tab?.id) ||
      sender.tab.id < 0 ||
      !C.url(sender.url) ||
      !C.url(msg.pageUrl) ||
      (sender.documentLifecycle !== undefined && sender.documentLifecycle !== 'active')
    )
      throw Error('仅支持当前 TikTok 顶层页面');
    const tab = await chrome.tabs.get(sender.tab.id),
      given = new URL(msg.pageUrl),
      source = new URL(sender.url);
    if (
      tab?.id !== sender.tab.id ||
      !C.url(tab.url) ||
      source.origin !== given.origin ||
      new URL(tab.url).origin !== given.origin
    )
      throw Error('页面来源无效');
    page = {
      tabId: sender.tab.id,
      pageUrl: given.href,
      documentId: typeof sender.documentId === 'string' ? sender.documentId : '',
    };
  }
  if (msg.type === 'PAGE_TRAFFIC_STATUS') return traffic.status();
  const owner = trafficOwner(page, msg.requestId);
  if (msg.type === 'PAGE_TRAFFIC_RELEASE' || msg.type === 'PAGE_TRAFFIC_RENEW') {
    if (typeof msg.permitId !== 'string' || !/^[\w-]{1,100}$/.test(msg.permitId))
      throw Error('请求许可无效');
    if (msg.type === 'PAGE_TRAFFIC_RENEW') return traffic.renew(owner, msg.permitId);
    if (
      msg.retryAfter !== undefined &&
      !(
        (typeof msg.retryAfter === 'string' && msg.retryAfter.length <= 128) ||
        (typeof msg.retryAfter === 'number' &&
          Number.isFinite(msg.retryAfter) &&
          msg.retryAfter >= 0)
      )
    )
      throw Error('等待时间无效');
    return traffic.release(owner, msg.permitId, msg.status, msg.retryAfter);
  }
  if (typeof msg.requestId !== 'string' || !/^[\w-]{1,100}$/.test(msg.requestId))
    throw Error('请求编号无效');
  if (msg.type === 'PAGE_TRAFFIC_CANCEL') return traffic.cancel(owner);
  if (msg.type !== 'PAGE_TRAFFIC_ACQUIRE' || msg.endpoint !== 'posts')
    throw Error('只支持原生作品列表请求许可');
  const permit = await traffic.acquire(owner, { priority: page.priority === true });
  try {
    await currentPage(msg, sender);
    return permit;
  } catch (error) {
    await traffic.cancel(owner);
    throw error;
  }
}
const pick = (value, keys) =>
  Object.fromEntries(keys.filter((k) => value?.[k] !== undefined).map((k) => [k, value[k]]));
function publicJobs(jobs) {
  return (jobs || []).map((job) => ({
    ...pick(job, [
      'id',
      'type',
      'status',
      'itemId',
      'created',
      'createdAt',
      'updatedAt',
      'message',
      'path',
      'downloadId',
      'scope',
      'mode',
      'authorHandle',
      'kind',
      'strategy',
    ]),
    ...(job.result
      ? {
          result: pick(job.result, [
            'path',
            'reportPath',
            'promptPath',
            'files',
            'localFiles',
            'frames',
            'scope',
            'analysisCompleted',
            'message',
            'downloaded',
            'downloadFailed',
            'reviewed',
            'reviewTarget',
            'counts',
          ]),
        }
      : {}),
  }));
}
async function allJobs(connected) {
  const s = await chrome.storage.local.get('downloadJobs');
  let jobs = s.downloadJobs || [];
  if (connected) {
    try {
      jobs = [...(await bridge('/jobs')).jobs, ...jobs];
    } catch {}
  }
  return publicJobs(jobs);
}
function assetPath(value, healthInfo) {
  let path = String(value || '');
  if (healthInfo.libraryPath && path.startsWith(healthInfo.libraryPath + '/'))
    path = path.slice(healthInfo.libraryPath.length + 1);
  return path;
}
const regionPending = new Map();
async function readRegionHtml(url, page = null) {
  return htmlReader.read(url, page ? trafficOwner(page) : null);
}
function freshMedia(item) {
  const canonical = CanzhaoTraffic.publicHtmlUrl(item.url),
    path = canonical && new URL(canonical).pathname.match(/^\/@([\w.-]+)\/(video|photo)\/(\d+)$/);
  if (
    !path ||
    path[3] !== item.id ||
    path[2] !== item.kind ||
    path[1].toLowerCase() !== item.author?.uniqueId?.toLowerCase() ||
    item.source !== 'page-json'
  )
    return false;
  const at = Date.parse(item.capturedAt),
    age = Date.now() - at;
  if (!Number.isFinite(at) || age < 0 || age > 120000) return false;
  const safe = (value) => {
    const address = C.url(value, true);
    if (!address || address.length > 12000) return false;
    const u = new URL(address);
    if (u.port) return false;
    for (const key of ['x-expires', 'expires', 'expire']) {
      const raw = u.searchParams.get(key);
      if (raw && /^\d+$/.test(raw) && Number(raw) * 1000 <= Date.now() + 10000) return false;
    }
    return true;
  };
  return item.kind === 'photo'
    ? Array.isArray(item.images) &&
        item.images.length > 0 &&
        item.images.length <= 100 &&
        item.images.every(safe)
    : safe(item.downloadUrl) && (!item.downloadUrls?.length || item.downloadUrls.every(safe));
}
async function resolveMedia(item, page = null, force = false) {
  if (!force && freshMedia(item)) return item;
  const path = new URL(item.url).pathname.match(/^\/@([\w.-]+)\/(video|photo)\/(\d+)\/?$/);
  if (
    !path ||
    path[3] !== item.id ||
    path[1].toLowerCase() !== item.author?.uniqueId?.toLowerCase()
  )
    return item;
  try {
    const html = await readRegionHtml(`https://www.tiktok.com/@${path[1]}/video/${item.id}`, page);
    const detail = CanzhaoRegion.detail(html, { id: item.id, handle: path[1] });
    return CanzhaoMedia.fromDetail(detail, item) || item;
  } catch {
    return item;
  }
}
async function resolveMediaBatch(items, page = null) {
  const result = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(2, items.length) }, async () => {
      while (next < items.length) {
        if (page && !(await currentTrafficOwner(trafficOwner(page))))
          throw Error('页面已切换，媒体补查已取消');
        const i = next++;
        result[i] = await resolveMedia(items[i], page);
      }
    }),
  );
  if (page && !(await currentTrafficOwner(trafficOwner(page))))
    throw Error('页面已切换，媒体补查已取消');
  return result;
}
async function lookupRegion(page, force = false) {
  const handle = new URL(page.pageUrl).pathname.match(/^\/@([\w.-]+)(?:\/|$)/)?.[1];
  if (!handle) throw Error('请在达人主页或作品页查看地区');
  const author = page.authors?.find((a) => a.uniqueId?.toLowerCase() === handle.toLowerCase());
  const candidates = CanzhaoRegion.choose(page.items, handle);
  const key = handle.toLowerCase() + ':' + (author?.id || ''),
    now = Date.now();
  const stored = (await chrome.storage.local.get('regionReferences')).regionReferences || {};
  const cached = stored[key];
  if (regionPending.has(key)) return regionPending.get(key);
  const ref = cached?.reference,
    refUrl = ref && CanzhaoTraffic.publicHtmlUrl(ref.sourceUrl),
    validPositive =
      /^\d{5,30}$/.test(author?.id || '') &&
      cached?.status === 'found' &&
      ref?.source === 'video-locationCreated' &&
      /^[A-Z]{2}$/.test(ref.code || '') &&
      refUrl?.toLowerCase() ===
        `https://www.tiktok.com/@${handle}/video/${ref.itemId}`.toLowerCase() &&
      /^\d{5,30}$/.test(ref.itemId || '');
  // 只认最新一条作品：页面里出现比缓存来源更新的作品时，缓存作废重查。
  const newest = candidates[0],
    stale =
      validPositive &&
      !!newest &&
      cached.candidateId !== newest.id &&
      CanzhaoRegion.compareId(newest.id, ref.itemId) > 0;
  if (
    cached &&
    cached.expiresAt > now &&
    ((validPositive && !stale) || (candidates.length && cached.candidateId === newest.id)) &&
    (!force || now - cached.updatedAt < 10000)
  )
    return {
      status: cached.status,
      reference: cached.reference,
      message:
        force && now - cached.updatedAt < 10000
          ? '刚刚完成查询，请在 10 秒后重试。'
          : cached.message,
      cached: true,
    };
  if (!candidates.length)
    return {
      status: 'unavailable',
      reference: null,
      message: '先向下浏览并载入该达人的作品，再查询参考地区。',
    };
  const pending = (async () => {
    let reference = null,
      unreliable = false;
    for (const item of candidates) {
      // TikTok exposes photo metadata through the same video-detail URL shape.
      const url = `https://www.tiktok.com/@${handle}/video/${item.id}`;
      if (!(await currentTrafficOwner(trafficOwner(page))))
        throw Error('页面已切换，地区补查已取消');
      // 读不到详情（网络/限流/页面不完整）就停，不退到更旧的作品；只有详情确实没有地区字段才看下一条。
      let html;
      try {
        html = await readRegionHtml(url, page);
      } catch {
        unreliable = true;
        break;
      }
      if (!CanzhaoRegion.detail(html, { id: item.id, handle })) {
        unreliable = true;
        break;
      }
      reference = CanzhaoRegion.parse(html, { id: item.id, handle });
      if (reference) {
        reference.checkedAt = new Date().toISOString();
        break;
      }
    }
    if (!reference && unreliable && validPositive && cached.expiresAt > Date.now())
      return {
        status: cached.status,
        reference: cached.reference,
        message: '最新作品详情暂时读不到，先显示上次结果；稍后再重新查询。',
        cached: true,
      };
    const result = {
      status: reference ? 'found' : 'unavailable',
      reference,
      message: reference
        ? '已从最新作品详情读取地区'
        : unreliable
          ? '最新作品详情暂时读不到；稍后刷新页面再试。'
          : '最新几条作品详情都没有地区字段。',
    };
    await lock(async () => {
      const values = (await chrome.storage.local.get('regionReferences')).regionReferences || {};
      values[key] = {
        ...result,
        candidateId: candidates[0].id,
        updatedAt: Date.now(),
        expiresAt: Date.now() + (reference ? 86400000 : 300000),
      };
      const keys = Object.keys(values).sort((a, b) => values[b].updatedAt - values[a].updatedAt);
      for (const k of keys.slice(200)) delete values[k];
      await chrome.storage.local.set({ regionReferences: values });
    });
    return result;
  })();
  regionPending.set(key, pending);
  try {
    return await pending;
  } finally {
    regionPending.delete(key);
  }
}
// 每条作品的发布地（卡片右下角用）。作品的 locationCreated 不会变，查到的长期保存；
// 每次最多 5 条，全部走同一个限速队列，不会和下载等操作抢。
async function lookupItemRegions(page, ids) {
  const wanted = [
    ...new Set(
      (Array.isArray(ids) ? ids : []).filter(
        (id) => typeof id === 'string' && /^\d{5,30}$/.test(id),
      ),
    ),
  ].slice(0, 5);
  const stored = (await chrome.storage.local.get('itemRegions')).itemRegions || {},
    regions = {},
    fresh = {};
  for (const id of wanted) {
    const saved = stored[id];
    if (saved && (/^[A-Z]{2}$/.test(saved.code || '') || saved.expiresAt > Date.now())) {
      regions[id] = { code: saved.code || null, status: saved.status };
      continue;
    }
    const item = page.items?.find((x) => x.id === id),
      handle = item?.author?.uniqueId;
    if (!item || !CanzhaoRegion.choose([item], handle).length) {
      regions[id] = { code: null, status: 'pending' };
      continue;
    }
    if (!(await currentTrafficOwner(trafficOwner(page))))
      throw Error('页面已切换，发布地补查已取消');
    let entry;
    try {
      const html = await readRegionHtml(`https://www.tiktok.com/@${handle}/video/${id}`, page);
      if (!CanzhaoRegion.detail(html, { id, handle }))
        entry = { code: null, status: 'failed', expiresAt: Date.now() + 300000 };
      else {
        const reference = CanzhaoRegion.parse(html, { id, handle });
        entry = reference
          ? { code: reference.code, status: 'found' }
          : { code: null, status: 'missing', expiresAt: Date.now() + 86400000 };
      }
    } catch {
      entry = { code: null, status: 'failed', expiresAt: Date.now() + 300000 };
    }
    fresh[id] = { ...entry, updatedAt: Date.now() };
    regions[id] = { code: entry.code, status: entry.status };
  }
  if (Object.keys(fresh).length)
    await lock(async () => {
      const values = {
        ...((await chrome.storage.local.get('itemRegions')).itemRegions || {}),
        ...fresh,
      };
      const keys = Object.keys(values).sort((a, b) => values[b].updatedAt - values[a].updatedAt);
      for (const k of keys.slice(3000)) delete values[k];
      await chrome.storage.local.set({ itemRegions: values });
    });
  return { regions };
}
async function savedRegion(page) {
  const handle = new URL(page.pageUrl).pathname.match(/^\/@([\w.-]+)(?:\/|$)/)?.[1];
  if (!handle) return null;
  const author = page.authors?.find((a) => a.uniqueId?.toLowerCase() === handle.toLowerCase());
  const values = (await chrome.storage.local.get('regionReferences')).regionReferences || {};
  const value = values[handle.toLowerCase() + ':' + (author?.id || '')];
  return value?.expiresAt > Date.now() ? value.reference : null;
}
const audienceRegions = new Map();
const audienceRegionPending = new Map();
async function lookupAudienceRegions(values, page = null) {
  const users = values
    .map((value) =>
      globalThis.CanzhaoResearch.user({ ...value, uniqueId: value?.handle || value?.uniqueId }),
    )
    .filter(Boolean);
  const result = new Array(users.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(2, users.length) }, async () => {
      while (next < users.length) {
        const at = next++,
          user = users[at],
          key = user.handle.toLowerCase() + ':' + user.id;
        let saved = audienceRegions.get(key);
        if (!saved || saved.expiresAt <= Date.now()) {
          if (!audienceRegionPending.has(key))
            audienceRegionPending.set(
              key,
              (async () => {
                const value = await globalThis.CanzhaoResearch.lookupUserRegion(user, {
                  readHtml: (url) => readRegionHtml(url, page),
                  detail: CanzhaoRegion.detail,
                });
                const at = Date.now(),
                  entry = {
                    at,
                    value,
                    expiresAt: at + (value?.workRegionLookupStatus === 'found' ? 86400000 : 300000),
                  };
                audienceRegions.set(key, entry);
                if (audienceRegions.size > 1000)
                  audienceRegions.delete(audienceRegions.keys().next().value);
                return entry;
              })(),
            );
          const pending = audienceRegionPending.get(key);
          try {
            saved = await pending;
          } finally {
            if (audienceRegionPending.get(key) === pending) audienceRegionPending.delete(key);
          }
        }
        result[at] = {
          ...globalThis.CanzhaoResearch.user({
            ...user,
            ...saved.value,
            region: saved.value?.region || user.region,
          }),
          regionCheckedAt: new Date(saved.at).toISOString(),
        };
      }
    }),
  );
  return result;
}
async function researchDispatch(msg, page) {
  const route = /^\/@([\w.-]+)(?:\/(video|photo)\/(\d+))?\/?$/.exec(new URL(page.pageUrl).pathname);
  if (!route) throw Error('请在账号主页或作品详情开始分析');
  const handle = route[1].toLowerCase(),
    lib = await localLibrary(),
    known = new Map([...lib.items, ...page.items].map((x) => [x.id, x]));
  const author =
    page.authors.find((x) => x.uniqueId?.toLowerCase() === handle) ||
    page.items.find((x) => x.author?.uniqueId?.toLowerCase() === handle)?.author;
  function selected(limit = 3000) {
    if (
      !Array.isArray(msg.ids) ||
      msg.ids.length > limit ||
      msg.ids.some((id) => typeof id !== 'string' || !/^\d{5,30}$/.test(id))
    )
      throw Error('分析作品列表无效');
    const items = [...new Set(msg.ids)].map((id) => known.get(id));
    if (
      items.some(
        (x) =>
          !x || x.author?.uniqueId?.toLowerCase() !== handle || (route[3] && x.id !== route[3]),
      )
    )
      throw Error('只能分析当前账号已取得的作品');
    return items;
  }
  const saveForResearch = async (items) => {
    for (let at = 0; at < items.length; at += 20)
      await bridge('/items', 'POST', {
        items: items
          .slice(at, at + 20)
          .map((x) =>
            Object.fromEntries(
              Object.entries(x).filter(
                ([k]) => !['favorite', 'tags', 'note', 'category'].includes(k),
              ),
            ),
          ),
      });
  };
  if (msg.type === 'PAGE_RESEARCH_MEDIA') {
    const items = selected(20);
    if (!items.length) throw Error('没有选择作品');
    const hydrated = await resolveMediaBatch(items, page);
    await saveForResearch(hydrated);
    return {
      count: hydrated.length,
      resolved: hydrated.filter((x) => x.downloadUrl || x.images?.length).length,
    };
  }
  if (msg.type === 'PAGE_RESEARCH_REGIONS') {
    if (!Array.isArray(msg.users) || msg.users.length > 10)
      throw Error('每次最多补查 10 名公开用户');
    return { users: await lookupAudienceRegions(msg.users, page) };
  }
  if (msg.type === 'PAGE_RESEARCH_START') {
    if (
      !['account', 'item'].includes(msg.scope) ||
      !['content', 'interaction'].includes(msg.mode) ||
      msg.scope !== (route[3] ? 'item' : 'account')
    )
      throw Error('分析范围与当前页面不一致');
    if (!author) throw Error('当前账号信息尚未取得');
    const items = selected();
    if (msg.scope === 'item' && (items.length !== 1 || items[0].id !== route[3]))
      throw Error('请选择当前作品');
    if (msg.mode === 'content' && !items.length) throw Error('没有取得作品');
    const actual = msg.mode === 'interaction' && msg.scope === 'account' ? [] : items;
    if (msg.mode === 'interaction') await saveForResearch(actual);
    const audience = msg.audience && typeof msg.audience === 'object' ? msg.audience : {};
    if (
      !Array.isArray(audience.users) ||
      audience.users.length > 3000 ||
      !Array.isArray(audience.comments) ||
      audience.comments.length > 3000
    )
      throw Error('互动样本无效或超过 3000 条');
    const users = audience.users
      .map((value) =>
        globalThis.CanzhaoResearch.user({ ...value, uniqueId: value?.handle || value?.uniqueId }),
      )
      .filter(Boolean);
    const comments = audience.comments.map((c) => {
      if (msg.scope !== 'item' || c.itemId !== route[3] || !/^\d{5,30}$/.test(c.id))
        throw Error('评论必须来自当前作品');
      return {
        id: c.id,
        itemId: c.itemId,
        parentId: c.parentId,
        text: String(c.text || '').slice(0, 1000),
        author: globalThis.CanzhaoResearch.user({
          ...c.author,
          uniqueId: c.author?.handle || c.author?.uniqueId,
        }),
        likes: c.likes,
        createTime: c.createTime,
        replyCount: c.replyCount,
      };
    });
    const body = {
      type: 'research',
      scope: msg.scope,
      mode: msg.mode,
      author,
      itemIds: actual.map((x) => x.id),
      audience: { users, comments, coverage: audience.coverage || {} },
      coverage: msg.coverage || {},
      prompt: String(msg.prompt || '').slice(0, 2000),
    };
    if (new TextEncoder().encode(JSON.stringify(body)).length > 3.8 * 1024 * 1024)
      throw Error('样本内容超过传输上限，请把采集数量调小一档');
    const result = await bridge('/research/jobs', 'POST', body);
    return { ...result, jobs: publicJobs(result.jobs) };
  }
  if (msg.type === 'PAGE_RESEARCH_CANCEL') {
    if (typeof msg.jobId !== 'string' || !/^\w{1,100}$/.test(msg.jobId))
      throw Error('任务编号无效');
    const jobs = await allJobs(true);
    if (!jobs.some((j) => j.id === msg.jobId && j.type === 'research')) throw Error('任务不存在');
    return bridge('/research/cancel', 'POST', { jobId: msg.jobId });
  }
  throw Error('未知分析操作');
}
async function curationDispatch(msg, sender, page) {
  if (msg.items !== undefined || msg.author !== undefined || msg.prompt !== undefined)
    throw Error('请引用收藏或当前页面中已有的素材');
  if (msg.type === 'PAGE_AI_JOB' || msg.type === 'PAGE_AI_CANCEL') {
    if (typeof msg.jobId !== 'string' || !/^[a-f0-9]{24}$/.test(msg.jobId))
      throw Error('任务编号无效');
    const { job } = await bridge('/jobs/' + msg.jobId);
    if (!job || !['classify', 'copywriting'].includes(job.type)) throw Error('任务不存在');
    if (msg.type === 'PAGE_AI_CANCEL') return bridge('/ai/cancel', 'POST', { jobId: msg.jobId });
    const visible = publicJobs([job])[0];
    if (job.type === 'copywriting' && job.result?.copywriting)
      visible.result = { ...visible.result, copywriting: job.result.copywriting };
    return { job: visible };
  }
  const state = await health();
  if (!state.connected) throw Error(state.error || '请先启动本地素材库');
  if (msg.type === 'PAGE_AI_CLASSIFY') {
    if (
      !['items', 'authors'].includes(msg.kind) ||
      !Array.isArray(msg.ids) ||
      !msg.ids.length ||
      msg.ids.length > 100 ||
      msg.ids.some((id) => typeof id !== 'string' || !id || id.length > 100) ||
      !['existing', 'fresh'].includes(msg.strategy)
    )
      throw Error('请选择 1–100 项收藏及分类方式');
    const ids = [
      ...new Set(
        msg.ids.map((id) => (msg.kind === 'authors' ? id.replace(/^@/, '').toLowerCase() : id)),
      ),
    ];
    const result = await lock(async () => {
      const lib = await syncLibrary(),
        known = new Map(
          lib[msg.kind].map((entry) => [msg.kind === 'items' ? entry.id : keyAuthor(entry), entry]),
        );
      if (ids.some((id) => known.get(id)?.favorite !== true))
        throw Error('部分内容已取消收藏，请重新打开灵感库');
      await currentPage(msg, sender);
      if (msg.kind === 'authors') {
        // Reuse only records captured while browsing. Never visit every creator or
        // use a nickname alone as evidence for an account's subject matter.
        const { pages = {} } = await chrome.storage.local.get('pages'),
          counts = new Map(),
          seen = new Set(lib.items.map((x) => x.id));
        for (const cached of Object.values(pages))
          for (const raw of cached.items || []) {
            const handle = raw.author?.uniqueId?.toLowerCase();
            if (!ids.includes(handle) || seen.has(raw.id) || (counts.get(handle) || 0) >= 12)
              continue;
            const author = known.get(handle);
            if (!CanzhaoSearchState.sameIdentity(raw.author, author)) continue;
            const item = C.item(raw);
            if (!item) continue;
            await bridge('/items', 'POST', {
              items: [
                Object.fromEntries(
                  Object.entries(item).filter(
                    ([key]) => !['favorite', 'tags', 'note', 'category'].includes(key),
                  ),
                ),
              ],
            });
            seen.add(item.id);
            counts.set(handle, (counts.get(handle) || 0) + 1);
          }
      }
      await currentPage(msg, sender);
      return bridge('/classify/jobs', 'POST', { kind: msg.kind, ids, strategy: msg.strategy });
    });
    return { jobs: publicJobs(result.jobs) };
  }
  if (msg.type === 'PAGE_COPYWRITING') {
    if (typeof msg.id !== 'string' || !/^\d{5,30}$/.test(msg.id)) throw Error('作品编号无效');
    const lib = await lock(() => syncLibrary()),
      known = new Map([...lib.items, ...page.items].map((item) => [item.id, item]));
    const original = known.get(msg.id);
    if (!original) throw Error('请先打开此作品或在灵感库中选择');
    const items = await resolveMediaBatch([C.item(original)].filter(Boolean), page);
    if (!items.length) throw Error('作品资料无效');
    await currentPage(msg, sender);
    const result = await bridge('/jobs', 'POST', { type: 'copywriting', items });
    return { jobs: publicJobs(result.jobs) };
  }
  throw Error('未知收藏分析操作');
}
async function pageDispatch(msg, sender) {
  if (msg.type.startsWith('PAGE_SEARCH_')) return searchDispatch(msg, sender);
  if (msg.type.startsWith('PAGE_TRAFFIC_')) return trafficDispatch(msg, sender);
  const p = await pageContext(
    msg,
    sender,
    msg.type === 'PAGE_ACTION' ||
      msg.type === 'PAGE_SAVE_MEDIA' ||
      msg.type === 'PAGE_MEDIA_REFRESH' ||
      msg.type === 'PAGE_REGION' ||
      msg.type === 'PAGE_ITEM_REGIONS' ||
      (msg.type.startsWith('PAGE_RESEARCH_') && msg.type !== 'PAGE_RESEARCH_CANCEL'),
  );
  if (msg.type.startsWith('PAGE_AI_') || msg.type === 'PAGE_COPYWRITING')
    return curationDispatch(msg, sender, p);
  if (msg.type.startsWith('PAGE_RESEARCH_')) return researchDispatch(msg, p);
  if (msg.type === 'PAGE_SAVE_MEDIA') return savePageMedia(msg, p);
  if (msg.type === 'PAGE_MEDIA_REFRESH') return refreshPageMedia(msg, p);
  if (msg.type === 'PAGE_REGION') return lookupRegion(p, msg.force === true);
  if (msg.type === 'PAGE_ITEM_REGIONS') return lookupItemRegions(p, msg.ids);
  if (msg.type === 'PAGE_STATE') {
    const [lib, b] = await Promise.all([localLibrary(), health()]);
    const saved = new Map(lib.items.map((x) => [x.id, x]));
    const items = p.items.map((x) => {
      const s = saved.get(x.id);
      return s
        ? {
            ...x,
            ...pick(s, [
              'favorite',
              'tags',
              'note',
              'category',
              'firstFrame',
              'analysisPath',
              'localFiles',
              'aiCategory',
              'copywriting',
            ]),
          }
        : x;
    });
    return {
      ...p,
      items,
      regionReference: await savedRegion(p),
      favoriteIds: lib.items.filter((x) => x.favorite === true).map((x) => x.id),
      savedAuthors: lib.authors,
      jobs: await allJobs(b.connected),
      bridge: {
        connected: b.connected,
        ...(b.error ? { error: b.error } : {}),
        ...(b.tools ? { tools: pick(b.tools, ['ffmpeg', 'ytDlp', 'codex']) } : {}),
      },
    };
  }
  if (msg.type === 'PAGE_LIBRARY')
    return lock(async () => {
      try {
        return { ...pick(await syncLibrary(), ['items', 'authors']), synced: true };
      } catch {
        return { ...pick(await localLibrary(), ['items', 'authors']), synced: false };
      }
    });
  if (msg.type === 'PAGE_LIBRARY_UPDATE')
    return lock(async () => {
      if (!['item', 'author'].includes(msg.kind) || typeof msg.id !== 'string')
        throw Error('收藏对象无效');
      if (
        !msg.patch ||
        Object.keys(msg.patch).length !== 1 ||
        !Object.hasOwn(msg.patch, 'category')
      )
        throw Error('只支持修改收藏分类');
      const category = categoryValue(msg.patch.category),
        lib = await localLibrary();
      const entry =
        msg.kind === 'item'
          ? lib.items.find((x) => x.id === msg.id)
          : lib.authors.find((a) => keyAuthor(a) === msg.id.replace(/^@/, '').toLowerCase());
      if (!entry || entry.favorite !== true)
        throw Error('该内容尚未收藏或已取消收藏，请重新打开灵感库');
      entry.category = category;
      lib.dirty = true;
      await chrome.storage.local.set({ library: lib });
      try {
        return { ...pick(await syncLibrary(), ['items', 'authors']), synced: true };
      } catch {
        return { ...pick(lib, ['items', 'authors']), synced: false };
      }
    });
  if (msg.type === 'PAGE_ASSET') {
    const b = await health();
    if (!b.connected) throw Error('本地素材库未连接');
    let lib = await localLibrary();
    try {
      lib = await lock(() => syncLibrary());
    } catch {}
    const jobs = await allJobs(true),
      paths = [];
    for (const x of lib.items) paths.push(x.firstFrame, x.analysisPath, ...(x.localFiles || []));
    for (const j of jobs)
      paths.push(
        j.path,
        j.result?.path,
        j.result?.reportPath,
        j.result?.promptPath,
        ...(j.result?.files || []),
        ...(j.result?.localFiles || []),
        ...(j.result?.frames || []),
      );
    const wanted = assetPath(msg.path, b);
    if (!wanted || !paths.some((path) => assetPath(path, b) === wanted))
      throw Error('只能预览已收藏素材或任务生成的文件');
    return dispatch(
      { type: 'GET_ASSET', path: wanted },
      { url: chrome.runtime.getURL('app.html') },
    );
  }
  if (msg.type !== 'PAGE_ACTION') throw Error('未知页面操作');
  if (msg.items !== undefined || msg.author !== undefined)
    throw Error('页面操作只能引用已读取的素材 ID');
  const action = msg.action,
    allowed = [
      'SAVE_ITEMS',
      'SAVE_AUTHOR',
      'UPDATE_AUTHOR',
      'DOWNLOAD',
      'EXTRACT_FRAME',
      'UPDATE_ITEM',
    ];
  if (!allowed.includes(action)) throw Error('不支持此页面操作');
  const lib = await localLibrary();
  let command = { type: action };
  if (action === 'SAVE_AUTHOR' || action === 'UPDATE_AUTHOR') {
    const handle = new URL(p.pageUrl).pathname.match(/^\/@([\w.-]+)(?:\/|$)/)?.[1]?.toLowerCase();
    const author =
      p.authors.find((a) => a?.uniqueId?.toLowerCase() === handle) ||
      lib.authors.find((a) => a.uniqueId?.toLowerCase() === handle);
    if (!author) throw Error('当前页面尚未读取到达人信息');
    if (action === 'UPDATE_AUTHOR') {
      const saved = lib.authors.find((a) => keyAuthor(a) === keyAuthor(author));
      if (!saved) throw Error('请先收藏此达人');
      if (typeof msg.patch?.favorite !== 'boolean') throw Error('收藏状态必须是布尔值');
      command.id = saved.id;
      command.patch = { favorite: msg.patch.favorite };
    } else command.author = author;
  } else {
    if (!Array.isArray(msg.ids) || !msg.ids.length || msg.ids.some((id) => typeof id !== 'string'))
      throw Error('请先勾选已读取的素材');
    if (['DOWNLOAD', 'EXTRACT_FRAME'].includes(action) && msg.ids.length > 100)
      throw Error('单批最多处理 100 条，请减少勾选后分批提交');
    if (msg.ids.length > 3000) throw Error('单次最多保存 3000 条素材');
    const known = new Map([...lib.items, ...p.items].map((x) => [x.id, x]));
    const ids = [...new Set(msg.ids)];
    if (ids.some((id) => !known.has(id)))
      throw Error('所选素材不在当前页面或收藏库中，请刷新后重试');
    if (action === 'UPDATE_ITEM') {
      if (ids.length !== 1 || !lib.items.some((x) => x.id === ids[0]))
        throw Error('请先收藏此视频');
      const patch = msg.patch || {};
      command.id = ids[0];
      command.patch = pick(patch, ['favorite', 'tags', 'note', 'category']);
    } else {
      command.items = ids.map((id) => known.get(id));
      if (action === 'SAVE_ITEMS' && msg.category !== undefined)
        command.category = categoryValue(msg.category);
    }
  }
  const result = await dispatch(command, { url: chrome.runtime.getURL('app.html') }, p);
  return { ...result, ...(result.jobs ? { jobs: publicJobs(result.jobs) } : {}) };
}
async function showInline(tab) {
  if (!tab?.id || !C.url(tab.url)) throw Error('请先打开 TikTok 页面');
  await chrome.tabs.sendMessage(tab.id, { type: 'SHOW_INLINE' });
  await chrome.action.setBadgeText?.({ tabId: tab.id, text: '' });
  return {};
}
function inlineFailure(tab) {
  chrome.action.setBadgeText?.({ tabId: tab?.id, text: '!' });
  chrome.action.setTitle?.({ tabId: tab?.id, title: '请刷新 TikTok 页面后打开参照' });
}
async function dispatch(msg, sender, trustedPage = null) {
  if (!msg || typeof msg.type !== 'string') throw Error('无效消息');
  const extensionPage = sender.url?.startsWith(chrome.runtime.getURL(''));
  if (msg.type === 'INGEST') return lock(() => ingest(msg, sender));
  if (msg.type.startsWith('PAGE_')) return pageDispatch(msg, sender);
  if (msg.type === 'OPEN_DESK') {
    if (!extensionPage) {
      if (
        sender.id !== chrome.runtime.id ||
        sender.frameId !== 0 ||
        !C.url(sender.url) ||
        !sender.tab?.id
      )
        throw Error('无效页面');
      return showInline(await chrome.tabs.get(sender.tab.id));
    }
    const p = await context(sender);
    return showInline(await chrome.tabs.get(p.tabId));
  }
  // Raw commands and connection secrets stay in extension pages. Content scripts use scoped PAGE_* commands.
  if (!extensionPage) throw Error('该操作仅供参照工作台使用');
  switch (msg.type) {
    case 'GET_STATE': {
      const [p, b, settings, s] = await Promise.all([
        context(sender),
        health(),
        prefs(),
        chrome.storage.local.get('downloadJobs'),
      ]);
      let jobs = s.downloadJobs || [];
      if (b.connected) {
        try {
          jobs = [...(await bridge('/jobs')).jobs, ...jobs];
        } catch {}
      }
      const lib = await localLibrary();
      return {
        ...p,
        items: p.items.map((x) => {
          const saved = lib.items.find((y) => y.id === x.id);
          return saved
            ? {
                ...x,
                favorite: saved.favorite,
                tags: saved.tags,
                note: saved.note,
                category: saved.category,
              }
            : x;
        }),
        jobs,
        settings,
        bridge: b,
      };
    }
    case 'GET_LIBRARY':
      return lock(async () => {
        try {
          return { ...(await syncLibrary()), synced: true };
        } catch {
          return { ...(await localLibrary()), synced: false };
        }
      });
    case 'SAVE_ITEMS':
      return lock(() =>
        saveItems(
          msg.items,
          msg.category === undefined ? {} : { category: categoryValue(msg.category) },
        ),
      );
    case 'SAVE_AUTHOR':
      return lock(async () => {
        const a = C.author(msg.author);
        if (!a) throw Error('达人信息无效');
        const lib = await localLibrary();
        lib.authors = authors(lib.authors, [{ ...a, favorite: true }]);
        lib.dirty = true;
        await chrome.storage.local.set({ library: lib });
        try {
          return { ...(await syncLibrary()), synced: true };
        } catch {
          return { ...lib, synced: false };
        }
      });
    case 'UPDATE_AUTHOR':
      return lock(async () => {
        const lib = await localLibrary();
        const a = lib.authors.find(
          (x) =>
            x.id === msg.id ||
            keyAuthor(x) ===
              String(msg.id || '')
                .replace(/^@/, '')
                .toLowerCase(),
        );
        if (!a) throw Error('请先收藏此达人');
        const p = msg.patch || {};
        if (!Object.hasOwn(p, 'favorite') && !Object.hasOwn(p, 'category'))
          throw Error('没有可修改的收藏信息');
        if (Object.hasOwn(p, 'favorite')) {
          if (typeof p.favorite !== 'boolean') throw Error('收藏状态必须是布尔值');
          a.favorite = p.favorite;
        }
        if (Object.hasOwn(p, 'category')) a.category = categoryValue(p.category);
        lib.dirty = true;
        await chrome.storage.local.set({ library: lib });
        try {
          return { ...(await syncLibrary()), synced: true };
        } catch {
          return {
            ...lib,
            synced: false,
            ...((await paired()) ? { warning: '收藏状态已保存在浏览器，等待本地连接同步' } : {}),
          };
        }
      });
    case 'UPDATE_ITEM':
      return lock(async () => {
        const lib = await localLibrary();
        const x = lib.items.find((x) => x.id === msg.id);
        if (!x) throw Error('请先收藏此视频');
        const p = msg.patch || {};
        const category = Object.hasOwn(p, 'category') ? categoryValue(p.category) : undefined;
        if (category !== undefined) x.category = category;
        if (typeof p.favorite === 'boolean') x.favorite = p.favorite;
        if (Array.isArray(p.tags))
          x.tags = p.tags
            .map(String)
            .map((s) => s.slice(0, 80))
            .slice(0, 30);
        if (typeof p.note === 'string') x.note = p.note.slice(0, 10000);
        lib.dirty = true;
        await chrome.storage.local.set({ library: lib });
        try {
          await bridge('/items/' + encodeURIComponent(x.id), 'PATCH', p);
          await syncLibrary();
          return { items: (await localLibrary()).items };
        } catch {
          return {
            items: lib.items,
            ...((await paired()) ? { warning: '编辑已保存在浏览器，等待本地连接同步' } : {}),
          };
        }
      });
    case 'DOWNLOAD':
    case 'EXTRACT_FRAME': {
      if (!Array.isArray(msg.items) || msg.items.length > 100)
        throw Error('单批最多处理 100 条，请减少勾选后分批提交');
      let items = msg.items.map(C.item).filter(Boolean);
      if (!items.length) throw Error('请先勾选素材');
      items = await resolveMediaBatch(items, trustedPage);
      const b = await health();
      if (!b.connected) {
        if (msg.type === 'DOWNLOAD') return lock(() => browserDownload(items));
        throw Error(b.error || '请先启动本地素材库');
      }
      return bridge('/jobs', 'POST', {
        type: msg.type === 'DOWNLOAD' ? 'download' : 'frame',
        items,
      });
    }
    case 'GET_ASSET': {
      const b = await health();
      if (!b.connected) throw Error('本地素材库未连接');
      let path = assetPath(msg.path, b);
      if (
        !/^(media|jobs)\/[A-Za-z0-9_-]+\/[^/]+\.(md|jpg|jpeg|png|webp)$/.test(path) ||
        path.includes('..')
      )
        throw Error('仅支持查看素材库里的图片和分析报告');
      const settings = await prefs();
      const response = await fetch(
        new URL(settings.bridgeUrl).origin +
          '/assets/' +
          path.split('/').map(encodeURIComponent).join('/'),
        {
          headers: { Authorization: 'Bearer ' + settings.bridgeToken },
          signal: AbortSignal.timeout(10000),
        },
      );
      if (!response.ok) throw Error('文件读取失败');
      if (Number(response.headers.get('content-length')) > 8 * 1024 * 1024)
        throw Error('预览文件大于 8 MB，请在本地目录打开');
      const mime = response.headers.get('content-type') || 'application/octet-stream',
        filename = path.split('/').pop();
      if (path.endsWith('.md'))
        return { text: (await response.text()).slice(0, 200000), filename, mime: 'text/markdown' };
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength > 8 * 1024 * 1024) throw Error('预览文件大于 8 MB');
      const bytes = new Uint8Array(buffer);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 8192)
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return { dataUrl: 'data:' + mime + ';base64,' + btoa(binary), filename, mime };
    }
    case 'EXPORT': {
      const items = (msg.items || []).map(C.item).filter(Boolean);
      return {
        text: JSON.stringify(
          {
            version: 1,
            exportedAt: new Date().toISOString(),
            items,
            authors: authors(
              [],
              [
                ...items.map((x) => x.author),
                ...(Array.isArray(msg.authors) ? msg.authors.map(C.author) : []),
              ],
            ),
          },
          null,
          2,
        ),
        filename: '参照素材-' + new Date().toISOString().slice(0, 10) + '.json',
      };
    }
    case 'IMPORT':
      return lock(async () => {
        if (!Array.isArray(msg.data?.items) || msg.data.items.length > 3000)
          throw Error('导入文件必须包含 items 数组，最多 3000 条');
        const saved = msg.data.items.length
          ? await saveItems(msg.data.items, { importing: true })
          : { items: (await localLibrary()).items };
        const lib = await localLibrary();
        lib.authors = authors(
          lib.authors,
          (msg.data.authors || [])
            .map(C.author)
            .filter(Boolean)
            .map((a) => ({ ...a, favorite: a.favorite !== false })),
        );
        lib.dirty = true;
        await chrome.storage.local.set({ library: lib });
        try {
          return { ...(await syncLibrary()), synced: true };
        } catch {
          return { ...saved, authors: lib.authors, synced: false };
        }
      });
    case 'UPDATE_SETTINGS':
      return lock(async () => {
        const old = await prefs(),
          p = msg.patch || {};
        if (p.bridgeUrl !== undefined) {
          const u = new URL(p.bridgeUrl);
          if (
            u.protocol !== 'http:' ||
            u.hostname !== '127.0.0.1' ||
            u.pathname !== '/' ||
            u.search ||
            u.hash ||
            u.username ||
            u.password
          )
            throw Error('仅支持 http://127.0.0.1:端口');
          old.bridgeUrl = u.origin;
        }
        if (p.bridgeToken !== undefined)
          old.bridgeToken = String(p.bridgeToken).trim().slice(0, 256);
        await chrome.storage.local.set({ settings: old });
        return { settings: old };
      });
    default:
      throw Error('未知操作：' + msg.type);
  }
}
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  dispatch(msg, sender).then(
    (data) => reply({ ok: true, ...data }),
    (e) => reply({ ok: false, error: e.message || String(e) }),
  );
  return true;
});
chrome.action.onClicked.addListener((tab) => {
  if (C.url(tab?.url)) showInline(tab).catch(() => inlineFailure(tab));
  else chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => inlineFailure(tab));
});
chrome.tabs.onRemoved.addListener((id) => {
  searchState.clearTab(id);
  visitedProfiles.delete(id);
  void traffic.cancelTab(id).catch(() => {});
  void htmlReader.cancelTab(id).catch(() => {});
  return lock(async () => {
    const s = await chrome.storage.local.get('pages'),
      pages = s.pages || {};
    delete pages[id];
    await chrome.storage.local.set({ pages });
  });
});
chrome.tabs.onUpdated?.addListener((id, change) => {
  if (change.url || change.status === 'loading') {
    searchState.clearTab(
      id,
      change.status === 'loading' ? null : CanzhaoSearchState.route(change.url)?.key,
    );
    visitedProfiles.delete(id);
    void traffic.cancelTab(id, change.url || undefined, false).catch(() => {});
    void htmlReader.cancelTab(id, change.url || undefined).catch(() => {});
  }
  if (change.status === 'complete')
    void chrome.tabs
      .get(id)
      .then((tab) => rememberOpenedProfile(id, '', tab?.url))
      .catch(() => {});
});
chrome.downloads.onChanged.addListener((delta) => {
  if (!delta.state && !delta.error) return;
  lock(async () => {
    const s = await chrome.storage.local.get('downloadJobs'),
      jobs = s.downloadJobs || [];
    const j = jobs.find((x) => x.downloadId === delta.id);
    if (!j) return;
    if (delta.state?.current === 'complete') {
      j.status = 'done';
      j.message = 'Chrome 下载已完成';
    }
    if (delta.error || delta.state?.current === 'interrupted') {
      j.status = 'error';
      j.message = delta.error?.current || '下载中断，请在 Chrome 下载页检查';
    }
    await chrome.storage.local.set({ downloadJobs: jobs });
  });
});
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() =>
    chrome.contextMenus.create({
      id: 'open-canzhao',
      title: '用参照整理此 TikTok 页面',
      contexts: ['page', 'video', 'image', 'link'],
      documentUrlPatterns: ['https://*.tiktok.com/*'],
    }),
  );
});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'open-canzhao') showInline(tab).catch(() => inlineFailure(tab));
});
