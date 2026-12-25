// Google ID-token verification, the admin allowlist, signed sessions and login rate limiting.

const JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
const CLOCK_SKEW = 60;
const ATTEMPTS = 10;
const WINDOW_SECONDS = 15 * 60;

const encoder = new TextEncoder();
const now = () => Math.floor(Date.now() / 1000);

function fromBase64url(text) {
  return Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
}
function toBase64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const parsePart = (part) => JSON.parse(new TextDecoder().decode(fromBase64url(part)));

function readCookie(request, name) {
  for (const pair of (request.headers.get("Cookie") || "").split(";")) {
    const [key, ...value] = pair.trim().split("=");
    if (key === name) return value.join("=");
  }
  return "";
}

/* ---------- configuration ---------- */

const allowedEmails = (env) =>
  (env.ADMIN_EMAILS || "").split(/[\s,;]+/).map((e) => e.toLowerCase()).filter((e) => e.includes("@"));

export const isConfigured = (env) => Boolean((env.GOOGLE_CLIENT_ID || "").trim()) && allowedEmails(env).length > 0;
export const isAllowed = (env, email) => isConfigured(env) && allowedEmails(env).includes(email.toLowerCase());

/* ---------- Google ID token ---------- */

let keyCache = { keys: [], fetchedAt: 0, expires: 0 };

async function googleKey(kid) {
  const find = () => keyCache.keys.find((k) => k.kid === kid && k.kty === "RSA");
  const age = now() - keyCache.fetchedAt;
  // Refetch when stale, or for an unknown key id (Google rotates keys) at most once a minute.
  if (now() >= keyCache.expires || (!find() && age > 60)) {
    const response = await fetch(JWKS_URL);
    if (!response.ok) throw new Error(`Google keys unavailable (${response.status})`);
    const maxAge = Number(/max-age=(\d+)/.exec(response.headers.get("Cache-Control") || "")?.[1] || 300);
    keyCache = { keys: (await response.json()).keys, fetchedAt: now(), expires: now() + maxAge };
  }
  const jwk = find();
  if (!jwk) throw new Error("unknown signing key");
  return crypto.subtle.importKey(
    "jwk", { kty: "RSA", n: jwk.n, e: jwk.e }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"],
  );
}

/** Returns the verified email address, or throws. */
export async function verifyIdToken(token, clientId, request) {
  const parts = typeof token === "string" ? token.split(".") : [];
  if (parts.length !== 3) throw new Error("malformed token");
  const header = parsePart(parts[0]);
  if (header.alg !== "RS256") throw new Error("unexpected algorithm");
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5", await googleKey(header.kid), fromBase64url(parts[2]), encoder.encode(`${parts[0]}.${parts[1]}`),
  );
  if (!valid) throw new Error("bad signature");

  const claims = parsePart(parts[1]);
  if (claims.aud !== clientId) throw new Error("wrong audience");
  if (!ISSUERS.includes(claims.iss)) throw new Error("wrong issuer");
  if (!(Number(claims.exp) > now() - CLOCK_SKEW)) throw new Error("expired");
  if (claims.email_verified !== true || typeof claims.email !== "string") throw new Error("email not verified");
  // The nonce ties the token to this browser, so a token captured elsewhere can't be replayed here.
  const nonce = readCookie(request, "dcruz_nonce");
  if (!nonce || claims.nonce !== nonce) throw new Error("wrong nonce");
  return claims.email.toLowerCase();
}

/* ---------- session cookie: base64url(payload).hmac ---------- */

async function sessionKey(db) {
  const read = () => db.prepare("SELECT value FROM settings WHERE key = 'session_key'").first("value");
  let value = await read();
  if (!value) {
    // Generated on first sign-in and kept only in the private database.
    const fresh = toBase64url(crypto.getRandomValues(new Uint8Array(32)));
    await db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('session_key', ?)").bind(fresh).run();
    value = await read();
  }
  return crypto.subtle.importKey("raw", fromBase64url(value), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function createSession(db, email, seconds) {
  const payload = toBase64url(encoder.encode(JSON.stringify({ email, exp: now() + seconds })));
  return `${payload}.${toBase64url(await crypto.subtle.sign("HMAC", await sessionKey(db), encoder.encode(payload)))}`;
}

/** The signed-in admin's email, or null. The allowlist is re-checked on every request. */
export async function currentAdmin(request, env) {
  const [payload, signature] = readCookie(request, "dcruz_session").split(".");
  if (!payload || !signature || !isConfigured(env)) return null;
  try {
    const ok = await crypto.subtle.verify(
      "HMAC", await sessionKey(env.DB), fromBase64url(signature), encoder.encode(payload),
    );
    if (!ok) return null;
    const { email, exp } = parsePart(payload);
    return exp > now() && isAllowed(env, email) ? email : null;
  } catch {
    return null; // garbled cookie
  }
}

/* ---------- rate limit, for signing in and for the contact form ---------- */

export async function allowAttempt(db, ip, kind = "", limit = ATTEMPTS) {
  // An IPv6 customer controls a whole /64, so count that rather than single addresses.
  const who = kind + (ip.includes(":") ? ip.split(":").slice(0, 4).join(":") : ip);
  const window = Math.floor(now() / WINDOW_SECONDS);
  await db.prepare("DELETE FROM login_attempts WHERE window < ?").bind(window).run();
  const count = await db.prepare(
    `INSERT INTO login_attempts (ip, window, count) VALUES (?, ?, 1)
     ON CONFLICT (ip) DO UPDATE SET count = count + 1 RETURNING count`,
  ).bind(who, window).first("count");
  return count <= limit;
}

export async function clearAttempts(db, ip) {
  const who = ip.includes(":") ? ip.split(":").slice(0, 4).join(":") : ip;
  await db.prepare("DELETE FROM login_attempts WHERE ip = ?").bind(who).run();
}
