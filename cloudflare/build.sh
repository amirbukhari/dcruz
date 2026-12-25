#!/usr/bin/env bash
# Build the site for Cloudflare into dist/.
# The source is written for GitHub Pages (served under /dcruz/); Cloudflare serves
# from the domain root, so rewrite the base path and the absolute site URL.
#   SITE_URL=https://example.com cloudflare/build.sh
set -euo pipefail
cd "$(dirname "$0")/.."
: "${SITE_URL:?set SITE_URL to the public origin, e.g. https://example.com}"
SITE_URL="${SITE_URL%/}"

# Allowlist: only the site itself, never repo internals
rm -rf dist
mkdir dist
cp -r assets logoplayground index.html 404.html styles.css script.js \
  site.webmanifest sitemap.xml robots.txt favicon.ico favicon.svg dist/
cp cloudflare/_headers dist/_headers

sed -i "s|https://amirbukhari\.github\.io/dcruz/|$SITE_URL/|g" \
  dist/index.html dist/sitemap.xml dist/robots.txt
sed -i 's|"/dcruz/|"/|g' dist/404.html dist/site.webmanifest
sed -i "s|<lastmod>.*</lastmod>|<lastmod>$(date -u +%F)</lastmod>|" dist/sitemap.xml

# Cache-bust, mirroring the GitHub Pages workflow
V="$(git rev-parse --short=8 HEAD)"
sed -i -E "s#href=\"(/?styles\.css|site\.webmanifest)\"#href=\"\1?v=$V\"#; s#src=\"script\.js\"#src=\"script.js?v=$V\"#" \
  dist/index.html dist/404.html
sed -i "s|-var.woff2\")|-var.woff2?v=$V\")|g" dist/styles.css

if grep -rnE 'github\.io|/dcruz/' dist --include='*.html' --include='*.xml' \
    --include='*.txt' --include='*.webmanifest' --include='*.css' --include='*.js'; then
  echo "error: GitHub Pages paths left in dist/" >&2
  exit 1
fi
echo "Built dist/ for $SITE_URL"
