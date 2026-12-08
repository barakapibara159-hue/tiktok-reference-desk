const { test } = require('node:test');
const assert = require('node:assert/strict');
const c = require('../extension/common.js');
const fixture = {
  id: '7678882894642810133',
  url: 'https://www.tiktok.com/@sample/video/7678882894642810133',
  author: { uniqueId: 'sample' },
  source: 'page-json',
  stats: { views: 12555, likes: 0 },
};
test('preserves exact 64-bit TikTok IDs, zero counts and null unknown values', () => {
  const x = c.item(fixture);
  assert.equal(x.id, fixture.id);
  assert.equal(x.stats.likes, 0);
  assert.equal(x.stats.comments, null);
  assert.equal(x.createTime, null);
});
test('blocks lookalike domains, local-network URLs, credentials, non HTTPS', () => {
  for (const u of [
    'http://127.0.0.1/video',
    'https://tiktok.com.evil.test/a',
    'https://user:secret@www.tiktok.com/a',
    'javascript:alert(1)',
  ])
    assert.equal(c.url(u, true), '');
  assert.ok(c.url(fixture.url));
});
test('DOM approximations cannot downgrade exact JSON count or erase notes', () => {
  const x = c.merge(
    { ...c.item(fixture), note: '重点参考', favorite: false },
    { ...c.item(fixture), source: 'page-dom', stats: { views: 12000, likes: null } },
  );
  assert.equal(x.stats.views, 12555);
  assert.equal(x.stats.likes, 0);
  assert.equal(x.note, '重点参考');
  assert.equal(x.favorite, false);
});
test('unprovided region stays unknown, independently of language', () => {
  const x = c.item({ ...fixture, author: { uniqueId: 'sample', language: 'en' } });
  assert.equal(x.author.region, null);
});
test('unsafe media addresses are dropped', () => {
  const x = c.item({
    ...fixture,
    downloadUrl: 'https://localhost/x.mp4',
    images: ['https://evil.test/a.jpg'],
  });
  assert.equal(x.downloadUrl, '');
  assert.deepEqual(x.images, []);
});
