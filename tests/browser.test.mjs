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
    ["Assistant", "Pages & Sections", "Brand", "Guitars", "Contact", "SEO", "History", "Help"]);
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

test("on a phone, clicking the preview returns to the form", async () => {
  await call("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 1, mobile: true });
  await run(`document.querySelector('#areas [data-area="pages"]').click()`);
  await shot("7-phone");
  await run(`document.querySelector('#areas [data-area="assistant"]').click()`);
  assert.ok(await run(`document.querySelector(".dropzone textarea").getBoundingClientRect().bottom < innerHeight`), "the message box is on screen");
  await shot("8-phone-chat");
  assert.ok(await run(`document.documentElement.scrollWidth <= 390`), "no sideways scrolling");
  await run(`document.getElementById("showPreview").click()`);
  await clickPreview(".site-header .brand-logo");
  await until(`!document.body.classList.contains("previewing")`);
  assert.equal(await area(), "brand");
});
