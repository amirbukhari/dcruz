// End-to-end test of the Worker under `wrangler dev`, with a throwaway local database.
// Run: node --test tests/admin.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = await new Promise((resolve) => {
  const probe = createServer().listen(0, "127.0.0.1", () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});
const BASE = `http://localhost:${PORT}`;
const ADMIN = "admin@example.com";
const CLIENT_ID = "test-client.apps.googleusercontent.com";
const RSA = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };
const b64 = (data) => Buffer.from(data).toString("base64url");

const dir = mkdtempSync(join(tmpdir(), "dcruz-test-"));
let server, googleKeys, otherKeys;

async function startServer(vars) {
  const envFile = join(dir, "test.env");
  writeFileSync(envFile, Object.entries(vars).map(([k, v]) => `${k}='${v}'`).join("\n"));
  const child = spawn("npx", ["wrangler", "dev", "tests/worker.js", "--port", String(PORT), "--inspector-port", "0", "--persist-to", dir, "--env-file", envFile],
    { stdio: ["ignore", "pipe", "pipe"], detached: true });
  let log = "";
  child.stdout.on("data", (d) => { log += d; });
  child.stderr.on("data", (d) => { log += d; });
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) break;
    try { if ((await fetch(BASE + "/robots.txt")).ok) return child; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("wrangler dev did not start:\n" + log);
}
async function stopServer() {
  if (!server) return;
  const gone = new Promise((r) => server.once("exit", r));
  process.kill(-server.pid, "SIGTERM");
  await gone;
  server = null;
}

before(async () => {
  execFileSync("npx", ["wrangler", "d1", "migrations", "apply", "dcruzguitars", "--local", "--persist-to", dir], { stdio: "pipe" });
  googleKeys = await crypto.subtle.generateKey(RSA, true, ["sign", "verify"]);
  otherKeys = await crypto.subtle.generateKey(RSA, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", googleKeys.publicKey);
  server = await startServer({
    GOOGLE_CLIENT_ID: CLIENT_ID,
    ADMIN_EMAILS: `someone@example.com, ${ADMIN}`,
    TEST_JWKS: JSON.stringify({ keys: [{ ...jwk, kid: "k1" }] }),
  });
});
after(async () => {
  await stopServer();
  rmSync(dir, { recursive: true, force: true });
});

const get = (path, headers) => fetch(BASE + path, { headers, redirect: "manual" });
const page = async () => (await get("/")).text();
let ipCount = 0;

/** A browser-like client: keeps cookies, sends the header the editor sends. */
function client(ip = `10.0.0.${++ipCount}`) {
  const jar = new Map();
  const call = async (method, path, body, headers = {}) => {
    const response = await fetch(`${BASE}/admin/api/${path}`, {
      method, body,
      headers: { "X-Dcruz-Admin": "1", "CF-Connecting-IP": ip, Cookie: [...jar].map((c) => c.join("=")).join("; "), ...headers },
    });
    for (const line of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(line);
      if (value) jar.set(name, value); else jar.delete(name);
    }
    return { status: response.status, cookies: response.headers.getSetCookie(), data: await response.json() };
  };
  return { jar, call };
}

async function idToken(claims, { key = googleKeys.privateKey, header = {} } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const body = [
    { alg: "RS256", kid: "k1", typ: "JWT", ...header },
    { iss: "https://accounts.google.com", aud: CLIENT_ID, email: ADMIN, email_verified: true, iat: now, exp: now + 3600, ...claims },
  ].map((part) => b64(JSON.stringify(part))).join(".");
  return `${body}.${b64(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, Buffer.from(body)))}`;
}

async function attempt(claims, options) {
  const c = client(options?.ip);
  const { data } = await c.call("GET", "state");
  const credential = await idToken({ nonce: data.nonce, ...claims }, options);
  return { ...c, result: await c.call("POST", "login", JSON.stringify({ credential })) };
}

test("seeded page matches the live content, without the demo items", async () => {
  const html = await page();
  for (const text of ["Custom electrics, <em>ready to play</em>.", "Supro Americana 1582 VJB", "hello@dcruzguitars.com"]) assert.ok(html.includes(text), text);
  for (const text of ["Marc L.", "50% deposit", "instagram", 'id="words"']) assert.ok(!html.includes(text), text);
  assert.ok(html.includes("/theme.css?v=1"), "rendered by the Worker");
  const data = JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)[1]);
  assert.equal(data.makesOffer.length, 7);
  assert.equal(data.priceRange, "CA$250–CA$1,900");
});

test("/admin serves the sign-in page to a browser navigation", async () => {
  for (const path of ["/admin", "/admin/"]) {
    const response = await get(path, { "Sec-Fetch-Mode": "navigate", Accept: "text/html" });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Sign in to edit the site/);
    assert.match(response.headers.get("Content-Security-Policy"), /frame-ancestors 'none'/);
  }
});

test("missing pages still get the 404 page", async () => {
  assert.equal((await get("/nope", { "Sec-Fetch-Mode": "navigate" })).status, 404);
});

