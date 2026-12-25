// dcruzguitars.com — public page rendered from stored content, plus the /admin editor.
import DEFAULTS from "./default.json";
import { cleanContent, draftForPreview, InvalidContent, isLink } from "./content.js";
import { renderNotFound, renderPage, renderPreview, renderPreviewTheme, renderSitemap, renderTheme } from "./render.js";
import {
  allowAttempt, clearAttempts, createSession, currentAdmin, isAllowed, isConfigured, verifyIdToken,
} from "./auth.js";

const MAX_PHOTO_BYTES = 1_900_000; // a D1 row holds at most 2 MB
const MAX_CONTENT_BYTES = 500_000;
const REVISIONS_KEPT = 50;
const SESSION_SECONDS = 12 * 60 * 60;

const BASE_HEADERS = {
  "Strict-Transport-Security": "max-age=31536000",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};
const ADMIN_HEADERS = {
  ...BASE_HEADERS,
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex",
  // The Google sign-in popup has to be able to talk back to this page.
  "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self' https://accounts.google.com/gsi/client",
    "style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style",
    "frame-src 'self' https://accounts.google.com/gsi/",
    "connect-src 'self' https://accounts.google.com/gsi/",
    "img-src 'self' data:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; "),
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      if (path === "/admin" || path.startsWith("/admin/")) return await admin(request, env, url);
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
      }
            if (path === "/theme.css") return await theme(env);
      if (path === "/sitemap.xml") return await sitemap(env);
      if (path.startsWith("/media/")) return await media(request, env, ctx, path.slice(7));
      return await page(request, env, url);
    } catch (err) {
      console.error(path, err);
      return new Response("Something went wrong. Please try again.", { status: 500, headers: BASE_HEADERS });
    }
  },
};

/* ---------- public pages ---------- */

/** What visitors see. Nothing on the public side reads the draft table. */
async function latest(env) {
  const row = await env.DB.prepare("SELECT rev, json, saved_at FROM content ORDER BY rev DESC LIMIT 1").first();
  const content = row && JSON.parse(row.json);
  // Until something is published from the section editor, the site is the default layout.
  if (content?.version !== 2) return { rev: 0, savedAt: "2026-12-25", content: DEFAULTS };
  return { rev: row.rev, savedAt: row.saved_at, content };
}

const PAGE_HEADERS = {
  ...BASE_HEADERS,
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "public, max-age=0, must-revalidate",
  "Content-Security-Policy": "frame-ancestors 'none'",
};
const template = async (env, url) => (await env.ASSETS.fetch(new URL("/", url))).text();

/** A page the admin made, a static file, or the 404 page. */
async function page(request, env, url) {
  let stored;
  try {
    stored = await latest(env);
  } catch (err) {
    console.error("content store unavailable, serving the built files", err);
    return env.ASSETS.fetch(request);
  }
  const path = url.pathname.slice(1);
  const found = stored.content.pages.find((p) => p.slug === path && !p.hidden);
  if (found) return renderPage(await template(env, url), found, stored, PAGE_HEADERS, isLink);
  if (path.endsWith("/") && stored.content.pages.some((p) => p.slug && `${p.slug}/` === path && !p.hidden)) {
    return new Response(null, { status: 301, headers: { ...BASE_HEADERS, Location: `/${path.slice(0, -1)}${url.search}` } });
  }
  const asset = await env.ASSETS.fetch(request);
  if (asset.status !== 404 || !asset.headers.get("Content-Type")?.startsWith("text/html")) return asset;
  return renderNotFound(asset, stored);
}

async function theme(env) {
  const stored = await latest(env);
  return new Response(renderTheme(stored.content), {
    headers: { ...BASE_HEADERS, "Content-Type": "text/css; charset=utf-8", "Cache-Control": "public, max-age=0, must-revalidate" },
  });
}

async function sitemap(env) {
  const stored = await latest(env);
  return new Response(renderSitemap(stored), {
    headers: { ...BASE_HEADERS, "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=0, must-revalidate" },
  });
}

async function media(request, env, ctx, name) {
  const cached = await caches.default.match(request);
  if (cached) return cached;
  const photo = await getPhoto(env, name);
  if (!photo || !photo.published) return new Response("Not found", { status: 404, headers: BASE_HEADERS });
  const response = new Response(photo.data, {
    headers: {
      ...BASE_HEADERS,
      "Content-Type": photo.type,
      "Cache-Control": "public, max-age=31536000, immutable",
      "Content-Security-Policy": "default-src 'none'",
    },
  });
  if (request.method === "GET") ctx.waitUntil(caches.default.put(request, response.clone()));
  return response;
}

/* ---------- photo storage: the only two functions to change to move photos to R2 ---------- */

