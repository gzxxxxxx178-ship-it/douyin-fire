#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
source /etc/os-release
[[ $EUID == 0 && $ID == ubuntu && $VERSION_ID == 22.04 && $(uname -m) == x86_64 ]] || {
  echo '需要 Ubuntu 22.04 x86_64，请通过 sudo bash server/install.sh 安装。' >&2
  exit 1
}
[[ -d /run/systemd/system && -f server/main.js && -f package-lock.json ]]
export DEBIAN_FRONTEND=noninteractive
base=/opt/shihuo
data=/var/lib/shihuo
unit=/etc/systemd/system/shihuo.service
if id shihuo >/dev/null 2>&1; then
  [[ $(getent passwd shihuo | cut -d: -f6) == "$data" && -e $base/.managed ]] || exit 1
else
  [[ ! -e $unit && ! -e $base && ! -e $data ]] || { echo '安装路径已占用'; exit 1; }
  install -d -m 755 "$base"
  touch "$base/.managed"
  useradd --system --user-group --home-dir "$data" --shell /usr/sbin/nologin shihuo
fi
install -d -m 700 -o shihuo -g shihuo "$data"
if [[ ! -x $base/node/bin/node ]]; then
  apt-get update
  apt-get install -y --no-install-recommends ca-certificates curl xz-utils fonts-noto-cjk
  archive="$base/node.tar.xz"
  curl -fSL --retry 3 https://nodejs.org/dist/v24.24.0/node-v24.24.0-linux-x64.tar.xz -o "$archive"
  echo "e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17  $archive" | sha256sum -c -
  mkdir -p "$base/node.tmp"
  tar xJf "$archive" --strip-components=1 -C "$base/node.tmp" --no-same-owner
  mv "$base/node.tmp" "$base/node"
  rm -f "$archive"
fi
export PATH="$base/node/bin:$PATH" PLAYWRIGHT_BROWSERS_PATH="$base/browsers"
next=$(mktemp -d "$base/release.XXXXXXXX")
chmod 755 "$next"
cp -R server src ui package.json package-lock.json "$next/"
cd "$next"
npm ci --ignore-scripts --omit=dev --no-audit --no-fund
if [[ ! -e $base/.deps-1260 ]]; then
  node node_modules/playwright-core/cli.js install-deps chromium
  touch "$base/.deps-1260"
fi
node node_modules/playwright-core/cli.js install chromium --only-shell
chmod -R a+rX "$base/browsers" "$next"
install -d -m 700 -o shihuo -g shihuo "$data/.config" "$data/.cache"
runuser -u shihuo -- env -i PATH="$PATH" HOME="$data" XDG_CONFIG_HOME="$data/.config" XDG_CACHE_HOME="$data/.cache" PLAYWRIGHT_BROWSERS_PATH="$PLAYWRIGHT_BROWSERS_PATH" "$base/node/bin/node" server/smoke.js
previous=$(readlink "$base/current" || true)
activate(){
  ln -sfn "$1" "$base/switch"
  mv -Tf "$base/switch" "$base/current"
  install -m 644 "$1/server/shihuo.service" "$unit"
  systemctl daemon-reload
  systemctl enable shihuo.service
  systemctl restart shihuo.service
}
activate "$next"
for i in {1..15}; do
  if systemctl is-active --quiet shihuo && [[ -s $data/admin.key ]] &&
     [[ $(curl --noproxy '*' -s -o /dev/null -w '%{http_code}' http://127.0.0.1:17860/) == 401 ]]; then
    if [[ -n $previous ]]; then ln -sfn "$previous" "$base/previous"; fi
    echo '拾火已启动。请通过 SSH 隧道访问，管理员密钥位于 /var/lib/shihuo/admin.key'
    exit 0
  fi
  sleep 1
done
if [[ -n $previous ]]; then activate "$previous"; fi
echo '启动检查失败，请检查 journalctl -u shihuo' >&2
exit 1