test("bad Google tokens are rejected", async () => {
  const past = Math.floor(Date.now() / 1000) - 3600;
  const cases = {
    "wrong audience": [{ aud: "another-app" }],
    "wrong issuer": [{ iss: "https://evil.example" }],
    expired: [{ exp: past }],
    "unverified email": [{ email_verified: false }],
    "wrong nonce": [{ nonce: "replayed" }],
    "wrong key": [{}, { key: otherKeys.privateKey }],
    "alg none": [{}, { header: { alg: "none" } }],
    "unknown key id": [{}, { header: { kid: "k2" } }],
  };
  for (const [name, args] of Object.entries(cases)) {
    const { result, jar } = await attempt(...args);
    assert.equal(result.status, 401, name);
    assert.ok(!jar.has("dcruz_session"), name);
  }
});

test("a Google account that is not on the list is refused", async () => {
  const { result, jar } = await attempt({ email: "stranger@example.com" });
  assert.equal(result.status, 403);
  assert.ok(!jar.has("dcruz_session"));
});

test("nothing can be changed without a valid session", async () => {
  const c = client();
  assert.equal((await c.call("PUT", "content", "{}")).status, 401);
  assert.equal((await c.call("POST", "photos?w=1&h=1", "x")).status, 401);
  const forged = `${b64(JSON.stringify({ email: ADMIN, exp: 9999999999 }))}.${b64("x".repeat(32))}`;
  c.jar.set("dcruz_session", forged);
  assert.equal((await c.call("PUT", "content", "{}")).status, 401);
  assert.equal((await c.call("PUT", "content", "{}", { "X-Dcruz-Admin": "" })).status, 403);
});

test("an admin signs in, edits show on the public page, and a photo uploads", async () => {
  const { call, result } = await attempt({ email: ADMIN.toUpperCase() });
  assert.equal(result.status, 200);
  const session = result.cookies.find((c) => c.startsWith("dcruz_session="));
  for (const flag of ["HttpOnly", "Secure", "SameSite=Strict"]) assert.ok(session.includes(flag), flag);

  const { data: state } = await call("GET", "state");
  assert.equal(state.email, ADMIN);
  const content = structuredClone(state.content);

  const bytes = readFileSync("assets/guitar-red.webp");
  const upload = await call("POST", "photos?w=337&h=966", bytes);
  assert.equal(upload.status, 201);
  const served = await get(upload.data.src);
  assert.equal(served.headers.get("Content-Type"), "image/webp");
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), bytes);
  assert.equal((await call("POST", "photos?w=1&h=1", "<svg onload=alert(1)>")).status, 415);
  assert.equal((await call("POST", "photos?w=1&h=1", Buffer.alloc(1_900_001))).status, 413);

  content.hero.title = "New *headline* <script>alert(1)</script>";
  content.testimonials = [{ quote: "Plays great", name: "Real Person" }];
  content.ordering = "Six weeks & a deposit";
  content.social = [{ label: "Instagram", url: "https://instagram.com/example" }];
  content.contact.email = "phil@example.com";
  content.pricing.partscasterFrom = 300;
  content.guitars[0] = { ...content.guitars[0], photo: upload.data, hero: null, price: 2000 };
  content.guitars[3].hidden = true;
  const saved = await call("PUT", "content", JSON.stringify({ rev: state.rev, content }));
  assert.equal(saved.status, 200, saved.data.error);

  const html = await page();
  for (const text of [
    "New <em>headline</em> &#60;script&#62;", "“Plays great”", "— Real Person", "Six weeks &#38; a deposit",
    'href="https://instagram.com/example"', "mailto:phil@example.com?subject", "from CA$300", upload.data.src, "CA$2,000", 'aria-hidden="true">06</span>',
  ]) assert.ok(html.includes(text), text);
  assert.ok(!html.includes('id="g-squier"'), "hidden guitar is gone");
  assert.ok((await (await get("/sitemap.xml")).text()).includes(upload.data.src));
  assert.match(await (await get("/theme.css")).text(), /#g-001/);

  // stale editor, then bad values
  assert.equal((await call("PUT", "content", JSON.stringify({ rev: state.rev, content }))).status, 409);
  const reject = async (change) => {
    const bad = structuredClone(content);
    change(bad);
    assert.equal((await call("PUT", "content", JSON.stringify({ rev: saved.data.rev, content: bad }))).status, 400);
  };
  await reject((c) => { c.social[0].url = "javascript:alert(1)"; });
  await reject((c) => { c.guitars[0].photo.src = "https://elsewhere.example/x.png"; });
  await reject((c) => { c.guitars[0].glow = "red;}body{display:none"; });
  await reject((c) => { c.guitars.forEach((g) => { g.hidden = true; }); });

  await call("POST", "logout");
  assert.equal((await call("PUT", "content", "{}")).status, 401);
});

test("repeated failed sign-ins are rate limited", async () => {
  const statuses = [];
  for (let i = 0; i < 11; i++) statuses.push((await attempt({ aud: "x" }, { ip: "203.0.113.9" })).result.status);
  assert.deepEqual(statuses, [...Array(10).fill(401), 429]);
});

test("every sign-in is refused until both settings exist", async () => {
  await stopServer();
  server = await startServer({ GOOGLE_CLIENT_ID: CLIENT_ID, ADMIN_EMAILS: "", TEST_JWKS: "{}" });
  const c = client();
  assert.deepEqual((await c.call("GET", "state")).data, { configured: false });
  assert.equal((await c.call("POST", "login", JSON.stringify({ credential: await idToken({}) }))).status, 503);
});
