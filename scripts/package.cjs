#!/usr/bin/env node
// Build the distributable archive dist/tiktok-reference-desk-v<version>.zip.
// Only the files a user needs are copied, and extension/local-config.js ships
// with an empty pairing token. Refuses to build when version numbers disagree,
// temporary debug code remains, or this machine's real token would be included.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const NAME = 'tiktok-reference-desk';
const INCLUDE = [
  'extension',
  'bridge',
  'docs',
  'README.md',
  'README.en.md',
  'CHANGELOG.md',
  'LICENSE',
  '启动本地素材库.command',
];
const SKIP = new Set(['__pycache__', '.DS_Store', 'local-config.js']);

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const fail = (message) => {
  console.error(`打包中止：${message}`);
  process.exit(1);
};

const version = JSON.parse(read('extension/manifest.json')).version;
const pkg = JSON.parse(read('package.json')).version;
if (version !== pkg) fail(`版本不一致 manifest=${version} package=${pkg}`);
if (!read('CHANGELOG.md').includes(`## v${version}\n`))
  fail(`CHANGELOG.md 缺少 v${version} 的记录`);

for (const file of fs.readdirSync(path.join(root, 'extension')).filter((f) => f.endsWith('.js'))) {
  if (/TEMP-DEBUG/.test(read(`extension/${file}`)))
    fail(`extension/${file} 仍有 TEMP-DEBUG 临时代码`);
}

function containsText(dir, text) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory() ? containsText(full, text) : fs.readFileSync(full).includes(text))
      return true;
  }
  return false;
}

const config = path.join(root, 'extension', 'local-config.js');
const token = fs.existsSync(config)
  ? /"bridgeToken":\s*"([^"]*)"/.exec(fs.readFileSync(config, 'utf8'))?.[1] || ''
  : '';
const output = path.join(root, 'dist', `${NAME}-v${version}.zip`);
const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'canzhao-package-'));
try {
  const target = path.join(staging, NAME);
  for (const entry of INCLUDE)
    fs.cpSync(path.join(root, entry), path.join(target, entry), {
      recursive: true,
      filter: (source) => !SKIP.has(path.basename(source)),
    });
  fs.writeFileSync(
    path.join(target, 'extension', 'local-config.js'),
    "// Run the local library launcher to create this machine's pairing configuration.\n" +
      'globalThis.CANZHAO_CONFIG = {"bridgeUrl": "http://127.0.0.1:18765", "bridgeToken": ""};\n',
  );
  if (token && containsText(target, token)) fail('包内发现真实配对令牌');

  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.rmSync(output, { force: true });
  execFileSync('zip', ['-qr', output, NAME], { cwd: staging });
  const entries = execFileSync('unzip', ['-Z1', output], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
  console.log(`已生成 ${path.relative(root, output)}（${entries.length} 个条目，版本 ${version}）`);
} finally {
  fs.rmSync(staging, { recursive: true, force: true });
}
