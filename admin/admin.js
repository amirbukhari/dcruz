// The site editor. `content` is the single source of truth: inputs write straight into it,
// and panels are redrawn from it when items are added, moved or removed. Every edit is
// saved to the server-side draft, which the preview renders. Visitors see it on Publish.
// The forms are generated from schema.js, which the Worker also validates against.
import { blank, CONTACT, FOOTER, GUITAR, PAGE, SECTIONS, SITE, THEME } from "./schema.js";

const $ = (id) => document.getElementById(id);
let content = null;
let defaults = null; // the original site, for the Reset tab
let pageId = "home"; // the page being edited and previewed
let tab = "Pages";
let version = 0; // of the draft on the server
let hasDraft = false;
let dirty = false; // edits not yet saved to the draft
let saving = null; // the save in flight
let timer = 0;
let uploads = 0;
let busy = false; // publishing or discarding

async function api(method, path, body, type) {
  const headers = { "X-Dcruz-Admin": "1" };
  if (body) headers["Content-Type"] = type || "application/json";
  let response;
  try {
    response = await fetch("/admin/api/" + path, { method, headers, body });
  } catch {
    throw new Error("Could not reach the site. Check your connection and try again.");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || "Something went wrong. Please try again.");
    error.status = response.status;
    throw error;
  }
  return data;
}

function say(id, message, isError) {
  $(id).textContent = message;
  $(id).classList.toggle("error", Boolean(isError));
}
function buttons() {
  $("publish").disabled = $("discard").disabled = busy || uploads > 0 || !(hasDraft || dirty);
}

/* ---------- draft ---------- */

function touch() {
  dirty = true;
  buttons();
  clearTimeout(timer);
  timer = setTimeout(() => { saveDraft().catch(() => {}); }, 400);
}

/** Saves until nothing is left unsaved. One request at a time, so versions stay in order. */
function saveDraft() {
  clearTimeout(timer);
  // Without this the block below would finish before `saving` is assigned, and stay set for good.
  if (!saving && !dirty) return Promise.resolve();
  if (!saving) saving = (async () => {
    try {
      while (dirty) {
        dirty = false;
        try {
          ({ version } = await api("PUT", "draft", JSON.stringify({ version, content })));
        } catch (err) {
          dirty = true;
          throw err;
        }
        hasDraft = true;
        say("saveMessage", "Draft saved. Not on the website until you publish.");
        refreshPreview();
      }
    } catch (err) {
      say("saveMessage", err.message, true);
      if (err.status === 401) signedOut(err.message);
      throw err;
    } finally {
      saving = null;
      buttons();
    }
  })();
  return saving;
}

/* ---------- preview ---------- */

const frames = [0, 1].map(() => el("iframe", { title: "Preview of the draft" }));
let front = 0;
let loading = false;
let stale = false;
let previewWidth = 1280;
let newPage = true; // start at the top instead of keeping the scroll position
let scrollTarget = "";

function scrollPreview(frame, id) {
  const target = frame.contentDocument && frame.contentDocument.getElementById(id);
  if (target) target.scrollIntoView({ behavior: "instant", block: "start" });
  return Boolean(target);
}

function refreshPreview() {
  if (loading) { stale = true; return; }
  loading = true;
  const fresh = newPage;
  newPage = false;
  const next = frames[1 - front];
  next.onload = () => {
    const from = frames[front].contentWindow;
    if (!fresh) next.contentWindow.scrollTo({ top: from.scrollY, behavior: "instant" });
    if (scrollTarget && scrollPreview(next, scrollTarget)) scrollTarget = "";
    frames[front].classList.remove("current");
    next.classList.add("current");
    front = 1 - front;
    frames[front].inert = false;
    frames[1 - front].inert = true;
    loading = false;
    if (stale) { stale = false; refreshPreview(); }
  };
  next.contentWindow.location.replace("/admin/preview?page=" + encodeURIComponent(pageId));
}

/** Lays the page out at a real desktop or phone width, then scales it to fit the pane. */
function fitPreview() {
  const { clientWidth, clientHeight } = $("stage");
  const scale = Math.min(1, clientWidth / previewWidth);
  for (const frame of frames) {
    frame.style.width = previewWidth + "px";
    frame.style.height = clientHeight / scale + "px";
    frame.style.left = Math.max(0, (clientWidth - previewWidth * scale) / 2) + "px";
    frame.style.transform = `scale(${scale})`;
  }
}

