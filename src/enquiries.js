// The contact form: every message is stored first, then emailed. /admin lists them all.
import { allowAttempt } from "./auth.js";
import { Problem } from "./versions.js";

const PER_WINDOW = 5; // messages per visitor in 15 minutes
const PAGE_SIZE = 30;
const MAX_BODY = 10_000;
const LIMITS = { name: 120, email: 200, message: 800 };
const FROM = { email: "website@dcruzguitars.com", name: "D’Cruz Guitars website" }; // also in wrangler.jsonc

const line = (value) => String(value ?? "").replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").trim();
const answer = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers },
});

/** POST /api/enquiry with { name, email, message, website }. `website` is hidden from people. */
export async function receiveEnquiry(request, env, ctx) {
  if (request.method !== "POST") return answer({ error: "Method not allowed." }, 405, { Allow: "POST" });
  // Other sites cannot send this type without a CORS preflight, which is never granted.
  if (!request.headers.get("Content-Type")?.startsWith("application/json")) return answer({ error: "Bad request." }, 415);
  if (Number(request.headers.get("Content-Length")) > MAX_BODY) return answer({ error: "That message is too long." }, 413);
  const text = await request.text();
  if (text.length > MAX_BODY) return answer({ error: "That message is too long." }, 413);
  let body;
  try { body = JSON.parse(text); } catch { /* handled below */ }
  if (!body || typeof body !== "object") return answer({ error: "Bad request." }, 400);

  const name = line(body.name);
  const email = line(body.email);
  const message = String(body.message ?? "").replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\n\t]/gu, "").trim();
  if (!name || name.length > LIMITS.name) return answer({ error: "Please check your name." }, 400);
  if (!/^[^\s@<>,;:"()[\]\\]+@[^\s@<>,;:"()[\]\\]+\.[^\s@<>,;:"()[\]\\]+$/.test(email) || email.length > LIMITS.email) return answer({ error: "Please check your email address." }, 400);
  if (!message || message.length > LIMITS.message) return answer({ error: `Please write a message of up to ${LIMITS.message} characters.` }, 400);

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  if (!(await allowAttempt(env.DB, ip, "enquiry ", PER_WINDOW))) {
    return answer({ error: "You have sent several messages already. Please wait 15 minutes." }, 429, { "Retry-After": "900" });
  }
  // Kept rather than dropped: a browser's autofill can fill in the hidden field for a real person.
  const spam = Boolean(line(body.website));
  const id = await env.DB.prepare("INSERT INTO enquiries (created_at, name, email, message, mail) VALUES (?, ?, ?, ?, ?) RETURNING id")
    .bind(new Date().toISOString(), name, email, message, spam ? "spam" : "waiting").first("id");
  if (!spam) ctx.waitUntil(sendEnquiry(env, id)); // it is safe already, so the visitor need not wait
  return answer({ ok: true }, 201);
}

/** Emails one stored enquiry and records how that went. */
async function sendEnquiry(env, id) {
  const e = await env.DB.prepare("SELECT * FROM enquiries WHERE id = ?").bind(id).first();
  if (!e) throw new Problem("That enquiry was not found.", 404);
  let mail = "sent", info;
  try {
    if (!env.ENQUIRY_EMAIL) throw new Error("ENQUIRY_EMAIL is not set");
    const model = /^Hi — I’m interested in the (.+?)\.(\s|$)/.exec(e.message)?.[1];
    const result = await env.EMAIL.send({
      to: env.ENQUIRY_EMAIL.trim(), from: FROM, replyTo: { email: e.email, name: e.name },
      subject: line(`Enquiry from ${e.name}${model ? `: ${model}` : ""}`).slice(0, 200),
      text: `${e.message}\n\n— ${e.name}\n${e.email}\n\nReply to this email to answer ${e.name}.\nSent from the form on dcruzguitars.com. A copy is under Enquiries at https://dcruzguitars.com/admin`,
    });
    info = result?.messageId ?? "";
  } catch (err) {
    console.error("enquiry", id, "could not be emailed:", err.code, err.message);
    mail = "failed";
    info = [err.code, err.message].filter(Boolean).join(": ").slice(0, 300);
  }
  await env.DB.prepare("UPDATE enquiries SET mail = ?, mail_at = ?, mail_info = ? WHERE id = ?").bind(mail, new Date().toISOString(), info, id).run();
  return mail;
}

/* ---------- /admin ---------- */

export const countNew = (env) => env.DB.prepare("SELECT COUNT(*) AS n FROM enquiries WHERE seen = 0 AND mail != 'spam'").first("n");

export async function listEnquiries(env, before) {
  const { results } = await env.DB.prepare("SELECT * FROM enquiries WHERE id < ? ORDER BY id DESC LIMIT ?")
    .bind(before || Number.MAX_SAFE_INTEGER, PAGE_SIZE + 1).all();
  return { more: results.length > PAGE_SIZE, items: results.slice(0, PAGE_SIZE), unseen: await countNew(env) };
}

export async function markSeen(env, id) {
  await env.DB.prepare("UPDATE enquiries SET seen = 1 WHERE id = ?").bind(Number(id)).run();
  return { unseen: await countNew(env) };
}

export async function resendEnquiry(env, id) {
  if ((await sendEnquiry(env, Number(id))) !== "sent") throw new Problem("The email could not be sent. The message is still saved here, so you can reply from your own email.", 502);
  return { ok: true };
}
