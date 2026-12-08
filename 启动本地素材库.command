#!/bin/zsh
set -e
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:/Applications/ChatGPT.app/Contents/Resources:$PATH"
PYTHON="$(command -v python3)"
"$PYTHON" bridge/launcher.py