$("stage").append(...frames);
new ResizeObserver(fitPreview).observe($("stage"));
const sizes = [...document.querySelectorAll("[data-width]")];
sizes.forEach((b) => b.addEventListener("click", () => {
  previewWidth = Number(b.dataset.width);
  sizes.forEach((other) => other.setAttribute("aria-pressed", String(other === b)));
  fitPreview();
}));
const showPreview = (on) => {
  document.body.classList.toggle("previewing", on);
  $(on ? "hidePreview" : "showPreview").focus();
};
$("showPreview").addEventListener("click", () => showPreview(true));
$("hidePreview").addEventListener("click", () => showPreview(false));

/* ---------- small DOM builders ---------- */

function el(tag, props, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
}
let nextId = 0;
function labelled(label, input, hintText) {
  input.id = "f" + nextId++;
  const note = hintText && el("p", { className: "hint", id: input.id + "h", textContent: hintText });
  if (note) input.setAttribute("aria-describedby", note.id);
  return el("div", { className: "field" }, el("label", { htmlFor: input.id, textContent: label }), input, note);
}
function button(label, onClick, className = "") {
  const node = el("button", { type: "button", textContent: label, className });
  node.addEventListener("click", onClick);
  return node;
}
function check(label, checked, onChange) {
  const input = el("input", { type: "checkbox", checked });
  input.addEventListener("change", () => { onChange(input.checked); touch(); });
  return el("label", { className: "check" }, input, label);
}
function select(options, value, onChange) {
  const input = el("select", {}, ...options.map(([v, label]) => el("option", { value: v, textContent: label })));
  input.value = value;
  input.addEventListener("change", () => onChange(input.value));
  return input;
}
const hint = (textContent) => el("p", { className: "hint", textContent });
const row = (...children) => el("div", { className: "row" }, ...children);
const plain = (text) => String(text || "").replace(/\*/g, "").replace(/\s+/g, " ").trim();

/* ---------- uploads ---------- */

const toBlob = (canvas, type, quality) => new Promise((r) => canvas.toBlob(r, type, quality));

