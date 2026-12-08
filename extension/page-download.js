// Download a video from inside the TikTok page.
//
// TikTok signs a video address for the session cookie of the browser that read
// it and only answers requests carrying a tiktok.com Referer. A request made by
// this content script has both, exactly like the page's own player, and the CDN
// allows it through CORS. Nothing leaves the browser: the bytes become a blob:
// address that Chrome's download manager saves.
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CanzhaoPageDownload = api;
})(typeof globalThis === 'object' ? globalThis : null, function () {
  'use strict';
  const MAX_BYTES = 500 * 1024 * 1024;
  const TIMEOUT = 5 * 60000;

  async function isMp4(blob) {
    const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    return head.length === 12 && String.fromCharCode(...head.subarray(4, 8)) === 'ftyp';
  }

  // Each address is tried with the session cookie first. The cookie-free retry
  // covers a CDN that answers anonymous requests but rejects credentialed CORS.
  async function fetchVideo(urls, env) {
    let failure = '没有可用的视频地址';
    for (const url of urls) {
      for (const credentials of ['include', 'omit']) {
        try {
          const response = await env.fetch(url, {
            credentials,
            cache: 'no-store',
            signal: AbortSignal.timeout(TIMEOUT),
          });
          if (!response.ok) {
            failure = `TikTok 返回 HTTP ${response.status}`;
            continue;
          }
          const blob =
            Number(response.headers.get('content-length')) > MAX_BYTES
              ? null
              : await response.blob();
          if (!blob || blob.size > MAX_BYTES) failure = '视频超过 500 MB';
          else if (await isMp4(blob)) return blob;
          else failure = '返回内容不是 MP4 视频';
        } catch (error) {
          failure = error?.name === 'TimeoutError' ? '下载超时' : '网络中断或被跨域限制拦截';
        }
      }
    }
    throw Error(failure);
  }

  // env: {fetch, send, createObjectURL, revokeObjectURL, link, setTimer}
  // Returns {id, ok, error?}. The outcome is also reported to the background so
  // that it appears in the task list.
  async function save(entry, env) {
    let blobUrl = '';
    try {
      let blob;
      try {
        blob = await fetchVideo(entry.urls, env);
      } catch (error) {
        // The addresses captured with the page did not work: have the background
        // read the work's public page once and try what that returns.
        const fresh = await env
          .send({ type: 'PAGE_MEDIA_REFRESH', id: entry.id })
          .catch(() => null);
        const urls = (fresh?.ok && Array.isArray(fresh.urls) ? fresh.urls : []).filter(
          (url) => !entry.urls.includes(url),
        );
        if (!urls.length) throw error;
        blob = await fetchVideo(urls, env);
      }
      blobUrl = env.createObjectURL(blob);
      const saved = await env.send({ type: 'PAGE_SAVE_MEDIA', id: entry.id, blobUrl });
      if (!saved?.ok) {
        // Chrome's download manager could not read this page's blob: save it the
        // way a page does, through a download link.
        env.link(blobUrl, `${entry.id}.mp4`);
        await env.send({ type: 'PAGE_SAVE_MEDIA', id: entry.id, linked: true });
      }
      return { id: entry.id, ok: true };
    } catch (error) {
      const message = error?.message || '下载失败';
      await env.send({ type: 'PAGE_SAVE_MEDIA', id: entry.id, error: message }).catch(() => {});
      return { id: entry.id, ok: false, error: message };
    } finally {
      // Keep the blob alive long enough for a link download to start reading it.
      if (blobUrl) env.setTimer(() => env.revokeObjectURL(blobUrl), 60000);
    }
  }

  return { save, fetchVideo };
});
