// The editor in a real browser: headless Chrome, driven over its debugging protocol, so there is
// nothing to install. Run: node --test tests/browser.test.mjs   (CHROME=/path/to/chrome to choose one)
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { attempt, BASE, page as publicPage } from "./harness.mjs";

const profile = mkdtempSync(join(tmpdir(), "dcruz-chrome-"));
let chrome, socket, call;
const waiting = new Map();
let messageId = 0;

/** Runs code in the page and returns its value. */
async function run(expression) {
  const { result, exceptionDetails } = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}
async function until(expression, what = expression) {
  let error = "";
  for (let i = 0; i < 100; i++) {
    try { const value = await run(expression); if (value) return value; error = ""; } catch (err) { error = err.message; }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timed out waiting for: ${what} ${error}`);
}
const shot = async (name) => {
  if (!process.env.SHOTS) return;
  mkdirSync(process.env.SHOTS, { recursive: true });
  writeFileSync(join(process.env.SHOTS, name + ".png"), Buffer.from((await call("Page.captureScreenshot")).data, "base64"));
};
/** The preview frame on show, once it has loaded what `ready` asks for. */
const FRAME = `document.querySelector("#stage iframe.current").contentDocument`;
/** A real mouse click on something in the preview. */
async function clickPreview(selector) {
  await until(`${FRAME}?.querySelector(${JSON.stringify(selector)}) && true`);
  const { x, y } = await run(`(() => {
    const frame = document.querySelector("#stage iframe.current");
    const node = frame.contentDocument.querySelector(${JSON.stringify(selector)});
    node.scrollIntoView({ block: "center", behavior: "instant" });
    const box = node.getBoundingClientRect(), outer = frame.getBoundingClientRect(), scale = outer.width / frame.offsetWidth;
    return { x: outer.x + (box.x + box.width / 2) * scale, y: outer.y + (box.y + box.height / 2) * scale };
  })()`);
  for (const type of ["mousePressed", "mouseReleased"]) await call("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
}
const area = () => run(`document.querySelector("#areas [aria-current]").dataset.area`);
const focused = () => run(`document.activeElement.closest("[data-key]")?.dataset.key`);
const press = (label, root = "#fields") => run(`(() => {
  const node = [...document.querySelectorAll(${JSON.stringify(root + " button")})].find((b) => b.textContent === ${JSON.stringify(label)} && b.checkVisibility());
  if (!node) throw new Error("no button " + ${JSON.stringify(label)});
  node.click();
})()`);

before(async () => {
  chrome = spawn(process.env.CHROME || "google-chrome", ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--window-size=1500,950", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const browser = await new Promise((done, fail) => {
    let log = "";
    chrome.stderr.on("data", (d) => { log += d; const url = /ws:\/\/\S+/.exec(log); if (url) done(new URL(url[0])); });
    chrome.once("error", fail);
    chrome.once("exit", () => fail(new Error("Chrome did not start: " + log)));
  });
  const [tab] = (await (await fetch(`http://${browser.host}/json/list`)).json()).filter((t) => t.type === "page");
  socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((done) => { socket.onopen = done; });
  socket.onmessage = ({ data }) => {
    const { id, result, error, method } = JSON.parse(data);
    if (method === "Page.javascriptDialogOpening") call("Page.handleJavaScriptDialog", { accept: true });
    if (!id) return;
    const [done, fail] = waiting.get(id);
    if (error) fail(new Error(error.message)); else done(result);
  };
  call = (method, params = {}) => new Promise((done, fail) => {
    waiting.set(++messageId, [done, fail]);
    socket.send(JSON.stringify({ id: messageId, method, params }));
  });
  await call("Page.enable");
  const { jar } = await attempt({});
  await call("Network.setCookie", { name: "dcruz_session", value: jar.get("dcruz_session"), url: BASE + "/admin", path: "/admin", httpOnly: true, secure: true, sameSite: "Strict" });
  await call("Page.navigate", { url: BASE + "/admin" });
  await until(`${FRAME}?.querySelector(".brand-logo") && true`, "the editor with its preview");
});
after(async () => {
  socket?.close();
  if (chrome?.exitCode === null) { const gone = new Promise((r) => chrome.once("exit", r)); chrome.kill(); await gone; }
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
});

