const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fromDetail } = require('../extension/media.js');

const ID = '7651082504887225620',
  HANDLE = 'demo.creator';
const MP4 = 'https://v16-webapp-prime.us.tiktok.com/video.mp4';
const IMAGE = 'https://p16-common-sign.tiktokcdn-us.com/slide.jpg';
const item = (kind = 'video', patch = {}) => ({
  id: ID,
  kind,
  url: `https://www.tiktok.com/@${HANDLE}/${kind}/${ID}`,
  author: { uniqueId: HANDLE },
  description: 'Fixture',
  images: [],
  downloadUrl: '',
  ...patch,
});
const detail = (patch = {}) => ({
  id: ID,
  author: { uniqueId: HANDLE },
  video: { downloadAddr: MP4 },
  ...patch,
});
const photo = (images) => detail({ video: { cover: IMAGE }, imagePost: { images } });

test('video detail enriches only media while preserving item metadata and input', () => {
  const input = item(),
    raw = detail(),
    before = JSON.stringify([raw, input]);
  const result = fromDetail(raw, input);
  assert.deepEqual(result, { ...input, downloadUrl: MP4, downloadUrls: [MP4] });
  assert.equal(JSON.stringify([raw, input]), before);
  assert.notEqual(result, input);
});

test('video uses valid playback and download fallback addresses, skipping empty objects', () => {
  assert.equal(
    fromDetail(
      detail({ video: { downloadAddr: { urlList: [] }, playAddr: { UrlList: [MP4] } } }),
      item(),
    ).downloadUrl,
    MP4,
  );
  assert.deepEqual(
    fromDetail(
      detail({
        video: {
          downloadAddr: {},
          download_addr: { url_list: ['https://evil.test/x', MP4] },
          playAddr: MP4 + '?play=1',
        },
      }),
      item(),
    ).downloadUrls,
    [MP4 + '?play=1', MP4],
  );
  assert.deepEqual(
    fromDetail(detail({ video: { downloadAddr: { Url: MP4 }, playAddr: MP4 + '?play=1' } }), item())
      .downloadUrls,
    [MP4 + '?play=1', MP4],
  );
});

test('video supports web PlayAddrStruct and bitrate playback address variants', () => {
  assert.equal(
    fromDetail(detail({ video: { PlayAddrStruct: { UrlList: [MP4] } } }), item()).downloadUrl,
    MP4,
  );
  assert.equal(
    fromDetail(
      detail({
        video: {
          bitrateInfo: [
            { QualityType: 1, PlayAddr: {} },
            { QualityType: 2, PlayAddr: { UrlList: [MP4] } },
          ],
        },
      }),
      item(),
    ).downloadUrl,
    MP4,
  );
});

test('video keeps all best-quality alternates including TikTok playback endpoint before generic fallbacks', () => {
  const alternate = 'https://v19-webapp-prime.us.tiktok.com/video.mp4';
  const endpoint = 'https://www.tiktok.com/aweme/v1/play/?item_id=' + ID;
  const raw = detail({
    video: {
      bitrateInfo: [
        { QualityType: 25, Format: 'mp4', PlayAddr: { UrlList: [MP4 + '?low=1'] } },
        { QualityType: 1, Format: 'dash', PlayAddr: { UrlList: [MP4 + '?dash=1'] } },
        { QualityType: 14, Format: 'mp4', PlayAddr: { UrlList: [MP4, alternate, endpoint] } },
        { QualityType: '0', PlayAddr: { UrlList: [MP4 + '?invalid-quality=1'] } },
      ],
      PlayAddrStruct: { UrlList: [alternate, MP4 + '?structured=1'] },
      playAddr: MP4 + '?play=1',
      downloadAddr: MP4 + '?download=1',
    },
  });
  const before = JSON.stringify(raw);
  const result = fromDetail(raw, item());
  assert.deepEqual(result.downloadUrls, [
    MP4,
    alternate,
    endpoint,
    MP4 + '?structured=1',
    MP4 + '?play=1',
    MP4 + '?download=1',
  ]);
  assert.equal(result.downloadUrl, MP4);
  assert.equal(JSON.stringify(raw), before);
});

test('video candidate list deduplicates exact URLs and caps at eight valid candidates', () => {
  const urls = Array.from({ length: 12 }, (_, index) => MP4 + '?candidate=' + index);
  const result = fromDetail(
    detail({
      video: {
        bitrateInfo: [
          {
            QualityType: 14,
            Format: 'mp4',
            PlayAddr: { UrlList: ['https://evil.test/x', urls[0], ...urls] },
          },
        ],
        playAddr: MP4,
      },
    }),
    item(),
  );
  assert.deepEqual(result.downloadUrls, urls.slice(0, 8));
  assert.equal(result.downloadUrl, urls[0]);
});

test('photo uses original imageURL before displayImage and preserves order and repeated slides', () => {
  const input = item('photo');
  const result = fromDetail(
    photo([
      { imageURL: { urlList: [IMAGE] }, displayImage: { urlList: [IMAGE + '?display=1'] } },
      { imageURL: { urlList: [IMAGE + '?second=1'] } },
      { imageURL: { urlList: [IMAGE] } },
    ]),
    input,
  );
  assert.deepEqual(result.images, [IMAGE, IMAGE + '?second=1', IMAGE]);
  assert.equal(result.downloadUrl, '');
  assert.equal(result.kind, 'photo');
});