/** Shrinks the photo in the browser, so phone pictures upload fast and load fast. */
async function shrink(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("That file could not be read as a photo. Use a JPEG, PNG or WebP.");
  }
  const scale = Math.min(1, 1400 / Math.max(bitmap.width, bitmap.height));
  const canvas = el("canvas", { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
  const context = canvas.getContext("2d");
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  let blob = await toBlob(canvas, "image/webp", 0.85);
  if (blob && blob.type !== "image/webp") {
    // Safari cannot write WebP. Keep a small PNG (it may be a cut-out), else use JPEG on the site's background.
    if (blob.size > 900000) {
      context.globalCompositeOperation = "destination-over";
      context.fillStyle = "#1c1610";
      context.fillRect(0, 0, canvas.width, canvas.height);
      blob = await toBlob(canvas, "image/jpeg", 0.85);
    }
  }
  if (!blob) throw new Error("That photo could not be prepared for upload.");
  return { blob, width: canvas.width, height: canvas.height };
}

/** Runs one upload, keeping Publish locked and reporting next to the field. */
async function upload(input, status, work) {
  const file = input.files[0];
  if (!file) return;
  const report = (message, isError) => {
    status.textContent = message;
    status.classList.toggle("error", Boolean(isError));
  };
  uploads++;
  buttons();
  report("Uploading…");
  try {
    await work(file);
    touch();
    report("Uploaded to the draft.");
  } catch (err) {
    report(err.message, true);
    if (err.status === 401) signedOut(err.message);
  } finally {
    input.value = "";
    uploads--;
    buttons();
  }
}
function statusLine() {
  const status = el("p", { className: "message" });
  status.setAttribute("role", "status");
  return status;
}

function photoField(f, obj) {
  const image = el("img", { alt: "" });
  const removeButton = f.required ? null : button("Remove", () => { obj[f.key] = null; show(); touch(); });
  const show = () => {
    const p = obj[f.key];
    if (p) image.src = p.src.startsWith("/") ? "/admin" + p.src : "/" + p.src;
    else image.removeAttribute("src");
    if (removeButton) removeButton.hidden = !p;
  };
  show();
  const input = el("input", { type: "file", accept: "image/jpeg,image/png,image/webp" });
  const status = statusLine();
  input.addEventListener("change", () => upload(input, status, async (file) => {
    const { blob, width, height } = await shrink(file);
    obj[f.key] = await api("POST", `photos?w=${width}&h=${height}`, blob, blob.type);
    if ("hero" in obj && f.key === "photo") obj.hero = null; // the original guitars have a separate hero cut-out
    show();
  }));
  const wrapped = labelled(f.label, input, f.hint);
  wrapped.append(status, ...(removeButton ? [removeButton] : []));
  return el("div", { className: "field photo" }, image, wrapped);
}

function fontField(f, obj) {
  const input = el("input", { type: "file", accept: ".woff2,font/woff2" });
  const status = statusLine();
  if (obj[f.key]) status.textContent = "A font is uploaded.";
  input.addEventListener("change", () => upload(input, status, async (file) => {
    obj[f.key] = (await api("POST", "photos", file, "font/woff2")).src;
  }));
  const wrapped = labelled(f.label, input, f.hint);
  wrapped.append(status);
  return wrapped;
}

/* ---------- fields from the schema ---------- */

/** One field. `changed(f)` runs after each edit, `redraw()` rebuilds the surrounding item. */
function field(f, obj, changed, redraw) {
  const store = (value) => { obj[f.key] = value; touch(); changed(f); };
  switch (f.kind) {
    case "photo": return photoField(f, obj);
    case "font": return fontField(f, obj);
    case "list": return el("div", { className: "field" }, el("h3", { textContent: f.label }), itemList(obj[f.key], f));
    case "bool": return check(f.label, obj[f.key], (on) => { obj[f.key] = on; changed(f); });
    case "select": return labelled(f.label, select(f.options, obj[f.key], store), f.hint);
    case "lines": {
      const input = el("textarea", { rows: 5, value: obj[f.key].join("\n") });
      input.addEventListener("input", () => store(input.value.split("\n").filter((line) => line.trim())));
      return labelled(f.label, input, f.hint);
    }
    case "colour": {
      const input = el("input", { type: "color", value: obj[f.key] || "#000000" });
      input.addEventListener("input", () => store(input.value));
      if (!f.optional) return labelled(f.label, input, f.hint);
      if (obj[f.key]) {
        const wrapped = labelled(f.label, input, f.hint);
        wrapped.append(button("Remove", () => { store(""); redraw(); }));
        return wrapped;
      }
      return el("div", { className: "field" }, button("Add a " + f.label.toLowerCase(), () => { store("#caa04a"); redraw(); }));
    }
    case "number": case "url": case "text": {
      const input = f.rows ? el("textarea", { rows: f.rows }) : el("input", { type: f.kind === "number" ? "number" : "text" });
      input.value = obj[f.key] ?? "";
      if (f.kind === "url") input.setAttribute("list", "links");
      if (f.code) { input.className = "code"; input.spellcheck = false; }
      input.addEventListener("input", () => store(f.kind === "number" && input.value !== "" ? Number(input.value) : input.value));
      return labelled(f.label, input, f.hint);
    }
  }
}

function fields(schema, obj, changed = () => {}, redraw = () => {}) {
  return el("div", { className: "fields" }, ...schema.filter((f) => !f.internal).map((f) => {
    const node = field(f, obj, changed, redraw);
    if (f.half) node.classList.add("half");
    return node;
  }));
}

/* ---------- lists of collapsible items ---------- */

const open = new WeakSet(); // items left open, so redraws don't close them

/**
 * options: noun, title(item), body(item, retitle, redraw), onOpen(item), onRemove(item), empty.
 * Returns the box and its redraw function.
 */
function listBox(items, options) {
  const box = el("div");
  const redraw = () => {
    box.replaceChildren(...items.map((item, i) => {
      const summary = el("summary");
      const retitle = () => { summary.textContent = options.title(item); };
      retitle();
      const move = (to) => {
        items.splice(i, 1);
        items.splice(to, 0, item);
        touch();
        redraw();
      };
      const up = button("Move up", () => move(i - 1));
      const down = button("Move down", () => move(i + 1));
      up.disabled = i === 0;
      down.disabled = i === items.length - 1;
      const remove = button("Remove", () => {
        if (!confirm(`Remove this ${options.noun}? It leaves the site when you publish.`)) return;
        items.splice(i, 1);
        touch();
        redraw();
      }, "danger");
      const node = el("details", { className: "item", open: open.has(item) }, summary);
      const fill = () => {
        if (node.childElementCount === 1) node.append(el("div", {}, options.body(item, retitle, redraw), row(up, down, remove)));
      };
      if (node.open) fill();
      node.addEventListener("toggle", () => {
        if (!node.open) { open.delete(item); return; }
        fill();
        if (!open.has(item) && options.onOpen) options.onOpen(item);
        open.add(item);
      });
      return node;
    }), ...(items.length || !options.empty ? [] : [hint(options.empty)]));
  };
  redraw();
  return { box, redraw };
}

/** A list described by the schema, with an Add button. */
function itemList(items, f) {
  const name = (item) => plain(item[f.title]) || "New " + f.noun;
  const { box, redraw } = listBox(items, {
    noun: f.noun,
    empty: "None yet.",
    title: name,
    body: (item, retitle, redrawItems) => fields(f.fields, item, retitle, redrawItems),
  });
  const add = button("Add a " + f.noun, () => {
    const item = blank(f.fields);
    items.push(item);
    open.add(item);
    touch();
    redraw();
    const first = box.lastElementChild.querySelector("input, textarea, select");
    if (first) first.focus();
  });
  return el("div", {}, box, row(add));
}

/* ---------- pages and sections ---------- */

const slugify = (text) => text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
function unused(base, taken) {
  let name = base;
  for (let n = 2; taken.includes(name); n++) name = `${base}-${n}`;
  return name;
}
const currentPage = () => content.pages.find((p) => p.id === pageId) || content.pages[0];
const pageLabel = (p) => (p.slug === "" && p === content.pages[0] ? "Home" : plain(p.title) || "Untitled page");
const sectionLabel = (s) => {
  const words = plain(s.title || s.eyebrow || "");
  return SECTIONS[s.type].label + (words ? `: ${words.length > 50 ? words.slice(0, 50) + "…" : words}` : "");
};

function openPage(id) {
  pageId = id;
  newPage = true;
  draw();
  refreshPreview();
}

/** Suggestions for every link field: all pages, and the sections on them. */
function drawLinks() {
  $("links").replaceChildren(...content.pages.flatMap((p, i) => [
    ...(i ? [el("option", { value: "/" + p.slug, label: "Page: " + pageLabel(p) })] : [el("option", { value: "/", label: "Home page" })]),
    ...p.sections.filter((s) => s.type !== "ticker").map((s) => el("option", { value: "#" + s.id, label: `${pageLabel(p)}, ${sectionLabel(s)}` })),
  ]));
}

function sectionBody(section, retitle) {
  const type = SECTIONS[section.type];
  const body = fields(type.fields, section, () => { retitle(); drawLinks(); });
  const hide = check("Hide this section", section.hidden, (on) => { section.hidden = on; retitle(); });
  return el("div", {}, type.note && hint(type.note), body, hide,
    section.type !== "ticker" && hint(`To link here, use #${section.id}`),
    section.type === "guitars" && hint("The guitars themselves are in the Guitars tab."));
}

function pagesPanel() {
  const page = currentPage();
  const home = page === content.pages[0];
  const picker = labelled("Page", select(content.pages.map((p) => [p.id, pageLabel(p) + (p.hidden ? " (hidden)" : "")]), page.id, openPage));
  const addPage = button("Add a page", () => {
    const slug = unused("new-page", content.pages.map((p) => p.slug));
    const added = { id: unused(slug, content.pages.map((p) => p.id)), slug, hidden: false, ...blank(PAGE), title: "New page", sections: [newSection("text")] };
    added.sections[0].title = "New page";
    content.pages.push(added);
    touch();
    openPage(added.id);
  });

  const settings = el("details", { className: "item", open: open.has(page) }, el("summary", { textContent: "Page title, address and SEO" }));
  settings.addEventListener("toggle", () => (settings.open ? open.add(page) : open.delete(page)));
  const relabel = () => {
    picker.querySelector(`option[value="${page.id}"]`).textContent = pageLabel(page) + (page.hidden ? " (hidden)" : "");
    drawLinks();
  };
  const inside = el("div", {}, fields(PAGE, page, relabel));
  if (!home) {
    const slug = el("input", { type: "text", value: page.slug });
    slug.addEventListener("change", () => {
      const before = "/" + page.slug;
      page.slug = slug.value = slugify(slug.value) || page.slug;
      // keep the menu pointing at the page when its address changes
      for (const item of content.site.menu) if (item.link === before) item.link = "/" + page.slug;
      touch();
      drawLinks();
    });
    inside.append(
      labelled("Address", slug, "What comes after dcruzguitars.com/ (small letters, numbers and dashes)."),
      check("Hide this page from visitors", page.hidden, (on) => { page.hidden = on; relabel(); }),
      row(
        button("Add to the menu", () => {
          if (content.site.menu.some((m) => m.link === "/" + page.slug)) { say("saveMessage", "This page is already in the menu."); return; }
          content.site.menu.push({ label: pageLabel(page).slice(0, 60), link: "/" + page.slug });
          touch();
        }),
        button("Delete this page", () => {
          if (!confirm(`Delete “${pageLabel(page)}” and everything on it? It leaves the site when you publish.`)) return;
          content.pages = content.pages.filter((p) => p !== page);
          content.site.menu = content.site.menu.filter((m) => m.link !== "/" + page.slug);
          touch();
          openPage(content.pages[0].id);
        }, "danger"),
      ),
    );
  }
  settings.append(inside);

  const { box } = listBox(page.sections, {
    noun: "section",
    empty: "This page is empty. Add a section below.",
    title: (s) => sectionLabel(s) + (s.hidden ? " (hidden)" : ""),
    body: sectionBody,
    onOpen: (s) => scrollPreview(frames[front], s.id),
  });
  let type = "text";
  const choice = labelled("New section", select(Object.entries(SECTIONS).map(([key, { label }]) => [key, label]), type, (v) => { type = v; }));
  const add = button("Add section", () => {
    const { anchor, single, label } = SECTIONS[type];
    if ((anchor || single) && page.sections.some((s) => s.type === type)) {
      say("saveMessage", `This page already has a “${label}” section.`, true);
      return;
    }
    const section = newSection(type);
    page.sections.push(section);
    open.add(section);
    scrollTarget = section.id;
    touch();
    draw();
  });
  return [picker, row(addPage), settings, el("h2", { textContent: "Sections" }), box, el("div", { className: "addbar" }, choice, add)];
}

function newSection(type) {
  const taken = content.pages.flatMap((p) => p.sections.map((s) => s.id));
  return { id: SECTIONS[type].anchor || unused(`${type}-1`, taken), type, hidden: false, ...blank(SECTIONS[type].fields) };
}

/* ---------- the other tabs ---------- */

function guitarsPanel() {
  const f = {
    noun: "guitar",
    title: (g) => `${g.name || "New guitar"}${g.price === "" ? "" : ` · CA$${Number(g.price).toLocaleString("en-US")}`}${g.hidden ? " (hidden)" : ""}`,
    empty: "No guitars yet.",
    body: (g, retitle, redraw) => fields(GUITAR, g, (changed) => {
      retitle();
      if (changed.key === "featured" && g.featured) {
        for (const other of content.guitars) if (other !== g) other.featured = false;
        redraw();
      }
    }, redraw),
  };
  const { box, redraw } = listBox(content.guitars, f);
  const add = button("Add a guitar", () => {
    const guitar = { id: "", ...blank(GUITAR) };
    content.guitars.push(guitar);
    open.add(guitar);
    touch();
    redraw();
    box.lastElementChild.querySelector("input").focus();
  });
  return [hint("This order is used by the picker in the hero. The guitars grid always runs from lowest to highest price."), box, row(add)];
}

function resetPanel() {
  const reset = (question, apply) => () => {
    if (!confirm(`${question} This changes the draft only: check the preview, then publish, or discard to undo.`)) return;
    apply(structuredClone(defaults));
    touch();
    openPage(content.pages[0].id);
    say("saveMessage", "Reset in the draft.");
  };
  return [
    hint("Go back to the original site. Nothing changes for visitors until you publish."),
    row(button("Reset colours, fonts and logo", reset("Reset the theme?", (d) => { content.theme = d.theme; }))),
    row(button("Reset the home page layout", reset("Put the home page back to its original sections and text?", (d) => { content.pages[0] = d.pages[0]; }))),
    row(button("Reset menu and footer", reset("Reset the menu and footer?", (d) => { content.site = d.site; content.footer = d.footer; }))),
    row(button("Reset to default", reset("Reset the whole site, including guitars, contact details and added pages?", (d) => { content = d; }), "danger")),
  ];
}

const TABS = {
  Pages: pagesPanel,
  Guitars: guitarsPanel,
  "Menu & footer": () => [fields(SITE, content.site), el("h2", { textContent: "Footer" }), fields(FOOTER, content.footer)],
  Contact: () => [fields(CONTACT, content.contact)],
  Theme: () => [fields(THEME, content.theme)],
  Reset: resetPanel,
};

function draw() {
  $("tabs").replaceChildren(...Object.keys(TABS).map((name) => {
    const node = button(name, () => { tab = name; draw(); scrollTo(0, 0); });
    if (name === tab) node.setAttribute("aria-current", "true");
    return node;
  }));
  drawLinks();
  $("fields").replaceChildren(...TABS[tab]());
}

function newGuitarId(name) {
  return unused("g-" + (slugify(name) || "guitar"), content.guitars.map((g) => g.id));
}

/* ---------- publish, discard, sign out ---------- */

/** Runs publish or discard with edits saved first and the buttons locked. */
async function finish(action) {
  if (busy || uploads) return;
  busy = true;
  buttons();
  try {
    await action();
  } catch (err) {
    say("saveMessage", err.message, true);
    if (err.status === 401) signedOut(err.message);
  } finally {
    busy = false;
    buttons();
  }
}

$("editor").addEventListener("submit", (event) => event.preventDefault()); // Enter must not publish
$("publish").addEventListener("click", () => {
  finish(async () => {
    if ($("publish").disabled && !hasDraft && !dirty) return;
    for (const g of content.guitars) {
      if (!g.id && g.name.trim()) { g.id = newGuitarId(g.name); dirty = true; }
    }
    await saveDraft();
    say("saveMessage", "Publishing…");
    ({ version } = await api("POST", "publish", JSON.stringify({ version })));
    hasDraft = false;
    say("saveMessage", "Published. The website is updated.");
    if (dirty) saveDraft().catch(() => {}); // typed while publishing: starts the next draft
  });
});

$("discard").addEventListener("click", () => {
  if (!confirm("Discard the draft? Every change since you last published is lost.")) return;
  finish(async () => {
    clearTimeout(timer);
    dirty = false;
    if (saving) await saving;
    ({ version, hasDraft, content } = await api("POST", "discard", JSON.stringify({ version })));
    dirty = false;
    newPage = true;
    draw();
    refreshPreview();
    say("saveMessage", "Draft discarded. This is what the website shows.");
  });
});

$("logout").addEventListener("click", async () => {
  try {
    if (dirty) await saveDraft();
    await api("POST", "logout");
    dirty = false;
    location.reload();
  } catch (err) {
    say("saveMessage", err.message, true);
  }
});

window.addEventListener("beforeunload", (event) => { if (dirty) event.preventDefault(); });

/* ---------- signing in ---------- */

function loadGoogle() {
  if (window.google && window.google.accounts) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = el("script", { src: "https://accounts.google.com/gsi/client", onload: resolve });
    script.onerror = () => reject(new Error("Google sign-in could not load. Check your connection or ad blocker, then reload."));
    document.head.append(script);
  });
}