async function putPhoto(env, name, type, data) {
  await env.DB.prepare("INSERT INTO photos (name, type, data, created_at) VALUES (?, ?, ?, ?)")
    .bind(name, type, data, new Date().toISOString()).run();
}

async function getPhoto(env, name) {
  const row = await env.DB.prepare("SELECT type, data, published FROM photos WHERE name = ?").bind(name).first();
  return row && { type: row.type, published: row.published === 1, data: new Uint8Array(row.data) };
}

/* ---------- admin ---------- */

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...ADMIN_HEADERS, "Content-Type": "application/json; charset=utf-8", ...headers },
  });
const cookie = (name, value, maxAge) =>
  `${name}=${value}; Path=/admin; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;

async function admin(request, env, url) {
  if (/^\/admin\/(preview(-theme\.css)?$|media\/)/.test(url.pathname)) return preview(request, env, url);
  if (!url.pathname.startsWith("/admin/api/")) {
    const page = url.pathname === "/admin" ? "/admin/" : url.pathname;
    const asset = await env.ASSETS.fetch(new URL(page, url));
    const headers = new Headers(asset.headers);
    for (const [k, v] of Object.entries(ADMIN_HEADERS)) headers.set(k, v);
    return new Response(asset.body, { status: asset.status, headers });
  }

  const route = `${request.method} ${url.pathname.slice("/admin/api/".length)}`;
  // Other sites cannot send this header without a CORS preflight, which is never granted.
  if (request.method !== "GET" && request.headers.get("X-Dcruz-Admin") !== "1") {
    return json({ error: "Bad request." }, 403);
  }
  if (route === "POST login") return login(request, env);
  if (route === "POST logout") return json({ ok: true }, 200, { "Set-Cookie": cookie("dcruz_session", "", 0) });

  const email = await currentAdmin(request, env);
  if (route === "GET state") {
    if (email) return json({ email, defaults: DEFAULTS, ...(await working(env)) });
    if (!isConfigured(env)) return json({ configured: false });
    const nonce = crypto.randomUUID();
    return json({ configured: true, clientId: env.GOOGLE_CLIENT_ID.trim(), nonce }, 200, {
      "Set-Cookie": cookie("dcruz_nonce", nonce, 3600),
    });
  }
  if (!email) return json({ error: "Please sign in again." }, 401);
  if (route === "PUT draft") return saveDraft(request, env, email);
  if (route === "POST publish") return publish(request, env, email);
  if (route === "POST discard") return discard(request, env);
  if (route === "POST photos") return uploadPhoto(request, env, url);
  return json({ error: "Not found." }, 404);
}

async function login(request, env) {
  if (!isConfigured(env)) return json({ error: "Sign-in has not been set up yet." }, 503);
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  if (!(await allowAttempt(env.DB, ip))) {
    return json({ error: "Too many sign-in attempts. Try again in 15 minutes." }, 429, { "Retry-After": "900" });
  }
  let email;
  try {
    const { credential } = await request.json();
    email = await verifyIdToken(credential, env.GOOGLE_CLIENT_ID.trim(), request);
  } catch (err) {
    console.warn("sign-in rejected:", err.message);
    return json({ error: "Google sign-in could not be verified. Reload the page and try again." }, 401);
  }
  if (!isAllowed(env, email)) return json({ error: "That Google account is not allowed to edit this site." }, 403);
  await clearAttempts(env.DB, ip);
  const response = json({ ok: true });
  response.headers.append("Set-Cookie", cookie("dcruz_session", await createSession(env.DB, email, SESSION_SECONDS), SESSION_SECONDS));
  response.headers.append("Set-Cookie", cookie("dcruz_nonce", "", 0));
  return response;
}

/* ---------- draft, preview, publish ---------- */

/** What the editor works on: the draft if there is one, else the published content. */
async function working(env) {
  const draft = await env.DB.prepare("SELECT version, json FROM draft WHERE id = 1").first();
  const content = draft.json ? JSON.parse(draft.json) : (await latest(env)).content;
  return { version: draft.version, hasDraft: Boolean(draft.json), content };
}

const conflict = () =>
  json({ error: "This site was changed in another tab or by someone else. Reload to get the latest version." }, 409);

async function saveDraft(request, env, email) {
  const text = await request.text();
  if (text.length > MAX_CONTENT_BYTES) return json({ error: "That is too much text to save." }, 413);
  let version, content;
  try {
    ({ version, content } = JSON.parse(text));
    draftForPreview(content); // half-finished is fine, but it has to be something the editor can reopen
  } catch {
    return json({ error: "Bad request." }, 400);
  }
  const saved = await env.DB.prepare(
    "UPDATE draft SET version = version + 1, json = ?, saved_at = ?, saved_by = ? WHERE version = ?",
  ).bind(JSON.stringify(content), new Date().toISOString(), email, Number(version)).run();
  return saved.meta.changes ? json({ version: version + 1 }) : conflict();
}

async function publish(request, env, email) {
  const { version } = await request.json().catch(() => ({}));
  const draft = await working(env);
  if (draft.version !== version) return conflict();
  if (!draft.hasDraft) return json({ error: "There is nothing to publish." }, 400);
  let content;
  try {
    content = cleanContent(draft.content);
  } catch (err) {
    if (err instanceof InvalidContent) return json({ error: err.message }, 400);
    throw err;
  }
  const text = JSON.stringify(content);
  const photos = [...text.matchAll(/"\/media\/([^"]+)"/g)].map((m) => m[1]);
  // One transaction; each step only applies if the draft is still the version just checked.
  const current = "(SELECT version FROM draft WHERE id = 1)";
  const [inserted] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO content (rev, json, saved_at, saved_by)
       SELECT (SELECT MAX(rev) FROM content) + 1, ?, ?, ? WHERE ${current} = ?`,
    ).bind(text, new Date().toISOString(), email, version),
    env.DB.prepare(`UPDATE photos SET published = 1 WHERE name IN (SELECT value FROM json_each(?)) AND ${current} = ?`)
      .bind(JSON.stringify(photos), version),
    env.DB.prepare("UPDATE draft SET version = version + 1, json = NULL WHERE version = ?").bind(version),
    env.DB.prepare("DELETE FROM content WHERE rev <= (SELECT MAX(rev) FROM content) - ?").bind(REVISIONS_KEPT),
  ]);
  return inserted.meta.changes ? json({ version: version + 1 }) : conflict();
}

