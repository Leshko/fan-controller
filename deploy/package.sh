#!/usr/bin/env bash
#
# Builds the release tarball the installer and the over-the-air updater use:
#
#   out/fancontroller-<version>.tar.gz
#   out/fancontroller-<version>.tar.gz.sha256
#
#   deploy/package.sh 2.1.0
#
# Expects server/ and web/ to be built already (npm run build in each). The
# tarball holds the compiled server, the web UI, production dependencies and
# the deploy scripts - everything the Pi needs, so nothing is compiled or
# fetched from npm there. All dependencies are plain JavaScript, so a tarball
# built on any machine runs on any Pi.

set -euo pipefail

VERSION="${1:?Usage: deploy/package.sh <version>}"
VERSION="${VERSION#v}"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || {
  echo "Version must look like 1.2.3" >&2
  exit 1
}

cd "$(dirname "$0")/.."
[ -f server/dist/main.js ] || { echo "Build the server first: (cd server && npm run build)" >&2; exit 1; }
[ -f web/dist/web/browser/index.html ] || { echo "Build the UI first: (cd web && npm run build)" >&2; exit 1; }

NAME="fancontroller-$VERSION.tar.gz"
rm -rf out
mkdir -p out/pkg/deploy

cp -r server/dist out/pkg/dist
cp -r web/dist/web/browser out/pkg/client
cp server/package.json server/package-lock.json server/.npmrc out/pkg/
cp deploy/install.sh deploy/launcher.sh out/pkg/deploy/
chmod +x out/pkg/deploy/*.sh

(
  cd out/pkg
  # The release is whatever the tag says, whatever package.json said.
  npm version "$VERSION" --no-git-tag-version --allow-same-version >/dev/null
  npm ci --omit=dev --no-audit --no-fund
  rm -f package-lock.json .npmrc
)

# Relative names keep every flavour of tar happy.
(cd out && tar -czf "$NAME" -C pkg .)
(cd out && sha256sum "$NAME" >"$NAME.sha256")
rm -rf out/pkg

echo "Built out/$NAME ($(du -h "out/$NAME" | cut -f1))"
