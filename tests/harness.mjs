// Starts the Worker under `wrangler dev` with a throwaway local database and a stand-in for
// Google's keys and the AI model (tests/worker.js). Shared by the test files.
import { after } from "node:test";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = await new Promise((resolve) => {
  const probe = createServer().listen(0, "127.0.0.1", () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});
export const BASE = `http://localhost:${PORT}`;
export const ADMIN = "admin@example.com";
export const CLIENT_ID = "test-client.apps.googleusercontent.com";
const RSA = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };
export const b64 = (data) => Buffer.from(data).toString("base64url");

const dir = mkdtempSync(join(tmpdir(), "dcruz-test-"));
export let googleKeys, otherKeys;
let server;

export async function startServer(vars) {
  const envFile = join(dir, "test.env");
  writeFileSync(envFile, Object.entries(vars).map(([k, v]) => `${k}='${v}'`).join("\n"));
  const child = spawn("npx", ["wrangler", "dev", "tests/worker.js", "--port", String(PORT), "--inspector-port", "0", "--persist-to", dir, "--env-file", envFile, ...(process.env.REAL_AI ? [] : ["--local"])],
    { stdio: ["ignore", "pipe", "pipe"], detached: true });
  server = child;
  let log = "";
  child.stdout.on("data", (d) => { log += d; });
  child.stderr.on("data", (d) => { log += d; });
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) break;
    try { if ((await fetch(BASE + "/robots.txt")).ok) return child; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (child.exitCode === null) await stopServer();
  throw new Error("wrangler dev did not start:\n" + log);
}
export async function stopServer() {
  if (!server) return;
  const gone = new Promise((r) => server.once("exit", r));
  process.kill(-server.pid, "SIGTERM");
  await gone;
  server = null;
}

// Started on import rather than in a before() hook, so it is up before any hook of the test files.
execFileSync("npx", ["wrangler", "d1", "migrations", "apply", "dcruzguitars", "--local", "--persist-to", dir], { stdio: "pipe" });
googleKeys = await crypto.subtle.generateKey(RSA, true, ["sign", "verify"]);
otherKeys = await crypto.subtle.generateKey(RSA, true, ["sign", "verify"]);
const jwk = await crypto.subtle.exportKey("jwk", googleKeys.publicKey);
await startServer({
  ...(process.env.REAL_AI ? { REAL_AI: "1" } : {}),
  GOOGLE_CLIENT_ID: CLIENT_ID,
  ADMIN_EMAILS: `someone@example.com, ${ADMIN}`,
  ENQUIRY_EMAIL: "builder@example.com",
  TEST_JWKS: JSON.stringify({ keys: [{ ...jwk, kid: "k1" }] }),
});
after(async () => {
  await stopServer();
  rmSync(dir, { recursive: true, force: true });
});

export const get = (path, headers) => fetch(BASE + path, { headers, redirect: "manual" });
export const page = async () => (await get("/")).text();
let ipCount = 0;

/** A browser-like client: keeps cookies, sends the header the editor sends. */
export function client(ip = `10.0.0.${++ipCount}`) {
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
    // the Assistant answers with one line of JSON per step; the last one has the reply
    const events = (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
    return { status: response.status, cookies: response.headers.getSetCookie(), data: events.at(-1), events };
  };
  return { jar, call };
}

export async function idToken(claims, { key = googleKeys.privateKey, header = {} } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const body = [
    { alg: "RS256", kid: "k1", typ: "JWT", ...header },
    { iss: "https://accounts.google.com", aud: CLIENT_ID, email: ADMIN, email_verified: true, iat: now, exp: now + 3600, ...claims },
  ].map((part) => b64(JSON.stringify(part))).join(".");
  return `${body}.${b64(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, Buffer.from(body)))}`;
}

export async function attempt(claims, options) {
  const c = client(options?.ip);
  const { data } = await c.call("GET", "state");
  const credential = await idToken({ nonce: data.nonce, ...claims }, options);
  return { ...c, result: await c.call("POST", "login", JSON.stringify({ credential })) };
}
