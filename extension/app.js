// Settings and JSON backup. Everyday work happens in the TikTok page itself.
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const MAX_IMPORT = 15 * 1024 * 1024;

  async function call(type, payload = {}) {
    const reply = await chrome.runtime.sendMessage({ type, ...payload });
    if (!reply?.ok) throw Error(reply?.error || '操作失败');
    return reply;
  }
  function say(text, failed = false) {
    $('message').textContent = text;
    $('message').classList.toggle('error', failed);
  }
  // Buttons report their own failure instead of leaving a silent page.
  const guarded = (action) => async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await action();
    } catch (error) {
      say(error.message || String(error), true);
    } finally {
      button.disabled = false;
    }
  };

  function showStatus(bridge) {
    const rows = [
      ['本地服务', bridge.connected, '已连接', bridge.error || '未连接'],
      ['素材库位置', !!bridge.libraryPath, bridge.libraryPath, '连接后显示'],
      ['抽首帧 · ffmpeg', bridge.tools?.ffmpeg, '可用', '未检测到'],
      ['AI 分析 · Codex CLI', bridge.tools?.codex, '已安装（是否登录以任务结果为准）', '未检测到'],
      ['备用下载 · yt-dlp', bridge.tools?.ytDlp, '可用', '未检测到（可选）'],
    ];
    $('status').replaceChildren(
      ...rows.flatMap(([label, ready, yes, no]) => {
        const name = document.createElement('dt');
        const value = document.createElement('dd');
        name.textContent = label;
        value.textContent = ready ? yes : no;
        value.classList.toggle('ready', !!ready);
        return [name, value];
      }),
    );
  }
  async function refresh() {
    const state = await call('GET_STATE');
    $('bridge-url').value = state.settings?.bridgeUrl || 'http://127.0.0.1:18765';
    $('bridge-token').value = state.settings?.bridgeToken || '';
    showStatus(state.bridge || {});
    return state;
  }

  async function saveSettings() {
    await call('UPDATE_SETTINGS', {
      patch: {
        bridgeUrl: $('bridge-url').value.trim(),
        bridgeToken: $('bridge-token').value.trim(),
      },
    });
    const state = await refresh();
    say(state.bridge?.connected ? '本地素材库已连接。' : '设置已保存，本地服务尚未连接。');
  }
  async function exportLibrary() {
    const library = await call('GET_LIBRARY');
    const saved = (entry) => entry.favorite !== false;
    const items = (library.items || []).filter(saved);
    const backup = await call('EXPORT', { items, authors: (library.authors || []).filter(saved) });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([backup.text], { type: 'application/json' }));
    link.download = backup.filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    say(`已导出 ${items.length} 条收藏。`);
  }
  async function importLibrary() {
    const file = $('file').files?.[0];
    $('file').value = '';
    if (!file) return;
    if (file.size > MAX_IMPORT) throw Error('备份文件大于 15 MB，请拆分后导入。');
    let data;
    try {
      data = JSON.parse(await file.text());
    } catch {
      throw Error('这不是有效的 JSON 文件。');
    }
    if (!Array.isArray(data?.items)) throw Error('备份文件格式不对：缺少 items 数组。');
    const result = await call('IMPORT', { data });
    say(
      `已导入 ${data.items.length} 条。` +
        (result.synced === false ? '本地服务未连接，连接后会自动同步。' : ''),
    );
  }

  $('version').textContent = 'v' + chrome.runtime.getManifest().version;
  $('save').addEventListener('click', guarded(saveSettings));
  $('export').addEventListener('click', guarded(exportLibrary));
  $('import').addEventListener('click', () => $('file').click());
  $('file').addEventListener('change', () =>
    guarded(importLibrary)({ currentTarget: $('import') }),
  );
  refresh().catch((error) => say(error.message || String(error), true));
})();
