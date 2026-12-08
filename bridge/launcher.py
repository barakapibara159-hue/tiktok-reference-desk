"""Launch the local library without installing a daemon or modifying login settings."""
from pathlib import Path
import json
import os
import secrets
import sys
import urllib.request
import urllib.error

ROOT = Path(__file__).resolve().parents[1]
LIBRARY = ROOT / 'library'
TOKEN_FILE = LIBRARY / '.bridge-token'
PORT = 18765


def prepare():
    LIBRARY.mkdir(parents=True, exist_ok=True)
    if not TOKEN_FILE.exists():
        TOKEN_FILE.write_text(secrets.token_urlsafe(36), encoding='utf-8')
    TOKEN_FILE.chmod(0o600)
    token = TOKEN_FILE.read_text(encoding='utf-8').strip()
    config = {'bridgeUrl': f'http://127.0.0.1:{PORT}', 'bridgeToken': token}
    target = ROOT / 'extension' / 'local-config.js'
    target.write_text('// Local-only pairing. Never exposed to TikTok pages.\n'
                      'globalThis.CANZHAO_CONFIG = ' + json.dumps(config) + ';\n', encoding='utf-8')
    target.chmod(0o600)
    return token


def main():
    token = prepare()
    req = urllib.request.Request(f'http://127.0.0.1:{PORT}/health', headers={'Authorization': 'Bearer ' + token})
    try:
        with urllib.request.urlopen(req, timeout=2) as response:
            status = json.load(response)
        if status.get('ok'):
            print(f'参照本地素材库已经运行。\n目录：{LIBRARY}\nChrome 中加载 extension 文件夹即可。')
            return
    except (OSError, ValueError, urllib.error.URLError):
        pass
    print(f'参照 · 本地素材库\n目录：{LIBRARY}\n服务：http://127.0.0.1:{PORT}\n'
          '首次启动后：Chrome → 扩展程序 → 加载已解压的扩展程序 → 选择 extension 文件夹。\n'
          '如果插件已安装，请在扩展管理页点一次“重新加载”。\n'
          '此窗口运行期间支持本地下载、抽帧和分析；关闭窗口将停止服务。\n', flush=True)
    os.execv(sys.executable, [sys.executable, str(ROOT / 'bridge' / 'server.py'),
                             '--port', str(PORT), '--library', str(LIBRARY), '--token-file', str(TOKEN_FILE)])


if __name__ == '__main__':
    main()
