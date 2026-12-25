#!/usr/bin/env bash
# Assemble dist/ for Cloudflare (https://dcruzguitars.com). Run by `wrangler deploy`.
# The source keeps its GitHub Pages URLs (/dcruz/ subpath); only dist/ is rewritten.
set -euo pipefail
cd "$(dirname "$0")/.."

# Allowlist: only the site's own files are ever published.
SITE_FILES=(index.html 404.html styles.css script.js favicon.ico favicon.svg
            robots.txt sitemap.xml site.webmanifest assets)

rm -rf dist
mkdir dist
cp -r "${SITE_FILES[@]}" dist/

TEXT_FILES=(dist/*.html dist/*.css dist/*.js dist/*.txt dist/*.xml dist/*.webmanifest)
sed -i -e 's|https://amirbukhari\.github\.io/dcruz/|https://dcruzguitars.com/|g' \
       -e 's|/dcruz/|/|g' "${TEXT_FILES[@]}"

if grep -nE 'github\.io|/dcruz/' "${TEXT_FILES[@]}"; then
  echo "build failed: GitHub Pages URLs left in dist/" >&2
  exit 1
fi
if [ -n "$(find dist -name '.*')" ]; then
  echo "build failed: dotfile in dist/" >&2
  exit 1
fi

# Leave demo-only content out of the live site. Each block is found by its "sample"
# comment in index.html: put in the real content, delete that comment, and it ships.
perl -0pi -e '
  if (s{[ \t]*<!-- =+ TESTIMONIALS =+ -->\s*<!-- Sample testimonials.*?-->\s*<section.*?</section>\n*}{}s) {
    s{(aria-hidden="true">)06(</span>Start Your Build)}{${1}05$2};  # close the numbering gap
  }
  s{[ \t]*<!-- NOTE: sample ordering terms.*?-->\s*<p class="enquire-expect">.*?</p>\n}{}s;
  s{[ \t]*<!-- NOTE: sample handle.*?-->\s*<li>.*?</li>\n}{}s;
' dist/index.html
if grep -nE 'Marc L\.|Dave R\.|Steph M\.|<!--.*[Ss]ample' dist/index.html; then
  echo "build failed: sample content left in dist/index.html" >&2
  exit 1
fi

# Headers a <meta> CSP can't express (see README, "Production headers").
cat > dist/_headers <<'HEADERS'
/*
  Content-Security-Policy: frame-ancestors 'none'
  Strict-Transport-Security: max-age=31536000
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
HEADERS