async function discard(request, env) {
  const { version } = await request.json().catch(() => ({}));
  const done = await env.DB.prepare("UPDATE draft SET version = version + 1, json = NULL WHERE version = ?")
    .bind(Number(version)).run();
  return done.meta.changes ? json(await working(env)) : conflict();
}

/** The public page rendered from the draft, plus its colours and unpublished photos. Admins only. */
async function preview(request, env, url) {
  const headers = { ...BASE_HEADERS, "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };
  if (!(await currentAdmin(request, env))) return new Response("Please sign in at /admin.", { status: 401, headers });
  if (url.pathname.startsWith("/admin/media/")) {
    const photo = await getPhoto(env, url.pathname.slice("/admin/media/".length));
    if (!photo) return new Response("Not found", { status: 404, headers });
    return new Response(photo.data, {
      headers: { ...headers, "Content-Type": photo.type, "Cache-Control": "private, max-age=3600", "Content-Security-Policy": "default-src 'none'" },
    });
  }
  const content = draftForPreview((await working(env)).content);
  if (url.pathname.endsWith(".css")) {
    return new Response(renderPreviewTheme(content), { headers: { ...headers, "Content-Type": "text/css; charset=utf-8" } });
  }
  const wanted = content.pages.find((p) => p.id === url.searchParams.get("page")) || content.pages[0];
  return renderPreview(await template(env, url), wanted, content, {
    ...headers,
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": "frame-ancestors 'self'",
  }, isLink);
}

function sniffFile(b) {
  const ascii = (from, to) => String.fromCharCode(...b.subarray(from, to));
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return ["image/webp", "webp"];
  if (b[0] === 0x89 && ascii(1, 4) === "PNG") return ["image/png", "png"];
  if (ascii(0, 4) === "wOF2") return ["font/woff2", "woff2"];
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return ["image/jpeg", "jpg"];
  return null;
}

async function uploadPhoto(request, env, url) {
  const tooBig = () => json({ error: "That file is too large." }, 413);
  if (Number(request.headers.get("Content-Length")) > MAX_PHOTO_BYTES) return tooBig();
  const data = await request.arrayBuffer();
  if (data.byteLength > MAX_PHOTO_BYTES) return tooBig();
  const kind = sniffFile(new Uint8Array(data));
  if (!kind) return json({ error: "Use a JPEG, PNG or WebP photo, or a .woff2 font." }, 415);
  const name = `${crypto.randomUUID()}.${kind[1]}`;
  if (kind[1] === "woff2") {
    await putPhoto(env, name, kind[0], data);
    return json({ src: `/media/${name}` }, 201);
  }
  const [width, height] = ["w", "h"].map((k) => Number(url.searchParams.get(k)));
  if (![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 6000)) return json({ error: "Bad request." }, 400);
  await putPhoto(env, name, kind[0], data);
  return json({ src: `/media/${name}`, width, height }, 201);
}