test('photo permits displayImage fallback when imageURL is unusable', () => {
  assert.deepEqual(
    fromDetail(photo([{ imageURL: {}, displayImage: { urlList: [IMAGE] } }]), item('photo')).images,
    [IMAGE],
  );
});

test('photo rejects missing, empty or partially unavailable galleries instead of treating them as complete', () => {
  for (const raw of [
    detail(),
    photo(undefined),
    photo([]),
    photo([{ imageURL: { urlList: [IMAGE] } }, {}]),
    photo([{ imageURL: { urlList: [IMAGE] } }, null]),
  ]) {
    assert.equal(fromDetail(raw, item('photo')), null);
  }
});

test('neither photo cover nor slide thumbnail nor video cover is a download fallback', () => {
  assert.equal(
    fromDetail(
      detail({
        video: { cover: IMAGE },
        imagePost: { cover: { imageURL: { urlList: [IMAGE] } }, images: [] },
      }),
      item('photo'),
    ),
    null,
  );
  assert.equal(
    fromDetail(photo([{ thumbnail: { urlList: [IMAGE] }, cover: IMAGE }]), item('photo')),
    null,
  );
  assert.equal(fromDetail(detail({ video: { cover: IMAGE, originCover: IMAGE } }), item()), null);
});

test('photo maximum permits 100 slides but rejects larger galleries without truncation', () => {
  assert.equal(
    fromDetail(
      photo(Array.from({ length: 100 }, () => ({ imageURL: { urlList: [IMAGE] } }))),
      item('photo'),
    ).images.length,
    100,
  );
  assert.equal(
    fromDetail(
      photo(Array.from({ length: 101 }, () => ({ imageURL: { urlList: [IMAGE] } }))),
      item('photo'),
    ),
    null,
  );
});

test('detail must have exact string ID and matching author, allowing handle case differences', () => {
  for (const patch of [
    { id: '7651082504887225621' },
    { id: Number(ID) },
    { author: undefined },
    { author: { uniqueId: 'someone_else' } },
    { author: { uniqueId: 123 } },
  ]) {
    assert.equal(fromDetail(detail(patch), item()), null);
  }
  assert.equal(
    fromDetail(detail({ author: { uniqueId: HANDLE.toUpperCase() } }), item()).downloadUrl,
    MP4,
  );
});

test('detail kind must match target kind and a photo cannot masquerade as video', () => {
  assert.equal(fromDetail(photo([{ imageURL: { urlList: [IMAGE] } }]), item()), null);
  assert.equal(fromDetail(detail(), item('photo')), null);
  assert.equal(fromDetail(detail(), item('video', { kind: 'photo' })), null);
});

test('target URL and cached author must establish the same canonical identity', () => {
  const urls = [
    `http://www.tiktok.com/@${HANDLE}/video/${ID}`,
    `https://www.tiktok.com.evil.test/@${HANDLE}/video/${ID}`,
    `https://user:pass@www.tiktok.com/@${HANDLE}/video/${ID}`,
    `https://www.tiktok.com:8080/@${HANDLE}/video/${ID}`,
    `https://www.tiktok.com/@someone_else/video/${ID}`,
    `https://www.tiktok.com/@${HANDLE}/video/7651082504887225621`,
    `https://www.tiktok.com/@${HANDLE}/video/${ID}/more`,
    'javascript:alert(1)',
  ];
  for (const url of urls) assert.equal(fromDetail(detail(), item('video', { url })), null, url);
  assert.equal(fromDetail(detail(), item('video', { author: { uniqueId: 'someone_else' } })), null);
  assert.equal(fromDetail(detail(), item('video', { id: Number(ID) })), null);
});

test('untrusted, credentialed, custom-port and malformed media URLs fail closed', () => {
  const urls = [
    'http://p16.tiktokcdn.com/x',
    'https://evil.test/x',
    'https://p16.tiktokcdn.com.evil.test/x',
    'https://user:pass@p16.tiktokcdn.com/x',
    'https://p16.tiktokcdn.com:8080/x',
    'https://localhost/x',
    'file:///tmp/x',
    'data:image/png;base64,abc',
    'javascript:alert(1)',
    'invalid',
  ];
  for (const url of urls) {
    assert.equal(fromDetail(detail({ video: { downloadAddr: url } }), item()), null, url);
    assert.equal(fromDetail(photo([{ imageURL: { urlList: [url] } }]), item('photo')), null, url);
  }
});

test('missing input, invalid structures and deeply nested address objects return null', () => {
  for (const value of [undefined, null, {}, [], 'invalid']) {
    assert.equal(fromDetail(value, item()), null);
    assert.equal(fromDetail(detail(), value), null);
  }
  const cyclic = {};
  cyclic.urlList = cyclic;
  assert.equal(fromDetail(detail({ video: { downloadAddr: cyclic } }), item()), null);
});
