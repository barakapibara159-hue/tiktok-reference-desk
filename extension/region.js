(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CanzhaoRegion = api;
})(typeof globalThis === 'object' ? globalThis : null, function () {
  'use strict';
  const MAX_HTML = 4 * 1024 * 1024;
  const validId = (value) => typeof value === 'string' && /^\d{5,30}$/.test(value);
  const validHandle = (value) => typeof value === 'string' && /^[\w.-]{1,128}$/.test(value);
  const compareId = (a, b) => {
    try {
      const x = BigInt(a),
        y = BigInt(b);
      return x > y ? 1 : x < y ? -1 : 0;
    } catch {
      return 0;
    }
  };
  function choose(items, handle) {
    if (!validHandle(handle) || !Array.isArray(items)) return [];
    const seen = new Set();
    return items
      .filter((item) => {
        if (
          !item ||
          !validId(item.id) ||
          item.author?.uniqueId?.toLowerCase() !== handle.toLowerCase() ||
          seen.has(item.id)
        )
          return false;
        try {
          const u = new URL(item.url);
          const m = /^\/@([\w.-]+)\/(video|photo)\/(\d+)\/?$/.exec(u.pathname);
          if (
            u.protocol !== 'https:' ||
            u.hostname !== 'www.tiktok.com' ||
            u.username ||
            u.password ||
            !m ||
            m[1].toLowerCase() !== handle.toLowerCase() ||
            m[3] !== item.id
          )
            return false;
        } catch {
          return false;
        }
        seen.add(item.id);
        return true;
      })
      .sort(
        (a, b) =>
          (Number(b.createTime) || 0) - (Number(a.createTime) || 0) || compareId(b.id, a.id),
      )
      .slice(0, 3);
  }
  function detail(html, expected) {
    if (
      typeof html !== 'string' ||
      html.length > MAX_HTML ||
      !validId(expected?.id) ||
      !validHandle(expected?.handle)
    )
      return null;
    const scripts = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
    let match;
    while ((match = scripts.exec(html))) {
      if (!/\bid\s*=\s*(["'])__UNIVERSAL_DATA_FOR_REHYDRATION__\1/i.test(match[1])) continue;
      let data;
      try {
        data = JSON.parse(match[2]);
      } catch {
        continue;
      }
      const item = data?.__DEFAULT_SCOPE__?.['webapp.video-detail']?.itemInfo?.itemStruct;
      const author = item?.author;
      if (
        !item ||
        item.id !== expected.id ||
        typeof author !== 'object' ||
        author?.uniqueId?.toLowerCase() !== expected.handle.toLowerCase()
      )
        return null;
      return item;
    }
    return null;
  }
  function parse(html, expected) {
    const item = detail(html, expected);
    if (!item) return null;
    const author = item.author;
    const code =
      typeof item.locationCreated === 'string' ? item.locationCreated.trim().toUpperCase() : '';
    if (!/^[A-Z]{2}$/.test(code) || ['XX', 'ZZ'].includes(code)) return null;
    const time = Number(item.createTime);
    return {
      code,
      source: 'video-locationCreated',
      sourceUrl: `https://www.tiktok.com/@${expected.handle}/video/${expected.id}`,
      itemId: expected.id,
      createTime: Number.isFinite(time) && time >= 946684800 && time <= 4102444800 ? time : null,
      authorHandle: author.uniqueId,
    };
  }
  // 头像网址路径里的存储桶代号反映账号数据所在机房。只看路径，不看域名（域名跟访问者走）。
  const DEFAULT_AVATAR = /\/(?:musically-maliva-obj|tiktok-obj)\/1594805258216454(?:[~./]|$)/;
  const ZONES = {
    EU: {
      label: '欧洲',
      note: '头像存在欧洲机房（代号含 euttp / no1a）。可推断是欧洲区的号，但分不出具体是英国、法国还是德国。',
    },
    US: { label: '美国', note: '头像存在美国数据专区（useast5 / useast8）。可推断是美国区的号。' },
    APAC: {
      label: '亚太',
      note: '头像存在新加坡机房（alisg）。可推断是亚太区的号（东南亚、日韩等），分不出具体国家。',
    },
    USEAST: {
      label: '美东机房',
      note: '头像存在美东老机房（maliva / useast2a）。美国号和早期注册的其他地区号都可能在这里（实测 BBC 的头像就在这里），不能单凭它判断国家。',
    },
    unknown: { label: '未知机房', note: '没见过的机房代号，暂不判断。' },
    default: { label: '默认头像', note: '这个号用的是默认头像，没有机房信息。' },
  };
  function avatarZone(value) {
    let path = '';
    try {
      const u = new URL(value);
      if (u.protocol !== 'https:') return null;
      path = u.pathname;
    } catch {
      return null;
    }
    if (DEFAULT_AVATAR.test(path)) return { zone: 'default', bucket: '', ...ZONES.default };
    const bucket = /^\/((?:tos|musically)-[a-z0-9-]{2,60})\//.exec(path)?.[1];
    if (!bucket) return null;
    const zone = /euttp|eu-ttp|(?:^|-)no1a(?:-|$)/.test(bucket)
      ? 'EU'
      : /useast5|useast8|-tx\d*$/.test(bucket)
        ? 'US'
        : /alisg|(?:^|-)sg\d[a-z]?(?:-|$)/.test(bucket)
          ? 'APAC'
          : /maliva|useast2a|useast1a/.test(bucket)
            ? 'USEAST'
            : 'unknown';
    return { zone, bucket, ...ZONES[zone] };
  }
  return { MAX_HTML, choose, compareId, detail, parse, avatarZone };
});
