#!/usr/bin/env sh
# Sets up the AI dev tools this repo uses (Graphify, Headroom's `hr`, CodeBurn). Safe to re-run.
set -e
cd "$(dirname "$0")/.."
pip install -q --break-system-packages "graphifyy[sql]" headroom-ai 2>/dev/null || pip install -q "graphifyy[sql]" headroom-ai
npm install -g codeburn >/dev/null 2>&1 || true
chmod +x scripts/hr && ln -sf "$PWD/scripts/hr" /usr/local/bin/hr 2>/dev/null || true
graphify update . >/dev/null
echo "Ready: graphify ($(graphify --version 2>/dev/null || echo ok)), hr, codeburn"