async function onCredential(response) {
  say("loginMessage", "Signing in…");
  try {
    await api("POST", "login", JSON.stringify({ credential: response.credential }));
    await start();
  } catch (err) {
    say("loginMessage", err.message, true);
  }
}

// Edits not yet in the draft stay in memory while signing back in after the session runs out.
function signedOut(message) {
  start().then(() => say("loginMessage", message, true));
}

async function start() {
  let state;
  try {
    state = await api("GET", "state");
  } catch (err) {
    $("login").hidden = false;
    say("loginMessage", err.message, true);
    return;
  }
  $("login").hidden = Boolean(state.email);
  $("workspace").hidden = !state.email;
  if (state.email) {
    $("who").textContent = state.email;
    if (!content) {
      ({ content, version, hasDraft, defaults } = state);
      draw();
      if (hasDraft) say("saveMessage", "You have a draft that is not published yet.");
    }
    buttons();
    refreshPreview();
    if (dirty) saveDraft().catch(() => {});
    return;
  }
  if (!state.configured) {
    say("loginMessage", "Sign-in has not been set up yet.", true);
    return;
  }
  say("loginMessage", "");
  try {
    await loadGoogle();
    google.accounts.id.initialize({ client_id: state.clientId, nonce: state.nonce, callback: onCredential });
    google.accounts.id.renderButton($("googleButton"), { theme: "filled_black", size: "large", text: "signin_with" });
  } catch (err) {
    say("loginMessage", err.message, true);
  }
}

start();
