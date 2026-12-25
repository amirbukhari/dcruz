// Edit history, publish history, old versions and the Assistant's tools, through the admin API.
// Run: node --test tests/history.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { plain } from "../admin/edit.js";
import { findReplace } from "../src/replace.js";
import { ADMIN, attempt, get, page } from "./harness.mjs";

/** A signed-in editor that keeps track of the draft version. */
async function editor() {
  const { call, jar, result } = await attempt({});
  assert.equal(result.status, 200);
  const { data } = await call("GET", "state");
  const me = {
    call, ...data,
    async send(method, path, body) {
      const response = await call(method, path, JSON.stringify({ version: me.version, ...body }));
      if (response.status === 200) Object.assign(me, response.data);
      return response;
    },
    async save(change) {
      const content = structuredClone(me.content);
      change(content);
      const response = await me.send("PUT", "draft", { content });
      assert.equal(response.status, 200, response.data.error);
      me.content = content;
      me.hasDraft = true;
    },
    history: async (kind, before = "") => (await call("GET", `history?kind=${kind}&before=${before}`)).data,
    preview: async (query, file = "preview") => {
      const response = await get(`/admin/${file}?${query}`, { Cookie: `dcruz_session=${jar.get("dcruz_session")}` });
      return { status: response.status, text: await response.text() };
    },
    ask: (text, files = []) => me.send("POST", "assistant", { messages: [{ role: "user", content: text }], files }),
  };
  return me;
}
const hero = (c) => c.pages[0].sections.find((s) => s.type === "hero");

test("every draft save is recorded with who, when and what; typing in one field is one entry", async () => {
  const me = await editor();
  assert.deepEqual((await me.history("edits")).items, []);
  const started = Date.now();
  for (const title of ["O", "One he", "One headline"]) await me.save((c) => { hero(c).title = title; });
  await me.save((c) => { c.contact.phone = "613 555 0199"; });
  await me.save((c) => { c.theme.accent = "#336699"; c.guitars[1].price = 750; });
  await me.save((c) => { const s = c.pages[0].sections; s.push(s.splice(1, 1)[0]); });
  await me.save((c) => { c.pages[0].sections.find((s) => s.id === "why").hidden = true; });

  const { items, more } = await me.history("edits");
  assert.equal(more, false);
  assert.deepEqual(items.map((e) => e.changes.map((c) => [c.label, c.what])), [
    [["Home page › Feature cards: " + plain(me.content.pages[0].sections.find((s) => s.id === "why").title), "changed"]],
    [["Home page › Section order", "moved"]],
    [["Brand › Accent", "changed"], [`Guitars › ${me.content.guitars[1].name} › Price (CA$)`, "changed"]],
    [["Contact › Phone", "changed"]],
    [["Home page › Hero: One headline › Headline", "changed"]],
  ]);
  assert.equal(items[4].changes[0].before, "Custom electrics, *ready to play*.");
  assert.equal(items[4].changes[0].after, "One headline");
  for (const e of items) {
    assert.equal(e.saved_by, ADMIN);
    assert.ok(Date.parse(e.saved_at) >= started - 1000);
    assert.ok(!("json" in e), "lists stay small");
  }
});

