// End-to-end test of the Worker under `wrangler dev`, with a throwaway local database.
// Run: node --test tests/admin.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ADMIN, attempt, b64, client, CLIENT_ID, get, idToken, otherKeys, page, startServer, stopServer } from "./harness.mjs";

/** Tags (attributes sorted) and text, whitespace collapsed: equal lists mean the same page. */
function outline(html) {
  const text = (t) => t.replace(/&(\w+|#\d+);/g, (m, e) => (e[0] === "#" ? String.fromCharCode(e.slice(1)) :
    { amp: "&", rsquo: "’", ldquo: "“", rdquo: "”", mdash: "—", ndash: "–", middot: "·", nbsp: "\u00a0", copy: "©", larr: "←", rarr: "→" }[e] ?? m)).replace(/[ \t\n]+/g, " ").trim();
  return [...html.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<(\/?[a-z][a-z0-9]*)((?:\s+[a-z:-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/gi)].map(([, tag, attrs, words]) => {
    if (!tag) return text(words);
    const list = [...attrs.matchAll(/([a-z:-]+)(?:="([^"]*)")?/gi)].map(([, k, v = ""]) => `${k}=${text(v)}`)
      // link labels and the form prefill are now built from each guitar's name
      .filter((x) => !/^(data-model|data-guitar-id)=|^aria-label=Enquire about/.test(x));
    return `<${tag} ${list.sort().join(" ")}>`;
  }).filter(Boolean);
}
const jsonLd = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/;

test("the default layout is exactly the original page", async () => {
  const original = readFileSync("dist/index.html", "utf8");
  const html = await page();
  assert.ok(html.includes("/theme.css?v=0"), "rendered by the Worker");
  assert.deepEqual(outline(html.replace(jsonLd, "").replace('<link rel="stylesheet" href="/theme.css?v=0">', "")), outline(original.replace(jsonLd, "")));
  const data = (source) => {
    const parsed = JSON.parse(jsonLd.exec(source)[1]);
    for (const { itemOffered } of parsed.makesOffer) { delete itemOffered.name; delete itemOffered.description; }
    return parsed;
  };
  assert.deepEqual(data(html), data(original));
  assert.ok(!(await (await get("/theme.css")).text()).includes(":root"), "no theme overrides");
  for (const text of ["Marc L.", "50% deposit", "instagram", 'id="words"']) assert.ok(!html.includes(text), text);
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
  assert.equal((await c.call("PUT", "draft", "{}")).status, 401);
  for (const path of ["photos?w=1&h=1", "publish", "discard", "restore", "assistant"]) assert.equal((await c.call("POST", path, "{}")).status, 401, path);
  for (const path of ["history?kind=edits", "history?kind=published", "compare?version=p1"]) assert.equal((await c.call("GET", path)).status, 401, path);
  for (const path of ["/admin/preview?version=p1", "/admin/preview?version=live", "/admin/preview", "/admin/preview-theme.css", "/admin/media/x.webp"]) assert.equal((await get(path)).status, 401, path);
  const forged = `${b64(JSON.stringify({ email: ADMIN, exp: 9999999999 }))}.${b64("x".repeat(32))}`;
  c.jar.set("dcruz_session", forged);
  assert.equal((await c.call("PUT", "draft", "{}")).status, 401);
  assert.equal((await c.call("PUT", "draft", "{}", { "X-Dcruz-Admin": "" })).status, 403);
});

test("edits stay in the admin's preview until they are published", async () => {
  const { call, jar, result } = await attempt({ email: ADMIN.toUpperCase() });
  assert.equal(result.status, 200);
  const session = result.cookies.find((c) => c.startsWith("dcruz_session="));
  for (const flag of ["HttpOnly", "Secure", "SameSite=Strict"]) assert.ok(session.includes(flag), flag);
  const asAdmin = (path) => get(path, { Cookie: `dcruz_session=${jar.get("dcruz_session")}` });
  const previewPage = async () => {
    const response = await asAdmin("/admin/preview");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    return response.text();
  };

  const { data: state } = await call("GET", "state");
  assert.equal(state.email, ADMIN);
  assert.equal(state.hasDraft, false);
  let { version } = state;
  const send = async (method, path, body) => {
    const response = await call(method, path, JSON.stringify(body));
    if (response.status === 200) version = response.data.version;
    return response;
  };
  const content = structuredClone(state.content);
  const original = await page();

  // photo: visible to the admin only, until published
  const bytes = readFileSync("assets/guitar-red.webp");
  const upload = await call("POST", "photos?w=337&h=966", bytes);
  assert.equal(upload.status, 201);
  const { src } = upload.data;
  assert.equal((await get(src)).status, 404);
  assert.equal((await get("/admin" + src)).status, 401);
  assert.deepEqual(Buffer.from(await (await asAdmin("/admin" + src)).arrayBuffer()), bytes);
  assert.equal((await call("POST", "photos?w=1&h=1", "<svg onload=alert(1)>")).status, 415);
  assert.equal((await call("POST", "photos?w=1&h=1", Buffer.alloc(1_900_001))).status, 413);

  const section = (c, type) => c.pages[0].sections.find((s) => s.type === type);
  section(content, "hero").title = "New *headline* <script>alert(1)</script>";
  section(content, "testimonials").items = [{ quote: "Plays great", name: "Real Person" }];
  section(content, "contact").ordering = "Six weeks & a deposit";
  content.contact.social = [{ label: "Instagram", link: "https://instagram.com/example" }];
  content.contact.email = "phil@example.com";
  content.guitars[0] = { ...content.guitars[0], photo: upload.data, hero: null, price: 2000, glow: "#123456" };
  content.guitars[3].hidden = true;
  assert.equal((await send("PUT", "draft", { version, content })).status, 200);

  const expected = [
    "New <em>headline</em> &#60;script&#62;", "“Plays great”", "— Real Person", "Six weeks &#38; a deposit",
    'href="https://instagram.com/example"', "mailto:phil@example.com?subject", "CA$2,000", 'aria-hidden="true">06</span>',
  ];
  const preview = await previewPage();
  for (const text of [...expected, `"/admin${src}"`, 'href="/styles.css"', 'src="/script.js"', 'href="#guitars"']) assert.ok(preview.includes(text), text);
  assert.ok(!/(src|data-img|data-full)="assets\//.test(preview), "no relative URLs");
  assert.match(await (await asAdmin("/admin/preview-theme.css")).text(), /#123456/);
  assert.equal(await page(), original, "public page is untouched by the draft");
  assert.ok(!(await (await get("/theme.css")).text()).includes("#123456"));
  assert.ok(!(await (await get("/sitemap.xml")).text()).includes(src));

  // a half-finished draft still previews, safely, but can't be published
  const unpublishable = async (change) => {
    const bad = structuredClone(content);
    change(bad);
    assert.equal((await send("PUT", "draft", { version, content: bad })).status, 200);
    const html = await previewPage();
    assert.equal((await send("POST", "publish", { version })).status, 400);
    return html;
  };
  assert.ok(!(await unpublishable((c) => { c.contact.social[0].link = "javascript:alert(1)"; })).includes("javascript:"));
  assert.ok(!(await unpublishable((c) => { c.guitars[0].photo = { ...c.guitars[0].photo, src: "https://elsewhere.example/x.png" }; })).includes("elsewhere"));
  await unpublishable((c) => { c.guitars[0].glow = "red;}body{display:none"; });
  assert.ok(!(await (await asAdmin("/admin/preview-theme.css")).text()).includes("display:none"));
  await unpublishable((c) => { c.guitars.push({ id: "", name: "", specs: [], photo: null, price: "" }); });
  assert.equal((await send("PUT", "draft", { version, content: { guitars: "x" } })).status, 400);
  assert.equal(await page(), original);

  // discard goes back to what is published
  const discarded = await send("POST", "discard", { version });
  assert.deepEqual(discarded.data.content, state.content);
  assert.equal(discarded.data.hasDraft, false);
  assert.ok((await previewPage()).includes("ready to play"));

  // publish, with a stale editor refused
  const stale = version;
  assert.equal((await send("PUT", "draft", { version, content })).status, 200);
  assert.equal((await call("PUT", "draft", JSON.stringify({ version: stale, content }))).status, 409);
  assert.equal((await call("POST", "publish", JSON.stringify({ version: stale }))).status, 409);
  assert.equal((await send("POST", "publish", { version })).status, 200);
  const html = await page();
  for (const text of [...expected, `"${src}"`]) assert.ok(html.includes(text), text);
  assert.ok(!html.includes("/admin"), "public page has no admin URLs");
  assert.ok(!html.includes('id="g-squier"'), "hidden guitar is gone");
  const served = await get(src);
  assert.equal(served.headers.get("Content-Type"), "image/webp");
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), bytes);
  assert.ok((await (await get("/sitemap.xml")).text()).includes(src));
  assert.match(await (await get("/theme.css")).text(), /#123456/);

  await call("POST", "logout");
  assert.equal((await call("PUT", "draft", "{}")).status, 401);
});

test("sections, pages, menu, theme and SEO can be changed, and reset to the default", async () => {
  const { call, jar } = await attempt({});
  const { data: state } = await call("GET", "state");
  let { version } = state;
  const send = async (method, path, body) => {
    const response = await call(method, path, JSON.stringify(body));
    if (response.status === 200) version = response.data.version;
    return response;
  };
  const publish = async (content) => {
    assert.equal((await send("PUT", "draft", { version, content })).status, 200);
    const response = await send("POST", "publish", { version });
    assert.equal(response.status, 200, response.data.error);
  };
  const refuse = async (change, message) => {
    const bad = structuredClone(content);
    change(bad);
    await send("PUT", "draft", { version, content: bad });
    const response = await send("POST", "publish", { version });
    assert.equal(response.status, 400);
    assert.match(response.data.error, message);
  };

  const content = structuredClone(state.defaults);
  const home = content.pages[0];
  const photo = home.sections.find((s) => s.type === "story").photo;
  const ids = home.sections.map((s) => s.id);
  home.sections.splice(ids.indexOf("ticker"), 1); // remove
  home.sections.find((s) => s.id === "partners").hidden = true; // hide
  home.sections.push(home.sections.splice(home.sections.findIndex((s) => s.id === "why"), 1)[0]); // reorder
  home.title = "New title & more";
  home.description = "New description";
  const head = { eyebrow: "", title: "", lede: "" };
  content.pages.push({
    id: "repairs", slug: "repairs", hidden: false, title: "Repairs", shareTitle: "", description: "Fixing guitars",
    sections: [
      { id: "text-1", type: "text", hidden: false, ...head, eyebrow: "Repairs", title: "We fix *guitars*", body: "One **bold** [link](#guitars) <b>\n\n- a\n- b\n\n[bad](javascript:alert(1))", buttonLabel: "Ask", buttonLink: "#enquire", tint: false },
      { id: "gallery-1", type: "gallery", hidden: false, ...head, photos: [{ photo, alt: "Bench", caption: "The bench" }], tint: true },
      { id: "html-1", type: "html", hidden: false, html: '<div style="color:red">Custom</div><script>alert(1)</script>' },
    ],
  });
  content.site.menu.push({ label: "Repairs", link: "/repairs" });
  Object.assign(content.theme, { bg: "#ffffff", accent: "#336699", headingFont: "georgia", logo: photo });

  // drafted only
  await send("PUT", "draft", { version, content });
  assert.equal((await get("/repairs")).status, 404);
  const cookie = { Cookie: `dcruz_session=${jar.get("dcruz_session")}` };
  const preview = await (await get("/admin/preview?page=repairs", cookie)).text();
  assert.ok(preview.includes("We fix <em>guitars</em>"));
  assert.ok(preview.includes('href="/admin/preview?page=home#guitars"'), "links stay inside the preview");
  assert.ok((await (await get("/admin/preview", cookie)).text()).includes('href="/admin/preview?page=repairs"'));

  await publish(content);
  const html = await page();
  assert.ok(!html.includes("strip-track") && !html.includes('id="partners"'), "removed and hidden sections are gone");
  assert.ok(html.indexOf('id="why"') > html.indexOf('id="enquire"'), "reordered");
  for (const text of ["<title>New title &amp; more</title>", 'content="New description"', 'href="/repairs"', "dcruz-workshop.webp"]) assert.ok(html.includes(text), text);
  assert.ok(!html.includes("'unsafe-inline'"));

  const response = await get("/repairs", { "Sec-Fetch-Mode": "navigate" });
  assert.equal(response.status, 200);
  const repairs = await response.text();
  for (const text of ["<title>Repairs</title>", 'rel="canonical" href="https://dcruzguitars.com/repairs"', '<h1 class="page-title">We fix <em>guitars</em></h1>',
    '<strong>bold</strong> <a href="/#guitars">link</a> &#60;b&#62;', "<li>a</li><li>b</li>", 'href="/#enquire"', 'href="/#why"', "<figcaption>The bench</figcaption>",
    '<div style="color:red">Custom</div>', "'unsafe-inline'", 'aria-current="page"']) assert.ok(repairs.includes(text), text);
  assert.ok(!repairs.includes('href="javascript'));
  assert.ok(!/script-src[^;]*unsafe-inline/.test(repairs), "scripts in custom HTML stay blocked");
  assert.equal((await get("/repairs/")).headers.get("Location"), "/repairs");
  const css = await (await get("/theme.css")).text();
  for (const text of ["--bg: #ffffff", "--accent: #336699", "--font-display: Georgia", "color-scheme: light"]) assert.ok(css.includes(text), text);
  assert.ok((await (await get("/sitemap.xml")).text()).includes("https://dcruzguitars.com/repairs"));
  const business = businessOf(repairs);
  assert.deepEqual([business["@id"], business.makesOffer, business.founder], ["https://dcruzguitars.com/#business", undefined, undefined], "only what this page shows");
  assert.match(await (await get("/nope")).text(), /theme\.css\?v=/);

  await refuse((c) => { c.pages[1].slug = "admin"; }, /reserved/);
  await refuse((c) => { c.pages[1].slug = "Not ok"; }, /address/);
  await refuse((c) => { c.pages.push({ ...c.pages[1], id: "copy" }); }, /share the address/);
  await refuse((c) => { c.pages[0].sections.push(structuredClone(c.pages[0].sections[0])); }, /only one/);
  await refuse((c) => { c.site.menu[0].link = "//evil.example"; }, /link/);
  await refuse((c) => { c.theme.headingFont = "custom"; }, /upload a font/);

  // a hidden page is not public; no guitars at all still renders; then back to the default
  const sparse = structuredClone(content);
  sparse.pages[1].hidden = true;
  sparse.guitars = [];
  await publish(sparse);
  assert.equal((await get("/repairs")).status, 404);
  assert.ok(!(await (await get("/sitemap.xml")).text()).includes("/repairs"), "hidden pages are not in the sitemap");
  assert.ok((await page()).includes("The catalogue."));
  await publish(state.defaults);
  const original = readFileSync("dist/index.html", "utf8");
  const reset = (await page()).replace(jsonLd, "").replace(/<link rel="stylesheet" href="\/theme[^>]*>/, "");
  assert.deepEqual(outline(reset), outline(original.replace(jsonLd, "")));
});

test("repeated failed sign-ins are rate limited", async () => {
  const statuses = [];
  for (let i = 0; i < 11; i++) statuses.push((await attempt({ aud: "x" }, { ip: "203.0.113.9" })).result.status);
  assert.deepEqual(statuses, [...Array(10).fill(401), 429]);
});

test("every sign-in is refused until both settings exist", async () => {
  await stopServer();
  await startServer({ GOOGLE_CLIENT_ID: CLIENT_ID, ADMIN_EMAILS: "", TEST_JWKS: "{}" });
  const c = client();
  assert.deepEqual((await c.call("GET", "state")).data, { configured: false });
  assert.equal((await c.call("POST", "login", JSON.stringify({ credential: await idToken({}) }))).status, 503);
});

const businessOf = (html) => JSON.parse(/ld\+json">(.*?)<\/script>/s.exec(html)[1]);

test("search engines and AI crawlers may read everything, and are told only what visitors see", async () => {
  const response = await get("/robots.txt");
  const robots = await response.text();
  assert.match(response.headers.get("Content-Type"), /^text\/plain/);
  for (const text of ["User-agent: *\n", "User-agent: GPTBot\n", "User-agent: ClaudeBot\n", "\nAllow: /\n", "\nSitemap: https://dcruzguitars.com/sitemap.xml\n"]) assert.ok(robots.includes(text), text);
  assert.ok(!robots.includes("Disallow"));

  const html = await page();
  const business = businessOf(html);
  assert.deepEqual([business.name, business.address.addressLocality, business.address.addressRegion, business.address.addressCountry], ["D'Cruz Guitars", "Belleville", "Ontario", "CA"]);
  assert.ok(html.includes(business.email));
  assert.ok(business.makesOffer.length && business.makesOffer.every((o) => html.includes(`id="${o.url.split("#")[1]}"`) && !o.availability));
  assert.ok(!("areaServed" in business) && !("telephone" in business) && !("sameAs" in business), "nothing the site doesn't say");
  for (const tag of ['rel="canonical" href="https://dcruzguitars.com/"', 'property="og:title"', 'property="og:image"', 'name="description"']) assert.ok(html.includes(tag), tag);
});
