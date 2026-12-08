(function (root) {
  'use strict';
  const fields = ['views', 'likes', 'comments', 'shares', 'saves'];
  const str = (x, n = 1000) => (typeof x === 'string' ? x.slice(0, n) : '');
  function url(value, media = false) {
    try {
      const u = new URL(value);
      if (u.protocol !== 'https:' || u.username || u.password) return '';
      const hosts = media
        ? [
            'tiktok.com',
            'tiktokcdn.com',
            'tiktokcdn-us.com',
            'tiktokcdn-eu.com',
            'tiktokv.com',
            'byteoversea.com',
            'ibytedtos.com',
            'muscdn.com',
            'ttwstatic.com',
          ]
        : ['tiktok.com'];
      return hosts.some((h) => u.hostname === h || u.hostname.endsWith('.' + h)) ? u.href : '';
    } catch {
      return '';
    }
  }
  const num = (x) =>
    (typeof x === 'number' || (typeof x === 'string' && x.trim() !== '')) &&
    Number.isFinite(Number(x)) &&
    Number(x) >= 0
      ? Number(x)
      : null;
  function author(a) {
    if (!a || typeof a !== 'object') return null;
    const uniqueId = str(a.uniqueId, 100).replace(/^@/, '');
    if (!/^[\w.-]{1,100}$/.test(uniqueId)) return null;
    return {
      id: str(String(a.id || uniqueId), 100),
      uniqueId,
      nickname: str(a.nickname, 200) || uniqueId,
      avatar: url(a.avatar, true),
      region: str(a.region, 100) || null,
      regionSource: str(a.regionSource, 200) || null,
      ...(typeof a.favorite === 'boolean' ? { favorite: a.favorite } : {}),
      ...(typeof a.category === 'string'
        ? { category: str(a.category.replace(/\0/g, '').trim(), 80) }
        : {}),
    };
  }
  function item(x) {
    if (!x || !/^\d{5,30}$/.test(String(x.id))) return null;
    const a = author(x.author),
      link = url(x.url);
    if (!link) return null;
    const parsed = new URL(link);
    const match = parsed.pathname.match(/^\/@([A-Za-z0-9_.-]+)\/(video|photo)\/(\d{5,30})\/?$/);
    if (!match || match[3] !== String(x.id)) return null;
    const r = {
      id: String(x.id),
      kind: match[2] === 'photo' ? 'photo' : 'video',
      url: link,
      description: str(x.description, 12000),
      author: a || {
        id: '',
        uniqueId: 'unknown',
        nickname: '未知达人',
        region: null,
        regionSource: null,
      },
      createTime: num(x.createTime),
      duration: num(x.duration),
      stats: {},
      cover: url(x.cover, true),
      downloadUrl: url(x.downloadUrl, true),
      images: Array.isArray(x.images)
        ? x.images
            .map((v) => url(v, true))
            .filter(Boolean)
            .slice(0, 100)
        : [],
      source: x.source === 'page-json' ? 'page-json' : 'page-dom',
      isPinned: x.isPinned === true,
      capturedAt: str(x.capturedAt, 40) || new Date().toISOString(),
    };
    for (const f of fields) r.stats[f] = num(x.stats?.[f]);
    r.downloadUrls = Array.isArray(x.downloadUrls)
      ? [...new Set(x.downloadUrls.map((v) => url(v, true)).filter(Boolean))].slice(0, 8)
      : [];
    if (typeof x.favorite === 'boolean') r.favorite = x.favorite;
    if (Array.isArray(x.tags))
      r.tags = x.tags
        .map((t) => str(t, 80))
        .filter(Boolean)
        .slice(0, 30);
    if (typeof x.note === 'string') r.note = str(x.note, 10000);
    if (typeof x.category === 'string') r.category = str(x.category.replace(/\0/g, '').trim(), 80);
    return r;
  }
  function merge(old = {}, fresh = {}) {
    const out = { ...old, ...fresh, stats: { ...old.stats } };
    for (const [k, v] of Object.entries(fresh))
      if (v === null || v === '' || (Array.isArray(v) && !v.length)) out[k] = old[k] ?? v;
    for (const k of fields) {
      const v = fresh.stats?.[k];
      if (
        v !== null &&
        v !== undefined &&
        !(old.source === 'page-json' && fresh.source === 'page-dom' && old.stats?.[k] != null)
      )
        out.stats[k] = v;
    }
    out.author = { ...old.author, ...fresh.author };
    for (const k of ['region', 'regionSource', 'avatar'])
      if (!fresh.author?.[k]) out.author[k] = old.author?.[k] ?? null;
    for (const k of ['favorite', 'tags', 'note', 'category'])
      if (old[k] !== undefined) out[k] = old[k];
    if (old.source === 'page-json') {
      out.source = 'page-json';
      if (fresh.source === 'page-dom') {
        for (const k of ['createTime', 'duration']) if (old[k] != null) out[k] = old[k];
        for (const k of ['id', 'nickname', 'avatar'])
          if (old.author?.[k]) out.author[k] = old.author[k];
      }
    }
    return out;
  }
  const api = { url, num, author, item, merge };
  root.Canzhao = api;
  if (typeof module !== 'undefined') module.exports = api;
})(globalThis);