test("the editor opens on the Assistant, the guide shows once, and the navigation names every area", async () => {
  assert.equal(await run(`!document.getElementById("guide").hidden`), true);
  assert.equal(await area(), "assistant");
  assert.ok(await run(`document.querySelector(".dropzone textarea").checkVisibility()`), "the chat is there");
  await shot("1-first-run");
  await run(`document.getElementById("guideDone").click()`);
  await run(`window.stale = true`);
  await call("Page.reload");
  await until(`!window.stale && ${FRAME}?.querySelector(".brand-logo") && document.getElementById("guide").hidden`);
  assert.equal(await area(), "assistant");
  await shot("1-landing");
  assert.deepEqual(await run(`[...document.querySelectorAll("#areas button span")].map((s) => s.textContent)`),
    ["Assistant", "Enquiries", "Pages & Sections", "Brand", "Guitars", "Contact", "SEO", "History", "Help"]);
  for (const name of ["brand", "guitars", "contact", "seo", "history", "assistant", "help", "pages"]) {
    await run(`document.querySelector('#areas [data-area="${name}"]').click()`);
    assert.ok(await run(`document.getElementById("fields").childElementCount > 0`), name);
  }
});

test("clicking the logo in the preview opens Brand at the logo", async () => {
  assert.equal(await area(), "pages");
  await clickPreview(".site-header .brand-logo");
  await until(`document.querySelector("#areas [aria-current]").dataset.area === "brand"`);
  assert.equal(await focused(), "logo");
  assert.ok(await run(`document.querySelector('[data-key="logo"] img').naturalWidth > 0`), "the current logo is shown");
  await shot("2-logo");
});

test("clicking other things in the preview opens their settings", async () => {
  const cases = [
    [".hero h1", "pages", "title"], [".hero-stats > div:nth-child(2) dd", "pages", "value"], [".nav-links li:nth-child(2) a", "pages", "label"],
    ["#g-yellow h3", "guitars", "name"], ["#g-yellow img", "guitars", "photo"], [".step:nth-child(2) p", "pages", "text"],
    [".story-frame img", "pages", "photo"], [".strip", "pages", "items"], [".site-footer a[href^=mailto]", "contact", "email"],
    [".footer-tag", "pages", "tag"], [".site-footer .brand-logo", "brand", "logo"],
  ];
  for (const [selector, where, key] of cases) {
    await clickPreview(selector);
    await until(`document.activeElement.closest("[data-key]")?.dataset.key === "${key}"`, `${selector} to open ${key}`);
    assert.equal(await area(), where, selector);
  }
  assert.ok(await run(`${FRAME}.location.pathname === "/admin/preview" && ${FRAME}.getElementById("lightbox").hidden`), "the page itself did not react");
});

test("search jumps to a setting", async () => {
  for (const [words, where, key] of [["logo", "brand", "logo"], ["phone", "contact", "phone"], ["telephone", "contact", "phone"], ["heading font", "brand", "headingFont"], ["instagram", "contact", "social"], ["undo", "history", null]]) {
    await run(`(() => { const s = document.getElementById("search"); s.value = ${JSON.stringify(words)}; s.dispatchEvent(new Event("input")); })()`);
    if (words === "logo") await shot("3-search");
    await run(`document.querySelector("#results button").click()`);
    assert.equal(await area(), where, words);
    if (key) assert.equal(await run(`document.querySelector(".found").dataset.key`), key, words);
  }
});

