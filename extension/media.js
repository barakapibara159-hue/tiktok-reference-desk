(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CanzhaoMedia = api;
})(typeof globalThis === 'object' ? globalThis : null, function () {
  'use strict';
  const MEDIA_HOSTS = [
    'tiktok.com',
    'tiktokcdn.com',
    'tiktokcdn-us.com',
    'tiktokcdn-eu.com',
    'tiktokv.com',
    'byteoversea.com',
    'ibytedtos.com',
    'muscdn.com',
    'ttwstatic.com',
  ];
  const object = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
  const handle = (value) => typeof value === 'string' && /^[\w.-]{1,100}$/.test(value);
  const validId = (value) => typeof value === 'string' && /^\d{5,30}$/.test(value);

  function mediaUrl(value) {
    if (typeof value !== 'string' || value.length > 12000) return '';
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password || url.port) return '';
      return MEDIA_HOSTS.some((host) => url.hostname === host || url.hostname.endsWith('.' + host))
        ? url.href
        : '';
    } catch {
      return '';
    }
  }

  // A present but empty URL object must not mask a later usable address.
  function firstUrl(value, depth = 0) {
    if (depth > 4) return '';
    if (typeof value === 'string') return mediaUrl(value);
    if (Array.isArray(value)) {
      for (const entry of value.slice(0, 100)) {
        const url = firstUrl(entry, depth + 1);
        if (url) return url;
      }
    } else if (object(value)) {
      for (const key of ['urlList', 'url_list', 'UrlList', 'url', 'Url']) {
        const url = firstUrl(value[key], depth + 1);
        if (url) return url;
      }
    }
    return '';
  }

  function addUrls(value, urls, depth = 0) {
    if (depth > 4 || urls.length >= 8) return;
    if (typeof value === 'string') {
      const url = mediaUrl(value);
      if (url && !urls.includes(url)) urls.push(url);
    } else if (Array.isArray(value)) {
      for (const entry of value.slice(0, 100)) addUrls(entry, urls, depth + 1);
    } else if (object(value)) {
      for (const key of ['urlList', 'url_list', 'UrlList', 'url', 'Url'])
        addUrls(value[key], urls, depth + 1);
    }
  }

  function identity(item) {
    if (!object(item) || !validId(item.id) || !handle(item.author?.uniqueId)) return null;
    try {
      const url = new URL(item.url);
      const match = /^\/@([\w.-]{1,100})\/(video|photo)\/(\d{5,30})\/?$/.exec(url.pathname);
      if (
        url.protocol !== 'https:' ||
        !['www.tiktok.com', 'tiktok.com'].includes(url.hostname) ||
        url.username ||
        url.password ||
        url.port ||
        !match
      )
        return null;
      if (
        match[3] !== item.id ||
        match[2] !== item.kind ||
        match[1].toLowerCase() !== item.author.uniqueId.toLowerCase()
      )
        return null;
      return { id: item.id, handle: match[1], kind: match[2] };
    } catch {
      return null;
    }
  }

  function fromDetail(detail, item) {
    const expected = identity(item);
    if (
      !expected ||
      !object(detail) ||
      detail.id !== expected.id ||
      !handle(detail.author?.uniqueId) ||
      detail.author.uniqueId.toLowerCase() !== expected.handle.toLowerCase()
    )
      return null;
    const photo = detail.imagePost ?? detail.image_post_info ?? detail.imagePostInfo;
    if (expected.kind === 'photo') {
      if (
        !object(photo) ||
        !Array.isArray(photo.images) ||
        !photo.images.length ||
        photo.images.length > 100
      )
        return null;
      const images = [];
      for (const entry of photo.images) {
        // Cover/thumbnail fields are deliberately excluded: every slide needs
        // a usable image address before the gallery can be called complete.
        const url = object(entry)
          ? firstUrl([entry.imageURL, entry.image_url, entry.displayImage])
          : '';
        if (!url) return null;
        images.push(url);
      }
      return { ...item, images, downloadUrl: '', downloadUrls: [] };
    }
    if ((photo !== undefined && photo !== null) || !object(detail.video)) return null;
    const video = detail.video;
    const downloadUrls = [];
    if (Array.isArray(video.bitrateInfo)) {
      const variants = video.bitrateInfo
        .slice(0, 100)
        .filter(
          (bitrate) =>
            object(bitrate) &&
            typeof bitrate.QualityType === 'number' &&
            Number.isFinite(bitrate.QualityType) &&
            String(bitrate.Format || '').toLowerCase() !== 'dash',
        )
        .sort((a, b) => a.QualityType - b.QualityType);
      for (const bitrate of variants) {
        addUrls([bitrate.PlayAddr, bitrate.playAddr, bitrate.play_addr], downloadUrls);
        if (downloadUrls.length) break;
      }
    }
    // Preserve the complete server-provided alternate list for the best usable
    // quality before adding generic playback/download fallbacks.
    for (const value of [
      video.PlayAddrStruct,
      video.playAddr,
      video.play_addr,
      video.downloadAddr,
      video.download_addr,
    ])
      addUrls(value, downloadUrls);
    return downloadUrls.length
      ? { ...item, images: [], downloadUrl: downloadUrls[0], downloadUrls }
      : null;
  }

  return { fromDetail };
});
