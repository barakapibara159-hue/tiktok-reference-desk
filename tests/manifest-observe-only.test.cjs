'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  manifest = require('../extension/manifest.json');
// 0.4.15: TikTok's own post-list requests must never wait on the extension.
// The traffic gate turned one empty response into minutes of failed profiles.
test('native TikTok requests are observed only, never gated', () => {
  const injected = manifest.content_scripts.flatMap((entry) => entry.js);
  assert.ok(!injected.includes('traffic-main.js'));
  assert.ok(injected.includes('collector.js'));
});