test("versions can be previewed, compared, restored and republished, and nothing is ever deleted", async () => {
  const me = await editor(); // continues with the draft from above
  const original = await page();
  const publish = async (note) => {
    const response = await me.send("POST", "publish", { note });
    assert.equal(response.status, 200, response.data.error);
  };
  await publish("  Blue & new  ");
  assert.equal(me.hasDraft, false);
  const blue = await page();
  assert.ok(blue.includes("One headline"));
  await me.save((c) => { hero(c).title = "Two headline"; c.theme.accent = "#aa3322"; });
  await publish();

  let { items } = await me.history("published");
  assert.deepEqual(items.map((v) => [v.name, v.live, v.original, v.note, v.saved_by === ADMIN]),
    [["p3", true, false, null, true], ["p2", false, false, "Blue & new", true], ["p1", false, true, null, false]]);
  assert.ok(items[0].changes.some((c) => c.label === "Brand › Accent" && c.before === "#336699" && c.after === "#aa3322"));

  // preview: the old page with its own colours, links that stay in that version, and the live site beside it
  const old = await me.preview("version=p2");
  assert.equal(old.status, 200);
  for (const text of ["One headline", "/admin/preview-theme.css?version=p2", 'data-section="top"']) assert.ok(old.text.includes(text), text);
  assert.match((await me.preview("version=p2", "preview-theme.css")).text, /#336699/);
  assert.match((await me.preview("version=live", "preview-theme.css")).text, /#aa3322/);
  assert.ok((await me.preview("version=live")).text.includes("Two headline"));
  assert.ok((await me.preview("version=p1")).text.includes("ready to play"), "the original site");
  const edits = (await me.history("edits")).items;
  assert.ok((await me.preview(`version=${edits.at(-1).name}`)).text.includes("One headline"));
  for (const bad of ["p99", "e999", "x", "p1;"]) assert.equal((await me.preview(`version=${bad}`)).status, 404, bad);
  assert.ok(!(await page()).includes("data-section"), "no editor marks on the public page");

  const { data: compared } = await me.call("GET", "compare?version=p2");
  assert.deepEqual(compared.changes.map((c) => [c.label, c.before, c.after]), [
    ["Brand › Accent", "#aa3322", "#336699"], ["Home page › Hero: One headline › Headline", "Two headline", "One headline"],
  ]);

  // restore: becomes the draft, the draft it replaces is kept, visitors see no change
  await me.save((c) => { hero(c).title = "Unfinished idea"; });
  const live = await page();
  assert.equal((await me.send("POST", "restore", { name: "p2" })).status, 200);
  assert.equal(me.hasDraft, true);
  assert.equal(hero(me.content).title, "One headline");
  assert.equal(await page(), live);
  let recorded = (await me.history("edits")).items;
  assert.deepEqual([recorded[0].kind, recorded[0].source], ["restore", "p2"]);
  assert.ok((await me.preview(`version=${recorded[1].name}`)).text.includes("Unfinished idea"));
  assert.equal((await me.send("POST", "restore", { name: "p77" })).status, 404);
  assert.equal((await me.send("POST", "restore", { name: "live" })).status, 404);

  // republish: visitors get the old version at once, as a new one on top
  assert.equal((await me.call("POST", "publish", JSON.stringify({ version: me.version - 1, name: "p2" }))).status, 409);
  assert.equal((await me.send("POST", "publish", { name: "p2" })).status, 200);
  assert.equal(me.hasDraft, false);
  assert.equal((await page()).replace(/theme\.css\?v=\d+/, ""), blue.replace(/theme\.css\?v=\d+/, ""));
  ({ items } = await me.history("published"));
  assert.deepEqual(items.map((v) => [v.name, v.live, v.source]), [["p4", true, "p2"], ["p3", false, null], ["p2", false, null], ["p1", false, null]]);
  assert.ok((await me.preview("version=p3")).text.includes("Two headline"));

  // the original works too, and so does discarding, which keeps the draft in the history
  assert.equal((await me.send("POST", "publish", { name: "p1" })).status, 200);
  assert.equal((await page()).replace(/theme\.css\?v=\d+/, ""), original.replace(/theme\.css\?v=\d+/, ""));
  await me.save((c) => { hero(c).title = "Thrown away"; });
  await me.send("POST", "discard");
  assert.equal(hero(me.content).title, "Custom electrics, *ready to play*.");
  recorded = (await me.history("edits")).items;
  assert.equal(recorded[0].kind, "discard");
  assert.ok((await me.preview(`version=${recorded[1].name}`)).text.includes("Thrown away"));
});

test("long histories come in pages and are never pruned", async () => {
  const me = await editor();
  for (let i = 0; i < 55; i++) assert.equal((await me.send("POST", "publish", { name: i % 2 ? "p2" : "p3" })).status, 200);
  const seen = [];
  for (let before = "", more = true; more;) {
    const data = await me.history("published", before);
    seen.push(...data.items.map((v) => v.id));
    ({ more } = data);
    before = seen.at(-1);
  }
  assert.deepEqual(seen, Array.from({ length: 60 }, (_, i) => 60 - i));
});

test("the Assistant sets a dropped picture as the logo, in the draft only", async () => {
  const me = await editor();
  const before = await page();
  const { data: photo } = await me.call("POST", "photos?w=337&h=966", readFileSync("assets/guitar-red.webp"));
  const files = [{ name: "my logo.webp", photo }];
  const { status, data } = await me.ask("Set this as the logo\n(Dropped with this message: file1)", files);
  assert.equal(status, 200, data.error);
  assert.deepEqual(data.content.theme.logo, photo);
  assert.deepEqual(data.changes.map((c) => c.label), ["Brand › Logo"]);
  assert.equal(data.hasDraft, true);
  assert.ok((await me.preview("")).text.includes(`class="brand-logo" src="/admin${photo.src}"`));
  assert.equal(await page(), before, "visitors see no change");
  const [entry] = (await me.history("edits")).items;
  assert.deepEqual([entry.kind, entry.saved_by, entry.changes[0].label], ["assistant", ADMIN, "Brand › Logo"]);
});

test("the Assistant's tools cover the site, check every value, and stop at the draft", async () => {
  const me = await editor();
  const run = async (...calls) => (await me.ask("TOOLS " + JSON.stringify(calls))).data;
  const tools = (await me.ask("what can you do")).data.reply;
  assert.ok(!/publish|discard|restore/.test(tools), tools);

  let done = await run(
    ["set_theme", { accent: "#112233" }], ["set_contact", { phone: "613 555 0100" }],
    ["set_seo", { page: "home", description: "Guitars from Belleville" }],
    ["add_page", { title: "Repairs", in_menu: true }],
    ["add_section", { page: "new-page", type: "contact" }],
    ["add_section", { page: "home", type: "text", position: 2, fields: { title: "Hello", body: "There" } }],
    ["edit_section", { page: "home", section: "why", fields: { title: "Because", hidden: "true" } }],
    ["edit_guitar", { guitar: "g-yellow", fields: { price: 725, featured: true } }],
    ["add_guitar", { fields: { name: "Blue One", price: 800 } }],
    ["read", { what: "contact" }],
  );
  assert.ok(!done.reply.includes("Error"), done.reply);
  assert.match(done.reply, /Still needed before publishing: Photo \(photo\)/);
  assert.match(done.reply, /613 555 0100/);
  const c = done.content;
  assert.equal(c.theme.accent, "#112233");
  assert.equal(c.pages[0].description, "Guitars from Belleville");
  assert.deepEqual([c.pages.at(-1).slug, c.site.menu.at(-1).link, c.pages.at(-1).sections.length], ["repairs", "/repairs", 2]);
  assert.equal(c.pages[0].sections[1].title, "Hello");
  assert.equal(c.pages[0].sections.find((s) => s.id === "why").hidden, true);
  assert.deepEqual(c.guitars.filter((g) => g.featured).map((g) => g.id), ["g-yellow"]);
  assert.equal(c.guitars.at(-1).name, "Blue One");

  const edits = (await me.history("edits")).items.length;
  const bad = await run(
    ["set_logo", { file: "file1" }], ["set_logo", { file: "https://elsewhere.example/x.png" }], ["set_theme", { accent: "red;}" }],
    ["set_theme", { logo: "file1" }], ["edit_section", { page: "home", section: "top", fields: { buttonLink: "javascript:alert(1)" } }],
    ["remove_page", { page: "home" }], ["edit_section", { page: "home", section: "nope" }], ["publish", {}], ["constructor", {}],
    ["edit_section", { page: "home", section: "top", fields: { title: "Half", nonsense: 1 } }],
  );
  assert.equal(bad.reply.split(" | ").length, 10);
  for (const part of bad.reply.split(" | ")) assert.match(part, /^Error, nothing changed/);
  assert.deepEqual(bad.changes, []);
  assert.deepEqual(bad.content, c);
  assert.equal((await me.history("edits")).items.length, edits, "no change, no entry");

  assert.deepEqual((await me.ask("write my essay")).data.changes, []);
  assert.equal((await me.ask("Set this as the logo file1", [{ name: "x", photo: { src: "https://evil.example/x.png", width: 1, height: 1 } }])).status, 400);
  assert.equal((await me.call("POST", "assistant", JSON.stringify({ version: me.version - 1, messages: [{ role: "user", content: "hi" }] }))).status, 409);
});

const HIS = "instead of ready to play. lets do , ready to JAM";

test("the Assistant does what Amir typed, shows it step by step, and keeps one history entry", async () => {
  const me = await editor();
  await me.save((c) => { hero(c).title = "Custom electrics, *ready to play*."; });
  const before = (await me.history("edits")).items.length;
  const { data, events } = await me.ask(HIS);
  assert.equal(hero(me.content).title, "Custom electrics, *ready to JAM*.");
  assert.equal(data.reply, "The headline now reads “Custom electrics, ready to JAM.”");
  assert.equal(events.length, 2, "the change arrives before the reply");
  assert.equal(events[0].reply, undefined);
  assert.equal(hero(events[0].content).title, "Custom electrics, *ready to JAM*.");
  assert.ok((await me.preview("")).text.includes("ready to JAM"));

  assert.equal((await me.ask("20 steps")).data.reply, "done after 20");
  const { items } = await me.history("edits");
  assert.equal(items.length, before + 2);
  assert.deepEqual(items[0].changes.map((c) => [c.label, c.after]), [["Contact › Location", "Town 19"]]);
  assert.ok((await me.preview("version=" + items[0].name)).text.includes("Town 19"));
});

test("the Assistant always answers with what changed or a question", async () => {
  const me = await editor();
  const circles = (await me.ask("go in circles")).data;
  assert.match(circles.reply, /Which words on the site should change.*\?$/);
  assert.equal((await me.ask("only claim it")).data.reply, "Which headline do you mean?");
  const half = (await me.ask("break halfway")).data;
  assert.match(half.reply, /Contact › Location now says “Halfway”.*\?$/);
  assert.equal(half.retry, false);
  const down = (await me.ask("fail")).data;
  assert.match(down.reply, /not answering right now, so nothing has changed\. Shall I try again\?/);
  assert.equal(down.retry, true);
  assert.equal((await me.ask("first model is down")).data.reply, "I can only help with this website.");
  assert.ok((await me.ask('TOOLS [["edit_section",{"section":"hero","title":"Loose *arguments*"}]]')).data.changes.length, "a section type and loose fields work too");
});

test("at the monthly cap the Assistant says so plainly, and keeps what it did", async () => {
  const me = await editor();
  const { status, data } = await me.ask("over budget");
  assert.equal(status, 200);
  assert.match(data.reply, /^AI budget reached for this month\./);
  assert.deepEqual([data.error, data.retry, data.changes], [undefined, false, []]);
  const half = (await me.ask("over budget halfway")).data;
  assert.match(half.reply, /^AI budget reached for this month\. What I changed so far is in the draft/);
  assert.equal(half.content.contact.location, "Before the cap");
});

test("find and replace covers the whole site and leaves links, tags and other words alone", async () => {
  const me = await editor();
  await me.send("POST", "discard");
  const c = structuredClone(me.content);
  const add = (type, fields) => c.pages[0].sections.push({ id: type + "-9", type, hidden: false, ...fields });
  hero(c).title = "Custom *electrics, ready* to go";
  add("text", { eyebrow: "", title: "D’Cruz  Shop", lede: "", body: "Shop at the [shop](https://shop.example/shop).\n**Workshop** and shop", buttonLabel: "", buttonLink: "", tint: false });
  add("html", { html: '<a href="/shop" class="shop">Shop</a>' });
  c.footer.tag = "The shop";
  assert.equal(findReplace(c, "shop", "bench"), 6);
  const [text, html] = c.pages[0].sections.slice(-2);
  assert.equal(text.body, "Bench at the [bench](https://shop.example/shop).\n**Workshop** and bench");
  assert.equal(html.html, '<a href="/shop" class="shop">Bench</a>');
  assert.equal(c.footer.tag, "The bench");
  assert.equal(findReplace(c, "d'cruz bench", "Phil's"), 1);
  assert.equal(findReplace(c, "custom electrics", "Loud guitars"), 2);
  assert.equal(hero(c).title, "Loud guitars, ready to go", "half a pair of stars is not left behind");
  assert.equal(findReplace(c, "zebra", "x"), 0);
  assert.throws(() => findReplace(c, hero(c).title, ""), /Headline/);
  const none = (await me.ask('TOOLS [["find_replace",{"find":"zebra","replace":"x"}]]')).data;
  assert.match(none.reply, /^Error, nothing changed: "zebra" is not on the site/);
});

test("the Assistant has no usage limits: long chats, many files and many messages all go through", async () => {
  const me = await editor();
  const { data: photo } = await me.call("POST", "photos?w=337&h=966", readFileSync("assets/guitar-red.webp"));
  const files = Array.from({ length: 40 }, (_, i) => ({ name: `${i}.webp`, photo }));
  const chat = Array.from({ length: 60 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `message ${i} ` + "x".repeat(i ? 10 : 9000) }));
  const { status, data } = await me.send("POST", "assistant", { messages: [...chat, { role: "user", content: "how long is this chat" }], files });
  assert.equal(status, 200, data.error);
  const [, count, first] = /^(\d+) messages, first (\d+)$/.exec(data.reply);
  assert.equal(Number(count), 61);
  assert.equal(Number(first), chat[0].content.length);
  assert.equal((await me.send("POST", "assistant", { messages: [{ role: "user", content: "Set this as the logo file40" }], files })).status, 200);
  for (let i = 0; i < 100; i++) assert.equal((await me.ask("hello")).status, 200);
  const steps = await me.ask("20 steps");
  assert.equal(steps.data.reply, "done after 20");
});
