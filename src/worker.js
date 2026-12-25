// dcruzguitars.com — public page rendered from stored content, plus the /admin editor.
import DEFAULTS from "./default.json";
import { chat } from "./assistant.js";
import { countNew, listEnquiries, markSeen, receiveEnquiry, resendEnquiry } from "./enquiries.js";
import { draftForPreview, isLink } from "./content.js";
import { renderNotFound, renderPage, renderPreview, renderPreviewTheme, renderRobots, renderSitemap, renderTheme } from "./render.js";
import {
  allowAttempt, clearAttempts, createSession, currentAdmin, isAllowed, isConfigured, verifyIdToken,
} from "./auth.js";
import {
  compareWithLive, discardDraft, latest, listHistory, loadVersion, Problem, publishVersion, restoreVersion, working, writeDraft,
} from "./versions.js";

const MAX_PHOTO_BYTES = 1_900_000; // a D1 row holds at most 2 MB
const MAX_CONTENT_BYTES = 500_000;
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
      if (path === "/api/enquiry") return await receiveEnquiry(request, env, ctx);
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
      }
      if (path === "/theme.css") return await theme(env);
      if (path === "/robots.txt") return robots();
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

const robots = () => new Response(renderRobots(), {
  headers: { ...BASE_HEADERS, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=0, must-revalidate" },
});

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
    if (email) return json({ email, defaults: DEFAULTS, unseen: await countNew(env), ...(await working(env)) });
    if (!isConfigured(env)) return json({ configured: false });
    const nonce = crypto.randomUUID();
    return json({ configured: true, clientId: env.GOOGLE_CLIENT_ID.trim(), nonce }, 200, {
      "Set-Cookie": cookie("dcruz_nonce", nonce, 3600),
    });
  }
  if (!email) return json({ error: "Please sign in again." }, 401);
  if (route === "POST photos") return uploadPhoto(request, env, url);
  try {
    const answer = await content(route, request, env, url, email);
    return typeof answer === "function" ? stream(answer) : json(answer);
  } catch (err) {
    if (err instanceof Problem) return json({ error: err.message }, err.status);
    throw err;
  }
}

/** Sends what `work` reports while it is still going, as one line of JSON each. */
function stream(work) {
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const emit = (event) => writer.write(new TextEncoder().encode(JSON.stringify(event) + "\n"));
  work(emit).catch((err) => {
    if (!(err instanceof Problem)) console.error(err);
    return emit({ error: err instanceof Problem ? err.message : "Something went wrong on the site’s side. What was changed so far is in the draft." });
  }).catch(() => {}).finally(() => writer.close().catch(() => {}));
  return new Response(readable, { headers: { ...BASE_HEADERS, "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store, no-transform" } });
}

/** Everything that reads or changes the draft, the published versions, the history and the enquiries. */
async function content(route, request, env, url, email) {
  if (route === "GET history") return listHistory(env, url.searchParams.get("kind"), Number(url.searchParams.get("before")));
  if (route === "GET compare") return compareWithLive(env, url.searchParams.get("version") || "");
  if (route === "GET enquiries") return listEnquiries(env, Number(url.searchParams.get("before")));
  if (!["PUT draft", "POST publish", "POST discard", "POST restore", "POST assistant", "POST enquiries/seen", "POST enquiries/send"].includes(route)) throw new Problem("Not found.", 404);

  const text = await request.text();
  if (text.length > MAX_CONTENT_BYTES) throw new Problem("That is too much text to save.", 413);
  let body;
  try { body = JSON.parse(text); } catch { /* handled below */ }
  if (!body || typeof body !== "object") throw new Problem("Bad request.");
  const { version } = body;
  const name = body.name === undefined ? undefined : String(body.name);
  switch (route) {
    case "PUT draft": return { version: await writeDraft(env, { email, version, content: body.content }) };
    case "POST publish": await publishVersion(env, email, version, { name, note: body.note }); break;
    case "POST discard": await discardDraft(env, email, version); break;
    case "POST restore": await restoreVersion(env, email, version, String(name)); break;
    case "POST enquiries/seen": return markSeen(env, body.id);
    case "POST enquiries/send": return resendEnquiry(env, body.id);
    case "POST assistant": return chat(env, email, version, body);
  }
  return working(env);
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

/* ---------- preview and uploads ---------- */

/** The public page rendered from the draft or any other version, plus its colours and unpublished photos. Admins only. */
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
  const version = url.searchParams.get("version") || "draft";
  const stored = await loadVersion(env, version);
  if (!stored) return new Response("That version was not found.", { status: 404, headers });
  const content = draftForPreview(stored);
  if (url.pathname.endsWith(".css")) {
    return new Response(renderPreviewTheme(content), { headers: { ...headers, "Content-Type": "text/css; charset=utf-8" } });
  }
  const wanted = content.pages.find((p) => p.id === url.searchParams.get("page")) || content.pages[0];
  return renderPreview(await template(env, url), wanted, content, version, {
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
