#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p dist
git -c core.autocrlf=false -c core.eol=lf archive --format=tar.gz --mtime=2000-01-01T00:00:00Z --prefix=Shihuo/ \
  -o dist/Shihuo-linux-x64.tar.gz "${1:-HEAD}" -- \
  package.json package-lock.json server/README.md server/install.sh server/shihuo.service \
  server/main.js server/session.js server/bridge.js server/server.css server/controls.html server/smoke.js \
  src/{accounts,backups,batch,chat,domain,execution,history,migration,plans,progress,recovery,scheduler}.js \
  ui/{app.js,theme.js,management.js,fire.svg,index.html,style.css} tests/{chat.html,server.test.js}