test("with click-to-edit off, the preview can be browsed, and stays usable", async () => {
  await run(`document.querySelector('#areas [data-area="pages"]').click()`);
  await press("Add a page");
  await until(`${FRAME}?.querySelector("h1.page-title")?.textContent === "New page"`);
  await run(`document.querySelector("#fields details summary").click()`);
  await press("Add to the menu");
  await run(`(() => { const s = document.querySelector("#fields select"); s.value = "home"; s.dispatchEvent(new Event("change")); })()`);
  await until(`${FRAME}?.querySelector(".hero") && ${FRAME}.querySelector('.nav-links a[href*="page=new-page"]') && true`);
  await run(`document.getElementById("clickMode").click()`);
  await clickPreview('.nav-links a[href*="page=new-page"]');
  await until(`${FRAME}?.querySelector("h1.page-title") && ${FRAME}.readyState === "complete"`);
  await new Promise((done) => setTimeout(done, 200));
  assert.equal(await run(`document.querySelector("#stage iframe.current").inert`), false);
  await run(`document.getElementById("clickMode").click()`);
  await clickPreview("h1.page-title");
  await until(`document.activeElement.closest("[data-key]")?.dataset.key === "title"`);
  assert.equal(await run(`document.querySelector("#fields select").value`), "new-page", "the editor follows to the page that was clicked");
  await press("Discard draft", ".savebar");
  await until(`document.getElementById("saveMessage").textContent.startsWith("Draft discarded")`);
});

