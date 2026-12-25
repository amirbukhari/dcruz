// The contact form's endpoint: stored first, then emailed; limits; the Enquiries list in /admin.
// Run: node --test tests/enquiries.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { attempt, BASE, client, get } from "./harness.mjs";

let visitors = 0;
const post = async (body, { ip = `10.1.0.${++visitors}`, type = "application/json" } = {}) => {
  const response = await fetch(BASE + "/api/enquiry", { method: "POST", headers: { "Content-Type": type, "CF-Connecting-IP": ip }, body: typeof body === "string" ? body : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
};
const good = { name: "Ann Lee", email: "ann@example.com", message: "Hi — I’m interested in the D’Cruz Custom 001 (CA$1,900). Is it left-handed?\nThanks", website: "" };
const sent = async () => (await get("/__sent")).json();
const admin = async () => (await attempt({})).call;
const list = async (call) => (await call("GET", "enquiries")).data;
async function settled(call, mail) {
  for (let i = 0; i < 40; i++) {
    const { items } = await list(call);
    if (items[0]?.mail === mail) return items[0];
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`the newest enquiry never became ${mail}`);
}

test("a message is stored and emailed, with the visitor as reply-to", async () => {
  assert.deepEqual(await post(good), { status: 201, data: { ok: true } });
  const call = await admin();
  const row = await settled(call, "sent");
  assert.deepEqual([row.name, row.email, row.message, row.seen], [good.name, good.email, good.message, 0]);
  const mail = (await sent()).at(-1);
  assert.equal(mail.to, "builder@example.com");
  assert.equal(mail.from.email, "website@dcruzguitars.com");
  assert.deepEqual(mail.replyTo, { email: "ann@example.com", name: "Ann Lee" });
  assert.equal(mail.subject, "Enquiry from Ann Lee: D’Cruz Custom 001 (CA$1,900)");
  assert.ok(mail.text.startsWith(good.message));
  assert.equal((await call("GET", "state")).data.unseen, 1);
  assert.equal((await call("POST", "enquiries/seen", JSON.stringify({ id: row.id }))).data.unseen, 0);
});

test("when the email fails the message is kept, and can be sent again", async () => {
  assert.equal((await post({ ...good, message: "mail is down" })).status, 201, "the visitor is not bothered with it");
  const call = await admin();
  const row = await settled(call, "failed");
  assert.match(row.mail_info, /E_RECIPIENT_NOT_ALLOWED/);
  assert.equal((await call("POST", "enquiries/send", JSON.stringify({ id: row.id }))).status, 200);
  assert.equal((await settled(call, "sent")).id, row.id);
  assert.equal((await call("POST", "enquiries/send", JSON.stringify({ id: 9999 }))).status, 404);
});

test("the hidden field marks spam: kept, but not emailed", async () => {
  const before = (await sent()).length;
  assert.equal((await post({ ...good, name: "Bot", website: "http://spam.example" })).status, 201);
  const call = await admin();
  assert.equal((await settled(call, "spam")).name, "Bot");
  assert.equal((await sent()).length, before);
  assert.equal((await call("GET", "state")).data.unseen, 1, "only the real one that was not opened");
});

test("bad input is refused and not stored", async () => {
  const call = await admin();
  const before = (await list(call)).items.length;
  for (const [status, body, options] of [
    [400, { ...good, name: " " }], [400, { ...good, email: "nope" }], [400, { ...good, email: "a@b.co, c@d.co" }], [400, { ...good, message: "" }],
    [400, { ...good, message: "x".repeat(801) }], [400, "not json"], [413, { ...good, message: "x".repeat(20000) }], [415, good, { type: "text/plain" }],
  ]) assert.equal((await post(body, options)).status, status, JSON.stringify(body).slice(0, 80));
  assert.equal((await get("/api/enquiry")).status, 405);
  assert.equal((await list(call)).items.length, before);
});

test("line breaks in the name cannot reach the mail headers", async () => {
  await post({ ...good, name: "Ann\r\nBcc: all@example.com" });
  await settled(await admin(), "sent");
  assert.equal((await sent()).at(-1).replyTo.name, "Ann Bcc: all@example.com");
});

test("five messages in 15 minutes, then a pause, without locking anyone out of signing in", async () => {
  const ip = "10.9.9.9";
  for (let i = 0; i < 5; i++) assert.equal((await post(good, { ip })).status, 201);
  const refused = await post(good, { ip });
  assert.equal(refused.status, 429);
  assert.match(refused.data.error, /15 minutes/);
  assert.equal((await post(good)).status, 201, "others are not affected");
  assert.equal((await attempt({}, { ip })).result.status, 200);
});

test("only a signed-in admin can read or resend enquiries", async () => {
  const { call } = client();
  assert.equal((await call("GET", "enquiries")).status, 401);
  assert.equal((await call("POST", "enquiries/send", JSON.stringify({ id: 1 }))).status, 401);
  assert.equal((await call("POST", "enquiries/seen", JSON.stringify({ id: 1 }))).status, 401);
});
