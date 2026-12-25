// dcruzguitars.com — public page rendered from stored content, plus the /admin editor.
import { renderHome, renderSitemap, renderTheme } from "./render.js";
import { cleanContent, InvalidContent } from "./content.js";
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
    "frame-src https://accounts.google.com/gsi/",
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
      if (path === "/") return await home(env, url);
      if (path === "/theme.css") return await theme(env);
      if (path === "/sitemap.xml") return await sitemap(env, url);
      if (path.startsWith("/media/")) return await media(request, env, ctx, path.slice(7));
    } catch (err) {
      console.error(path, err);
      return new Response("Something went wrong. Please try again.", { status: 500, headers: BASE_HEADERS });
    }
    return env.ASSETS.fetch(request);
  },
};

/* ---------- public pages ---------- */

async function latest(env) {
  const row = await env.DB.prepare("SELECT rev, json, saved_at FROM content ORDER BY rev DESC LIMIT 1").first();
  return row && { rev: row.rev, savedAt: row.saved_at, content: JSON.parse(row.json) };
}

async function home(env, url) {
  const template = await env.ASSETS.fetch(new URL("/", url));
  const headers = {
    ...BASE_HEADERS,
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "public, max-age=0, must-revalidate",
    "Content-Security-Policy": "frame-ancestors 'none'",
  };
  const html = await template.text();
  let stored = null;
  try {
    stored = await latest(env);
  } catch (err) {
    console.error("content store unavailable, serving the built page", err);
  }
  if (!stored) return new Response(html, { headers });
  return renderHome(html, stored, headers);
}

async function theme(env) {
  const stored = await latest(env);
  return new Response(stored ? renderTheme(stored.content) : "", {
    headers: { ...BASE_HEADERS, "Content-Type": "text/css; charset=utf-8", "Cache-Control": "public, max-age=0, must-revalidate" },
  });
}

async function sitemap(env, url) {
  const stored = await latest(env);
  if (!stored) return env.ASSETS.fetch(new URL("/sitemap.xml", url));
  return new Response(renderSitemap(stored), {
    headers: { ...BASE_HEADERS, "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=0, must-revalidate" },
  });
}

async function media(request, env, ctx, name) {
  const cached = await caches.default.match(request);
  if (cached) return cached;
  const photo = await getPhoto(env, name);
  if (!photo) return new Response("Not found", { status: 404, headers: BASE_HEADERS });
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
  const row = await env.DB.prepare("SELECT type, data FROM photos WHERE name = ?").bind(name).first();
  return row && { type: row.type, data: new Uint8Array(row.data) };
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
    if (email) return json({ email, ...(await latest(env)) });
    if (!isConfigured(env)) return json({ configured: false });
    const nonce = crypto.randomUUID();
    return json({ configured: true, clientId: env.GOOGLE_CLIENT_ID.trim(), nonce }, 200, {
      "Set-Cookie": cookie("dcruz_nonce", nonce, 3600),
    });
  }
  if (!email) return json({ error: "Please sign in again." }, 401);
  if (route === "PUT content") return saveContent(request, env, email);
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

async function saveContent(request, env, email) {
  const text = await request.text();
  if (text.length > MAX_CONTENT_BYTES) return json({ error: "That is too much text to save." }, 413);
  let rev, content;
  try {
    const body = JSON.parse(text);
    rev = body.rev;
    content = cleanContent(body.content);
  } catch (err) {
    if (err instanceof InvalidContent) return json({ error: err.message }, 400);
    return json({ error: "Bad request." }, 400);
  }
  // Each save is a new row. It only goes in if nobody saved since this editor loaded.
  const saved = await env.DB.prepare(
    `INSERT INTO content (rev, json, saved_at, saved_by)
     SELECT ?1 + 1, ?2, ?3, ?4 WHERE (SELECT MAX(rev) FROM content) = ?1`,
  ).bind(Number.isInteger(rev) ? rev : -1, JSON.stringify(content), new Date().toISOString(), email).run();
  if (!saved.meta.changes) {
    return json({ error: "Someone else saved changes since you opened this page. Reload to get them, then redo your edit." }, 409);
  }
  await env.DB.prepare("DELETE FROM content WHERE rev <= ?").bind(rev + 1 - REVISIONS_KEPT).run();
  return json({ rev: rev + 1, content });
}

function sniffImage(b) {
  const ascii = (from, to) => String.fromCharCode(...b.subarray(from, to));
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return ["image/webp", "webp"];
  if (b[0] === 0x89 && ascii(1, 4) === "PNG") return ["image/png", "png"];
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return ["image/jpeg", "jpg"];
  return null;
}

async function uploadPhoto(request, env, url) {
  const tooBig = () => json({ error: "That photo is too large." }, 413);
  if (Number(request.headers.get("Content-Length")) > MAX_PHOTO_BYTES) return tooBig();
  const data = await request.arrayBuffer();
  if (data.byteLength > MAX_PHOTO_BYTES) return tooBig();
  const kind = sniffImage(new Uint8Array(data));
  if (!kind) return json({ error: "Use a JPEG, PNG or WebP photo." }, 415);
  const [width, height] = ["w", "h"].map((k) => Number(url.searchParams.get(k)));
  if (![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 6000)) return json({ error: "Bad request." }, 400);
  const name = `${crypto.randomUUID()}.${kind[1]}`;
  await putPhoto(env, name, kind[0], data);
  return json({ src: `/media/${name}`, width, height }, 201);
}