test("the chat: Enter sends, it shows it is typing, and the preview changes before the reply", async () => {
  await run(`document.querySelector('#areas [data-area="assistant"]').click()`);
  const box = await run(`(() => { const t = document.querySelector(".dropzone textarea").getBoundingClientRect(); return { height: t.height, bottom: t.bottom, inner: innerHeight }; })()`);
  assert.ok(box.height <= 48 && box.bottom < box.inner, JSON.stringify(box));
  await run(`document.querySelector(".dropzone textarea").focus()`);
  await call("Input.insertText", { text: "instead of ready to play. lets do , ready to JAM" });
  await call("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  await until(`document.querySelector(".bubble.typing .dots")?.checkVisibility()`);
  assert.equal(await run(`document.querySelector(".dropzone textarea").value`), "");
  assert.equal(await run(`document.getElementById("panel").inert`), false, "the chat stays usable");
  await until(`document.querySelector(".bubble.typing")?.textContent.includes("ready to JAM")`);
  await until(`${FRAME}?.querySelector("h1")?.textContent.includes("ready to JAM")`);
  assert.ok(await run(`Boolean(document.querySelector(".bubble.typing"))`), "the preview is ahead of the reply");
  await shot("4b-typing");
  await until(`!document.querySelector(".bubble.typing") && document.querySelector(".chat").lastElementChild.textContent.includes("now reads")`);
  assert.equal(await run(`document.activeElement.tagName`), "TEXTAREA");
  await shot("4c-chat");
  await press("Discard draft", ".savebar");
  await until(`document.getElementById("saveMessage").textContent.startsWith("Draft discarded")`);
});

test("a dropped picture and “set this as the logo” change the logo in the draft", async () => {
  await run(`document.querySelector('#areas [data-area="brand"]').click()`);
  // a real file drop, on the form rather than on the chat
  const data = { items: [], files: [resolve("assets/dcruz-logo-cream-sm.png")], dragOperationsMask: 1 };
  for (const type of ["dragEnter", "dragOver", "drop"]) await call("Input.dispatchDragEvent", { type, x: 450, y: 500, data });
  await until(`document.querySelector(".chips img")?.naturalWidth > 0`, "the attached picture");
  assert.equal(await area(), "assistant");
  await run(`document.querySelector(".dropzone textarea").value = "Set this as the logo"`);
  await press("Send");
  await until(`!document.querySelector(".bubble.typing") && document.querySelector(".chat").textContent.includes("Brand › Logo")`);
  await until(`${FRAME}?.querySelector(".site-header .brand-logo")?.getAttribute("src").startsWith("/admin/media/")`);
  await shot("4-assistant");
  assert.ok(!(await publicPage()).includes("/media/"), "the website is unchanged");
});

test("publish, then preview, compare, restore and republish from the History screen", async () => {
  await press("Publish", ".savebar");
  await until(`document.querySelector("dialog")?.textContent.includes("Brand › Logo")`);
  await run(`document.querySelector("dialog input").value = "New logo"`);
  assert.equal(await run(`document.querySelector("dialog").contains(document.activeElement) && document.activeElement.tagName`), "INPUT");
  await shot("5-publish");
  await press("Publish now", "dialog");
  await until(`document.getElementById("saveMessage").textContent.startsWith("Published")`);
  assert.ok((await publicPage()).includes('src="/media/'));

  await run(`document.querySelector('#areas [data-area="history"]').click()`);
  await until(`document.querySelectorAll('[data-kind="published"] details').length === 2 && document.querySelector('[data-kind="edits"] details')`);
  assert.match(await run(`document.querySelector('[data-version="p2"] summary').textContent`), /Version 2.*Live now.*“New logo”/);
  assert.match(await run(`document.querySelector('[data-kind="edits"] summary').textContent`), /Assistant: Brand › Logo/);

  const logo = (test) => until(`${FRAME}?.querySelector(".site-header .brand-logo")?.getAttribute("src").${test}`);
  await run(`document.querySelector('[data-version="p1"] summary').click()`);
  await until(`document.getElementById("previewTitle").textContent === "Original site"`);
  await logo(`startsWith("/assets/")`);
  await press("Live site", "#preview");
  await logo(`startsWith("/admin/media/")`);
  await press("Compare with live site");
  await until(`document.querySelector('[data-version="p1"]').textContent.includes("Different from the live site")`);
  await press("This version", "#preview");
  await logo(`startsWith("/assets/")`);
  await run(`document.querySelector('[data-width="390"]').click()`);
  assert.equal(await run(`document.querySelector("#stage iframe.current").offsetWidth`), 390);
  await run(`document.querySelector('[data-width="1280"]').click()`);
  await shot("6-history");

  await press("Restore as draft"); // the browser's confirm is accepted
  await until(`document.getElementById("saveMessage").textContent.includes("is now your draft")`);
  await until(`document.getElementById("previewTitle").textContent === "Draft preview"`);
  await logo(`startsWith("/assets/")`);
  assert.ok((await publicPage()).includes('src="/media/'), "restoring does not publish");

  await until(`document.querySelector('[data-version="p1"] summary')`);
  await run(`document.querySelector('[data-version="p1"] summary').click()`);
  await until(`[...document.querySelectorAll('[data-version="p1"] button')].some((b) => b.textContent === "Republish this version")`);
  await press("Republish this version");
  await until(`document.querySelector("dialog")`);
  await press("Publish it now", "dialog");
  await until(`document.querySelector('[data-version="p3"] summary')?.textContent.includes("Published again from Version 1")`);
  assert.ok(!(await publicPage()).includes('src="/media/'));
  assert.equal(await run(`document.querySelectorAll('[data-kind="published"] details').length`), 3);
});

test("the contact form sends without leaving the page, and the message is under Enquiries", async () => {
  await call("Page.navigate", { url: BASE + "/#enquire" });
  await until(`location.pathname === "/" && document.readyState === "complete" && document.getElementById("formNote")?.getAttribute("role") === "status"`);
  await run(`window.same = true`);
  const fill = (values) => run(`for (const [id, value] of Object.entries(${JSON.stringify(values)})) { const n = document.getElementById(id); n.value = value; n.dispatchEvent(new Event("input", { bubbles: true })); }`);
  const note = () => run(`document.getElementById("formNote").textContent`);
  const send = () => run(`document.getElementById("efSubmit").click()`);
  await send();
  assert.match(await note(), /please check: Name, Email/);
  await fill({ "ef-name": "Ann Lee", "ef-email": "ann@example.com", "ef-msg": "A surf-green S-style, please." });
  // offline: nothing typed is lost
  await run(`window.realFetch = fetch; window.fetch = () => Promise.reject(new TypeError("offline"))`);
  await send();
  await until(`document.getElementById("formNote").classList.contains("error")`);
  assert.match(await note(), /not sent.*hello@dcruzguitars\.com/);
  assert.equal(await run(`document.getElementById("ef-msg").value`), "A surf-green S-style, please.");
  await run(`document.getElementById("enquireForm").scrollIntoView({ block: "center", behavior: "instant" })`);
  await new Promise((done) => setTimeout(done, 900)); // the reveal animation
  await shot("9-form-error");
  await run(`window.fetch = window.realFetch`);
  await send();
  await until(`document.getElementById("formNote").classList.contains("success")`);
  assert.match(await note(), /^Thank you, Ann Lee\. .*ann@example\.com/);
  assert.equal(await run(`window.same && document.getElementById("ef-msg").value === "" && document.getElementById("efSubmit").disabled`), true, "no reload");
  assert.ok(await run(`document.getElementById("ef-website").getBoundingClientRect().right < 0 && document.documentElement.scrollWidth <= innerWidth`), "the trap is out of sight");
  await shot("9-form-sent");

  await call("Page.navigate", { url: BASE + "/admin" });
  await until(`${FRAME}?.querySelector(".brand-logo") && document.querySelector('[data-area="enquiries"] small')?.textContent === "1 new"`);
  await run(`document.querySelector('[data-area="enquiries"]').click()`);
  await until(`document.querySelector("[data-enquiry] .badge.quiet")?.textContent === "Emailed"`);
  await run(`document.querySelector("[data-enquiry] summary").click()`);
  await until(`document.querySelector('[data-area="enquiries"] small').textContent === "Messages from visitors"`);
  assert.equal(await run(`document.querySelector(".enquiry-text").textContent`), "A surf-green S-style, please.");
  assert.equal(await run(`document.querySelector("[data-enquiry] a").getAttribute("href").split("?")[0]`), "mailto:ann%40example.com");
  await shot("10-enquiries");
});

const PHONES = [[375, 812], [414, 896]];
const size = (width, height, screenHeight = height) => call("Emulation.setDeviceMetricsOverride", { width, height, screenWidth: width, screenHeight, deviceScaleFactor: 2, mobile: true });
const tap = (selector) => run(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); if (!n.checkVisibility()) throw new Error("not visible: " + ${JSON.stringify(selector)}); n.click(); })()`);
/** What is wrong with the screen as it is now: anything wider than the phone, or too small to tap. */
const problems = () => run(`(() => {
  const found = [];
  if (document.documentElement.scrollWidth > innerWidth) found.push("page scrolls sideways: " + document.documentElement.scrollWidth);
  for (const n of document.querySelectorAll("#workspace *, dialog *")) {
    if (!n.checkVisibility({ visibilityProperty: true }) || n.closest(".sr-only")) continue;
    const box = n.getBoundingClientRect(), name = n.tagName + "." + n.className + " " + (n.textContent || n.id).trim().slice(0, 40);
    if (box.width && (box.right > innerWidth + 1 || box.left < -1) && !n.closest("#stage")) found.push("off screen: " + name);
    if (["auto", "scroll"].includes(getComputedStyle(n).overflowX) && n.scrollWidth > n.clientWidth + 1 && n.tagName !== "TEXTAREA") found.push("scrolls sideways: " + name);
    if (!n.matches("button, a, input, select, textarea, summary")) continue;
    const target = n.matches("input[type=checkbox]") ? n.closest("label").getBoundingClientRect() : box;
    if (target.height < 43.9 || target.width < 43.9) found.push("small: " + name + " " + target.width + "x" + target.height);
  }
  return [...new Set(found)];
})()`);

for (const [width, height] of PHONES) {
  test(`on a ${width}x${height} phone everything fits and can be tapped`, async () => {
    await size(width, height);
    await run(`localStorage.removeItem("dcruz-guide-seen"); window.stale = true`);
    await call("Page.reload");
    await until(`!window.stale && ${FRAME}?.querySelector(".brand-logo") && true`);
    const look = async (name) => { assert.deepEqual(await problems(), [], name); await shot(`${width}-${name}`); };
    assert.equal(await area(), "assistant");
    assert.equal(await run(`document.activeElement === document.querySelector(".composer textarea")`), false, "no keyboard until it is asked for");
    await look("01-welcome");
    // what is left between the bars of a phone's browser
    await size(width, height - 182);
    const at = await run(`Object.fromEntries([".guide", "#guideDone", ".chat", ".composer", ".savebar"].map((s) => { const b = document.querySelector(s).getBoundingClientRect(); return [s, [Math.round(b.top), Math.round(b.bottom)]]; }))`);
    await shot(`${width}-01b-welcome-short`);
    assert.ok(at[".composer"][1] <= at[".savebar"][0] + 1 && at[".savebar"][1] <= height - 182 && at["#guideDone"][1] <= at[".guide"][1] && at[".guide"][1] <= at[".composer"][0], JSON.stringify(at));
    await size(width, height);
    await tap("#guideDone");
    await look("02-assistant");

    await tap("#menuToggle");
    assert.equal(await run(`document.getElementById("menuToggle").getAttribute("aria-expanded")`), "true");
    await look("03-menu");
    await run(`(() => { const s = document.getElementById("search"); s.value = "logo"; s.dispatchEvent(new Event("input")); })()`);
    await look("04-search");
    await tap("#results button");
    assert.equal(await area(), "brand");
    assert.equal(await run(`document.body.classList.contains("menu-open")`), false);

    let step = 5;
    for (const name of ["pages", "brand", "guitars", "contact", "seo", "history", "help", "enquiries"]) {
      await tap("#menuToggle");
      await tap(`#areas [data-area="${name}"]`);
      if (name === "history") await until(`document.querySelector('[data-kind="edits"] details') && true`);
      if (name === "enquiries") await until(`document.querySelector("[data-enquiry]") && true`);
      await look(`${String(step++).padStart(2, "0")}-${name}`);
      if (name === "history") {
        await run(`document.querySelector('[data-kind="published"] details:last-child summary').click()`);
        await until(`document.querySelector('[data-kind="published"] details:last-child button') && true`);
        await press("Preview", "#fields details[open]");
        await until(`document.body.classList.contains("previewing") && document.getElementById("versions").checkVisibility()`);
        await look("13b-history-preview");
        await tap("#showEditor");
        await press("Compare with live site");
      } else {
        // every box, and the boxes in it
        for (let depth = 0; depth < 3; depth++) {
          await run(`document.querySelectorAll("#fields details:not([open])").forEach((d) => { d.open = true; })`);
          await new Promise((done) => setTimeout(done, 100));
        }
      }
      if (["pages", "guitars", "history", "seo", "enquiries"].includes(name)) {
        await run(`document.querySelector("#fields details[open]").scrollIntoView({ block: "start", behavior: "instant" })`);
        await look(`${String(step++).padStart(2, "0")}-${name}-open`);
      }
    }
  });

  test(`on a ${width}x${height} phone the message box stays above the keyboard`, async () => {
    await tap("#menuToggle");
    await tap('#areas [data-area="assistant"]');
    await run(`document.querySelector(".composer textarea").focus()`);
    const above = async (seen) => {
      await until(`document.body.classList.contains("keyboard")`);
      const box = await run(`(() => { const b = document.querySelector(".composer").getBoundingClientRect(); return [b.top, b.bottom]; })()`);
      assert.ok(box[0] > 60 && box[1] <= seen && box[1] > seen - 30, `${box} above ${seen}`);
      assert.ok(await run(`document.querySelector(".chat").clientHeight > 150`), "room for the conversation");
    };
    // Android: the page gets shorter
    await size(width, height - 340, height);
    await above(height - 340);
    await shot(`${width}-20-keyboard`);
    await size(width, height);
    await until(`!document.body.classList.contains("keyboard")`);
    // iPhone: only the part that is seen gets shorter, and it may be moved down
    await run(`(() => { Object.defineProperty(visualViewport, "height", { value: ${height - 400}, configurable: true }); Object.defineProperty(visualViewport, "offsetTop", { value: 50, configurable: true }); visualViewport.dispatchEvent(new Event("resize")); })()`);
    await above(height - 400 + 50);
    await run(`(() => { delete visualViewport.height; delete visualViewport.offsetTop; visualViewport.dispatchEvent(new Event("resize")); })()`);
    assert.ok(await run(`document.querySelector(".savebar").getBoundingClientRect().bottom <= innerHeight && document.querySelector(".savebar").checkVisibility()`));
  });

  test(`on a ${width}x${height} phone: a photo, a request, the preview, and publishing`, async () => {
    // one input for the gallery, one that opens the camera
    assert.deepEqual(await run(`[...document.querySelectorAll(".dropzone input[type=file]")].map((i) => i.accept.includes("image/") && i.getAttribute("capture"))`), [null, "environment"]);
    const { result } = await call("Runtime.evaluate", { expression: `document.querySelector(".dropzone input[capture]")` });
    await call("DOM.setFileInputFiles", { files: [resolve("assets/og-cover.jpg")], objectId: result.objectId });
    await until(`document.querySelector(".chips img")?.naturalWidth > 0`, "the photo from the camera");
    assert.deepEqual(await problems(), []);
    await shot(`${width}-21-photo`);
    await run(`document.querySelector(".composer textarea").value = "Set this as the logo"`);
    await tap(".composer .primary");
    await until(`!document.querySelector(".bubble.typing") && [...document.querySelectorAll(".bubble button")].some((b) => b.textContent === "See it in the preview")`);
    assert.deepEqual(await problems(), []);
    await shot(`${width}-22-answer`);
    await press("See it in the preview", ".chat");
    await until(`${FRAME}?.querySelector(".site-header .brand-logo")?.getAttribute("src").startsWith("/admin/media/")`);
    assert.equal(await run(`document.querySelector('[data-width="390"]').getAttribute("aria-pressed")`), "true");
    assert.deepEqual(await problems(), []);
    await new Promise((done) => setTimeout(done, 300));
    await shot(`${width}-23-preview`);
    await clickPreview(".site-header .brand-logo");
    await until(`!document.body.classList.contains("previewing")`);
    assert.equal(await area(), "brand");
    const field = await call("Runtime.evaluate", { expression: `document.querySelector('[data-key="logo"] input:not([capture])')` });
    await call("DOM.setFileInputFiles", { files: [resolve("assets/dcruz-logo-cream-sm.png")], objectId: field.result.objectId });
    await until(`document.querySelector('[data-key="logo"] .message').textContent === "Uploaded to the draft."`);
    await until(`document.getElementById("saveMessage").textContent.startsWith("Draft saved")`);
    await tap("#publish");
    await until(`document.querySelector("dialog") && true`);
    assert.equal(await run(`document.activeElement.tagName`), "H2", "no keyboard over the dialog");
    assert.deepEqual(await problems(), []);
    await shot(`${width}-24-publish`);
    await press("Cancel", "dialog");
    await tap("#discard");
    await until(`document.getElementById("saveMessage").textContent.startsWith("Draft discarded")`);
  });
}
