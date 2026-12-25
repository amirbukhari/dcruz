#!/usr/bin/env bash
# Assemble dist/ for Cloudflare (https://dcruzguitars.com). Run by `wrangler deploy`.
# The source keeps its GitHub Pages URLs (/dcruz/ subpath); only dist/ is rewritten.
set -euo pipefail
cd "$(dirname "$0")/.."

# Allowlist: only the site's own files are ever published. The Worker makes robots.txt and sitemap.xml.
SITE_FILES=(index.html 404.html styles.css script.js favicon.ico favicon.svg
            site.webmanifest assets admin)

rm -rf dist
mkdir dist
cp -r "${SITE_FILES[@]}" dist/
rm -rf dist/assets/logo-playground  # design scratch, not part of the site

TEXT_FILES=(dist/*.html dist/*.css dist/*.js dist/*.webmanifest)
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

# Leave demo-only content out of the template. Real testimonials, ordering terms and
# social links are entered at /admin, and src/render.js adds them to the page.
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

# Headers for static files. Pages the Worker renders set their own (src/worker.js).
cat > dist/_headers <<'HEADERS'
/*
  Content-Security-Policy: frame-ancestors 'none'
  Strict-Transport-Security: max-age=31536000
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
HEADERS
