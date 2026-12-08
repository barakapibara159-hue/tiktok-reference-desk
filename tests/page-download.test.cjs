'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { save, fetchVideo } = require('../extension/page-download.js');

const mp4 = (size = 64) => {
  const bytes = new Uint8Array(size);
  bytes.set([0, 0, 0, 32, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  return new Blob([bytes], { type: 'video/mp4' });
};
const reply = (blob, { status = 200, length } = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (name) => (name === 'content-length' ? (length ?? String(blob.size)) : null) },
  blob: async () => blob,
});
function environment(fetch, answers = {}) {
  const calls = { fetch: [], sent: [], links: [], revoked: [], timers: [] };
  return {
    calls,
    env: {
      fetch: async (url, options) => {
        calls.fetch.push([url, options.credentials]);
        return fetch(url, options);
      },
      send: async (message) => {
        calls.sent.push(message);
        const key =
          message.type === 'PAGE_MEDIA_REFRESH'
            ? 'refresh'
            : message.blobUrl
              ? 'blob'
              : message.linked
                ? 'linked'
                : 'error';
        return answers[key] ?? (key === 'refresh' ? { ok: false } : { ok: true });
      },
      createObjectURL: () => 'blob:https://www.tiktok.com/1',
      revokeObjectURL: (url) => calls.revoked.push(url),
      link: (url, name) => calls.links.push([url, name]),
      setTimer: (fn, delay) => calls.timers.push([fn, delay]),
    },
  };
}
const A = 'https://www.tiktok.com/aweme/v1/play/?video_id=1';
const B = 'https://v16-webapp-prime.tiktok.com/video/tos/b.mp4';

test('a video is fetched with the page session and handed to the download manager', async () => {
  const { env, calls } = environment(async () => reply(mp4()));
  assert.deepEqual(await save({ id: '7410624923157916971', urls: [A, B] }, env), {
    id: '7410624923157916971',
    ok: true,
  });
  assert.deepEqual(calls.fetch, [[A, 'include']]);
  assert.deepEqual(calls.sent, [
    {
      type: 'PAGE_SAVE_MEDIA',
      id: '7410624923157916971',
      blobUrl: 'blob:https://www.tiktok.com/1',
    },
  ]);
  assert.deepEqual(calls.links, []);
  // The blob outlives the hand-over, then is released.
  assert.deepEqual(calls.revoked, []);
  assert.equal(calls.timers[0][1], 60000);
  calls.timers[0][0]();
  assert.deepEqual(calls.revoked, ['blob:https://www.tiktok.com/1']);
});

test('each address is retried without cookies before moving to the next one', async () => {
  const { env, calls } = environment(async (url, options) => {
    if (url === A && options.credentials === 'include') throw new TypeError('Failed to fetch');
    if (url === A) return reply(mp4(), { status: 403 });
    if (options.credentials === 'include') return reply(new Blob(['<html>login</html>']));
    return reply(mp4());
  });
  const blob = await fetchVideo([A, B], env);
  assert.equal(blob.size, 64);
  assert.deepEqual(calls.fetch, [
    [A, 'include'],
    [A, 'omit'],
    [B, 'include'],
    [B, 'omit'],
  ]);
});

test('a failed fetch is reported with its reason and creates no blob', async () => {
  for (const [fetch, reason] of [
    [async () => reply(mp4(), { status: 403 }), /HTTP 403/],
    [async () => reply(new Blob(['#EXTM3U'])), /不是 MP4/],
    [async () => reply(mp4(), { length: String(501 * 1024 * 1024) }), /500 MB/],
    [
      async () => {
        throw Object.assign(Error('timeout'), { name: 'TimeoutError' });
      },
      /超时/,
    ],
    [
      async () => {
        throw new TypeError('Failed to fetch');
      },
      /跨域|网络/,
    ],
  ]) {
    const { env, calls } = environment(fetch);
    const result = await save({ id: '1', urls: [B] }, env);
    assert.equal(result.ok, false);
    assert.match(result.error, reason);
    // One refresh is requested before giving up.
    assert.deepEqual(calls.sent, [
      { type: 'PAGE_MEDIA_REFRESH', id: '1' },
      { type: 'PAGE_SAVE_MEDIA', id: '1', error: result.error },
    ]);
    assert.deepEqual(calls.timers, []);
  }
  const none = environment(async () => reply(mp4()));
  assert.match((await save({ id: '1', urls: [] }, none.env)).error, /没有可用的视频地址/);
  assert.deepEqual(none.calls.fetch, []);
});

test('when the download manager cannot read the blob the page saves it through a link', async () => {
  const { env, calls } = environment(async () => reply(mp4()), {
    blob: { ok: false, error: '浏览器未能保存视频' },
  });
  assert.deepEqual(await save({ id: '7410624923157916971', urls: [B] }, env), {
    id: '7410624923157916971',
    ok: true,
  });
  assert.deepEqual(calls.links, [['blob:https://www.tiktok.com/1', '7410624923157916971.mp4']]);
  assert.deepEqual(calls.sent.at(-1), {
    type: 'PAGE_SAVE_MEDIA',
    id: '7410624923157916971',
    linked: true,
  });
});

test('an empty stub from the captured address triggers one refresh and the fresh address is used', async () => {
  // Seen on TikTok: the top-level playAddr answers 200 with a 20-byte body.
  const { env, calls } = environment(
    async (url, options) => {
      if (url === B)
        return options.credentials === 'include'
          ? reply(new Blob([new Uint8Array(20)]))
          : reply(mp4(), { status: 403 });
      return reply(mp4(4096));
    },
    { refresh: { ok: true, urls: [B, A] } },
  );
  assert.deepEqual(await save({ id: '7410624923157916971', urls: [B] }, env), {
    id: '7410624923157916971',
    ok: true,
  });
  // The address that already failed is not requested again.
  assert.deepEqual(calls.fetch, [
    [B, 'include'],
    [B, 'omit'],
    [A, 'include'],
  ]);
  assert.deepEqual(
    calls.sent.map((message) => message.type),
    ['PAGE_MEDIA_REFRESH', 'PAGE_SAVE_MEDIA'],
  );
  assert.equal(calls.sent[1].blobUrl, 'blob:https://www.tiktok.com/1');
});

test('a refresh that brings nothing new reports the original failure', async () => {
  const { env, calls } = environment(async () => reply(mp4(), { status: 403 }), {
    refresh: { ok: true, urls: [B] },
  });
  const result = await save({ id: '1', urls: [B] }, env);
  assert.equal(result.ok, false);
  assert.match(result.error, /HTTP 403/);
  assert.equal(calls.fetch.length, 2);
});
