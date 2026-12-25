// The site editor. `content` is the single source of truth: inputs write straight into it,
// and panels are redrawn from it when items are added, moved or removed. Every edit is
// saved to the server-side draft, which the preview renders. Visitors see it on Publish.
// The forms are generated from schema.js, which the Worker also validates against.
import {
  addGuitar, addPage, addSection, addToMenu, move, nameGuitars, onlyFeatured, pageLabel, plain, removePage, sectionLabel, setPhoto, setSlug,
} from "./edit.js";
import { assistantPanel } from "./assistant.js";
import { historyPanel } from "./history.js";
import { enquiriesPanel } from "./enquiries.js";
import { locate } from "./locate.js";
import { blank, CONTACT, FOOTER, GUITAR, PAGE, SECTIONS, SITE, THEME } from "./schema.js";
import { search } from "./search.js";
import { $, api, button, camera, changeList, confirmPublish, el, heading, hint, labelled, phone, row, say, select, statusLine, stream } from "./ui.js";

let content = null;
let defaults = null; // the original site, for starting over
let pageId = "home"; // the page being edited and previewed
let area = "assistant"; // the open part of the left navigation
let version = 0; // of the draft on the server
let hasDraft = false;
let dirty = false; // edits not yet saved to the draft
let saving = null; // the save in flight
let timer = 0;
let uploads = 0;
let busy = false; // publishing, discarding, restoring, or the Assistant is working
let chatting = false; // busy because the Assistant is working
let unseen = 0; // enquiries nobody has opened yet
let viewing = null; // the older version in the preview, as { name, title, live }, or null for the draft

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
        if (!viewing) refreshPreview();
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

const frames = [0, 1].map(() => el("iframe", { title: "Preview" }));
let front = 0;
let loading = false;
let stale = false;
let previewWidth = phone.matches ? 390 : 1280;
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
    if (next === frames[front]) { watchClicks(next); return; } // someone followed a link inside the preview
    const from = frames[front].contentWindow;
    if (!fresh) next.contentWindow.scrollTo({ top: from.scrollY, behavior: "instant" });
    if (scrollTarget && scrollPreview(next, scrollTarget)) scrollTarget = "";
    frames[front].classList.remove("current");
    next.classList.add("current");
    front = 1 - front;
    frames[front].inert = false;
    frames[1 - front].inert = true;
    loading = false;
    watchClicks(next);
    if (stale) { stale = false; refreshPreview(); }
  };
  const version = viewing ? `&version=${viewing.live ? "live" : viewing.name}` : "";
  next.contentWindow.location.replace(`/admin/preview?page=${encodeURIComponent(pageId)}${version}`);
}

/* Click-to-edit. The listener sits outside the page's own scripts and runs before them. */
let clickToEdit = true;
function showClickMode() {
  for (const frame of frames) frame.contentDocument?.documentElement.classList.toggle("click-to-edit", clickToEdit && !viewing);
  $("clickMode").checked = clickToEdit;
  $("clickMode").parentElement.hidden = Boolean(viewing);
}
function watchClicks(frame) {
  const page = frame.contentWindow;
  if (!page.location.pathname.startsWith("/admin/preview")) return;
  showClickMode();
  page.addEventListener("click", (event) => {
    if (!clickToEdit || viewing || busy || !event.target.closest) return;
    if (event.target.closest(".nav-toggle")) return; // opens the menu on phones
    event.preventDefault();
    event.stopImmediatePropagation();
    // the frame may have been browsed to another page than the one in the editor
    goTo(locate(event.target, content, new URLSearchParams(page.location.search).get("page") || pageId));
  }, true);
}
$("clickMode").addEventListener("change", () => { clickToEdit = $("clickMode").checked; showClickMode(); });

/** Shows an older version (or with null the draft again) in the preview. */
function view(name, title, bringUp) {
  const next = name ? { name, title, live: false } : null;
  if (bringUp) show("preview");
  if (!next && !viewing) return;
  if (next && viewing?.name === name && !viewing.live) return;
  viewing = next;
  viewChanged();
}
function viewChanged() {
  $("previewTitle").textContent = viewing ? (viewing.live ? "Live site" : viewing.title) : "Draft preview";
  $("versions").hidden = !viewing;
  $("seeVersion").setAttribute("aria-pressed", String(Boolean(viewing) && !viewing.live));
  $("seeLive").setAttribute("aria-pressed", String(Boolean(viewing?.live)));
  showClickMode();
  refreshPreview();
}
$("seeVersion").addEventListener("click", () => { viewing.live = false; viewChanged(); });
$("seeLive").addEventListener("click", () => { viewing.live = true; viewChanged(); });
$("seeDraft").addEventListener("click", () => view(null));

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
function setWidth(width) {
  previewWidth = width;
  sizes.forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.width) === width)));
  fitPreview();
}
sizes.forEach((b) => b.addEventListener("click", () => setWidth(Number(b.dataset.width))));
setWidth(previewWidth);

/* ---------- phones: one thing on screen at a time ---------- */

/** what: "editor", "preview" or "menu". On a wide screen all three are always there. */
function show(what) {
  if (!phone.matches) what = "editor";
  document.body.classList.toggle("previewing", what === "preview");
  document.body.classList.toggle("menu-open", what === "menu");
  $("menuToggle").setAttribute("aria-expanded", String(what === "menu"));
  $("showEditor").setAttribute("aria-pressed", String(what === "editor"));
  $("showPreview").setAttribute("aria-pressed", String(what === "preview"));
  $("editor").inert = what !== "editor"; // covered
}
$("menuToggle").addEventListener("click", () => show(document.body.classList.contains("menu-open") ? "editor" : "menu"));
$("showEditor").addEventListener("click", () => show("editor"));
$("showPreview").addEventListener("click", () => show("preview"));
addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !document.body.classList.contains("menu-open") || $("search").value) return;
  show("editor");
  $("menuToggle").focus();
});
/** The search box is in the menu on a phone, and above the forms otherwise. */
function arrange() {
  $(phone.matches ? "menu" : "editor").prepend($("searchBox"));
  show("editor");
}
phone.addEventListener("change", () => { arrange(); setWidth(phone.matches ? 390 : 1280); });
arrange();

/** Keeps the message box above the on-screen keyboard. Safari lays the page out as if there were none. */
function fitKeyboard() {
  const { height, offsetTop, scale } = visualViewport;
  if (scale > 1.01) return; // zoomed in, not a keyboard
  const typing = phone.matches && height < screen.height * 0.7 && document.activeElement.matches("input, textarea");
  const opened = typing && !document.body.classList.contains("keyboard");
  document.body.classList.toggle("keyboard", typing);
  document.body.style.setProperty("--seen-height", height + "px");
  document.body.style.setProperty("--seen-top", offsetTop + "px");
  if (opened && area === "assistant") assistant.toEnd();
}
visualViewport.addEventListener("resize", fitKeyboard);
visualViewport.addEventListener("scroll", fitKeyboard);

/* ---------- form pieces ---------- */

function check(label, checked, onChange) {
  const input = el("input", { type: "checkbox", checked });
  input.addEventListener("change", () => { onChange(input.checked); touch(); });
  return el("label", { className: "check" }, input, label);
}
/** Marks a node so goTo() can find it. */
function keyed(key, node) {
  node.dataset.key = key;
  return node;
}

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
/** Uploads a photo or font and returns what the content stores for it. */
async function store(file) {
  if (/\.woff2$/i.test(file.name)) return api("POST", "photos", file, "font/woff2");
  const { blob, width, height } = await shrink(file);
  return api("POST", `photos?w=${width}&h=${height}`, blob, blob.type);
}

function photoField(f, obj) {
  const image = el("img", { alt: "" });
  const removeButton = f.required ? null : button(f.standard ? "Use the original" : "Remove", () => { obj[f.key] = null; draw(); touch(); });
  const draw = () => {
    const p = obj[f.key];
    if (p) image.src = p.src.startsWith("/") ? "/admin" + p.src : "/" + p.src;
    else if (f.standard) image.src = f.standard; // what the site shows while this is empty
    else image.removeAttribute("src");
    if (removeButton) removeButton.hidden = !p;
  };
  draw();
  const input = el("input", { type: "file", accept: "image/jpeg,image/png,image/webp" });
  const status = statusLine();
  const take = (from) => upload(from, status, async (file) => {
    setPhoto(obj, f.key, await store(file));
    draw();
  });
  input.addEventListener("change", () => take(input));
  const wrapped = labelled(f.label, input, f.hint);
  wrapped.append(camera(take), status, ...(removeButton ? [removeButton] : []));
  return el("div", { className: f.standard ? "field photo wide" : "field photo" }, image, wrapped);
}

function fontField(f, obj) {
  const input = el("input", { type: "file", accept: ".woff2,font/woff2" });
  const status = statusLine();
  if (obj[f.key]) status.textContent = "A font is uploaded.";
  input.addEventListener("change", () => upload(input, status, async (file) => {
    obj[f.key] = (await store(file)).src;
  }));
  const wrapped = labelled(f.label, input, f.hint);
  wrapped.append(status);
  return wrapped;
}

/* ---------- fields from the schema ---------- */

/** One field. `changed(f)` runs after each edit, `redraw()` rebuilds the surrounding item. */
function field(f, obj, changed, redraw) {
  const put = (value) => { obj[f.key] = value; touch(); changed(f); };
  switch (f.kind) {
    case "photo": return photoField(f, obj);
    case "font": return fontField(f, obj);
    case "list": return el("div", { className: "field" }, el("h3", { textContent: f.label }), itemList(obj[f.key], f));
    case "bool": return check(f.label, obj[f.key], (on) => { obj[f.key] = on; changed(f); });
    case "select": return labelled(f.label, select(f.options, obj[f.key], put), f.hint);
    case "lines": {
      const input = el("textarea", { rows: 5, value: obj[f.key].join("\n") });
      input.addEventListener("input", () => put(input.value.split("\n").filter((line) => line.trim())));
      return labelled(f.label, input, f.hint);
    }
    case "colour": {
      const input = el("input", { type: "color", value: obj[f.key] || "#000000" });
      input.addEventListener("input", () => put(input.value));
      if (!f.optional) return labelled(f.label, input, f.hint);
      if (obj[f.key]) {
        const wrapped = labelled(f.label, input, f.hint);
        wrapped.append(button("Remove", () => { put(""); redraw(); }));
        return wrapped;
      }
      return el("div", { className: "field" }, button("Add a " + f.label.toLowerCase(), () => { put("#caa04a"); redraw(); }));
    }
    case "number": case "url": case "text": {
      const input = f.rows ? el("textarea", { rows: f.rows }) : el("input", { type: f.kind === "number" ? "number" : "text" });
      input.value = obj[f.key] ?? "";
      if (f.kind === "url") input.setAttribute("list", "links");
      if (f.code) { input.className = "code"; input.spellcheck = false; }
      input.addEventListener("input", () => put(f.kind === "number" && input.value !== "" ? Number(input.value) : input.value));
      return labelled(f.label, input, f.hint);
    }
  }
}

function fields(schema, obj, changed = () => {}, redraw = () => {}) {
  return el("div", { className: "fields" }, ...schema.filter((f) => !f.internal).map((f) => {
    const node = keyed(f.key, field(f, obj, changed, redraw));
    if (f.half) node.classList.add("half");
    return node;
  }));
}

/* ---------- lists of collapsible items ---------- */

const open = new WeakSet(); // items left open, so redraws don't close them
const nodes = new WeakMap(); // where each item is on screen, for goTo()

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
      const shift = (to) => {
        move(items, item, to);
        touch();
        redraw();
      };
      const up = button("Move up", () => shift(i - 1));
      const down = button("Move down", () => shift(i + 1));
      up.disabled = i === 0;
      down.disabled = i === items.length - 1;
      const remove = button("Remove", () => {
        if (!confirm(`Remove this ${options.noun}? It leaves the site when you publish.`)) return;
        items.splice(i, 1);
        touch();
        redraw();
      }, "danger");
      const node = el("details", { className: "item", open: open.has(item) }, summary);
      nodes.set(item, node);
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

/** One collapsible box around the settings in `obj`. */
function settingsBox(title, obj, ...children) {
  const node = el("details", { className: "item", open: open.has(obj) }, el("summary", { textContent: title }), el("div", {}, ...children));
  node.addEventListener("toggle", () => (node.open ? open.add(obj) : open.delete(obj)));
  nodes.set(obj, node);
  return node;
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

const currentPage = () => content.pages.find((p) => p.id === pageId) || content.pages[0];

function openPage(id) {
  pageId = id;
  newPage = true;
  draw();
  refreshPreview();
}

/** Suggestions for every link field: all pages, and the sections on them. */
function drawLinks() {
  $("links").replaceChildren(...content.pages.flatMap((p, i) => [
    ...(i ? [el("option", { value: "/" + p.slug, label: "Page: " + pageLabel(content, p) })] : [el("option", { value: "/", label: "Home page" })]),
    ...p.sections.filter((s) => s.type !== "ticker").map((s) => el("option", { value: "#" + s.id, label: `${pageLabel(content, p)}, ${sectionLabel(s)}` })),
  ]));
}

function sectionBody(section, retitle) {
  const type = SECTIONS[section.type];
  const body = fields(type.fields, section, () => { retitle(); drawLinks(); });
  const hide = check("Hide this section", section.hidden, (on) => { section.hidden = on; retitle(); });
  return el("div", {}, type.note && hint(type.note), body, hide,
    section.type !== "ticker" && hint(`To link here, use #${section.id}`),
    section.type === "guitars" && hint("The guitars themselves are under Guitars in the menu."));
}

function pagesPanel() {
  const page = currentPage();
  const home = page === content.pages[0];
  const optionLabel = (p) => pageLabel(content, p) + (p.hidden ? " (hidden)" : "");
  const picker = labelled("Page you are editing", select(content.pages.map((p) => [p.id, optionLabel(p)]), page.id, openPage));
  const newPageButton = keyed("addPage", button("Add a page", () => {
    const added = addPage(content);
    touch();
    openPage(added.id);
  }));

  const relabel = () => {
    picker.querySelector(`option[value="${page.id}"]`).textContent = optionLabel(page);
    drawLinks();
  };
  const seoLink = button("Google title and description", () => goTo({ area: "seo", items: [page] }));
  const inside = [];
  if (!home) {
    const slug = el("input", { type: "text", value: page.slug });
    slug.addEventListener("change", () => {
      setSlug(content, page, slug.value);
      slug.value = page.slug;
      touch();
      drawLinks();
    });
    inside.push(
      fields(PAGE.filter((f) => f.key === "title"), page, relabel),
      labelled("Address", slug, "What comes after dcruzguitars.com/ (small letters, numbers and dashes)."),
      check("Hide this page from visitors", page.hidden, (on) => { page.hidden = on; relabel(); }),
      row(
        button("Add to the menu", () => {
          if (!addToMenu(content, page)) { say("saveMessage", "This page is already in the menu."); return; }
          touch();
          draw();
        }),
        seoLink,
        button("Delete this page", () => {
          if (!confirm(`Delete “${pageLabel(content, page)}” and everything on it? It leaves the site when you publish.`)) return;
          removePage(content, page);
          touch();
          openPage(content.pages[0].id);
        }, "danger"),
      ),
    );
  }
  const settings = home ? row(seoLink) : settingsBox("Page title, address and visibility", page, ...inside);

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
    const section = addSection(content, page, type);
    if (!section) {
      say("saveMessage", `This page already has a “${SECTIONS[type].label}” section.`, true);
      return;
    }
    open.add(section);
    scrollTarget = section.id;
    touch();
    draw();
  });
  return [
    hint("Click anything in the preview to jump to its settings, or open a section below."),
    picker, row(newPageButton), settings,
    settingsBox("Menu (top of every page)", content.site, fields(SITE, content.site)),
    heading("Sections on this page"), box, keyed("addSection", el("div", { className: "addbar" }, choice, add)),
    heading("Bottom of every page"),
    settingsBox("Footer", content.footer, fields(FOOTER, content.footer), hint("The email, phone and social links there come from Contact.")),
  ];
}

/* ---------- the other areas ---------- */

function guitarsPanel() {
  const f = {
    noun: "guitar",
    title: (g) => `${g.name || "New guitar"}${g.price === "" ? "" : ` · CA$${Number(g.price).toLocaleString("en-US")}`}${g.hidden ? " (hidden)" : ""}`,
    empty: "No guitars yet.",
    body: (g, retitle, redraw) => fields(GUITAR, g, (changed) => {
      retitle();
      if (changed.key === "featured" && g.featured) {
        onlyFeatured(content, g);
        redraw();
      }
    }, redraw),
  };
  const { box, redraw } = listBox(content.guitars, f);
  const add = button("Add a guitar", () => {
    const guitar = addGuitar(content);
    open.add(guitar);
    touch();
    redraw();
    box.lastElementChild.querySelector("input").focus();
  });
  return [hint("This order is used by the picker in the hero. The guitars grid always runs from lowest to highest price."), box, keyed("addGuitar", row(add))];
}

/** Buttons that put parts of the original site back into the draft. */
function resetButton(label, question, apply, className) {
  return button(label, () => {
    if (!confirm(`${question} This changes the draft only: check the preview, then publish.`)) return;
    apply(structuredClone(defaults));
    touch();
    view(null);
    openPage(content.pages[0].id);
    say("saveMessage", "Reset in the draft.");
  }, className);
}

function brandPanel() {
  const part = (...kinds) => fields(THEME.filter((f) => kinds.includes(f.kind)), content.theme);
  return [
    heading("Logo"), part("photo"),
    heading("Colours"), part("colour"),
    heading("Fonts"), part("select", "font"),
    row(resetButton("Put the original logo, colours and fonts back", "Reset the brand?", (d) => { content.theme = d.theme; })),
  ];
}

const seoPanel = () => [
  hint("How each page looks in Google results, in the browser tab, and when someone shares a link."),
  ...content.pages.map((page) => settingsBox(pageLabel(content, page) + (page.hidden ? " (hidden)" : ""), page, fields(PAGE, page, drawLinks))),
];

function historyArea() {
  return [
    ...historyPanel({
      view,
      hasDraft: () => hasDraft || dirty,
      change: (path, body, message) => finish(async () => {
        await saveDraft();
        replaceContent(await api("POST", path, JSON.stringify({ version, ...body })));
        say("saveMessage", message);
      }),
    }),
    heading("Start over"),
    keyed("reset", el("div", {}, hint("Go back to the original site, in part or completely. Nothing changes for visitors until you publish."),
      row(
        resetButton("Reset the home page", "Put the home page back to its original sections and text?", (d) => { content.pages[0] = d.pages[0]; }),
        resetButton("Reset menu and footer", "Reset the menu and footer?", (d) => { content.site = d.site; content.footer = d.footer; }),
        resetButton("Reset everything to default", "Reset the whole site, including guitars, contact details and added pages?", (d) => { content = d; }, "danger"),
      ))),
  ];
}

const assistant = assistantPanel({
  preview: () => show("preview"),
  upload: store,
  async send(messages, files, onProgress) {
    if (busy || uploads) throw new Error("Another change is still being saved. Try again in a moment.");
    let answer;
    showGuide(false);
    await finish(async () => {
      await saveDraft();
      if (viewing) view(null);
      let seen = version;
      answer = await stream("assistant", JSON.stringify({ version, messages, files }), (event) => {
        if (event.version === seen) return;
        seen = event.version;
        ({ version, hasDraft, content } = event);
        dirty = false;
        if (!event.reply) onProgress(event.changes);
        say("saveMessage", "Draft saved. Not on the website until you publish.");
        showChange(event.changes.at(-1)?.path ?? "");
      });
    }, { rethrow: true, chatting: true });
    return answer;
  },
});

/** Shows the page and section where something changed in the preview. */
function showChange(path) {
  const [, page, section] = /^pages\.([^.]+)(?:\.sections\.([^.]+))?/.exec(path) ?? [];
  if (content.pages.some((p) => p.id === page) && page !== pageId) { pageId = page; newPage = true; }
  if (!content.pages.some((p) => p.id === pageId)) { pageId = content.pages[0].id; newPage = true; }
  scrollTarget = section ?? (path.startsWith("guitars") ? "guitars" : "");
  refreshPreview();
}

const HELP = {
  assistant: "The quickest way to change something. Tell it what you want, such as “set this as the logo”, and add pictures. It only changes the draft.",
  enquiries: "Every message from the contact form. They are emailed too, and always kept here.",
  pages: "The words, photos and order of everything on each page, plus the menu at the top and the footer at the bottom. You can add, hide and delete pages and sections here.",
  brand: "The logo, the colours and the fonts, for the whole site at once.",
  guitars: "Every guitar with its photo, price and details. Tick “Hide from the website” when one is sold.",
  contact: "The email, phone, location and social links shown on the website.",
  seo: "The title and short text people see in Google and when they share a link.",
  history: "Every edit and every published version. Look at an old one, compare it, bring it back, or start over from the original site.",
};
const helpPanel = () => [
  heading("How it works"),
  el("ol", { className: "steps" }, ...[
    "Ask the Assistant for a change, in your own words. It is the first thing you see when you sign in.",
    "Or change it yourself: click it in the preview, find it in the menu, or type a word like “logo” in the search box.",
    "Either way it is saved as a draft right away. Only people who can sign in here see it.",
    "Check the preview in Desktop and Mobile, then press Publish to put it on the website.",
    "Changed your mind? “Discard draft” goes back to what is live, and History has every older version.",
  ].map((textContent) => el("li", { textContent }))),
  heading("What is where"),
  ...Object.entries(HELP).map(([name, text]) => el("div", { className: "help" }, button(AREAS[name].label, () => goTo({ area: name })), el("p", { textContent: text }))),
  row(button("Show the welcome guide again", () => { showGuide(true); scrollTo(0, 0); })),
];

const AREAS = {
  assistant: { label: "Assistant", detail: "Ask for a change", panel: () => assistant.nodes },
  enquiries: {
    label: "Enquiries",
    get detail() { return unseen ? `${unseen} new` : "Messages from visitors"; },
    panel: () => enquiriesPanel({ unseen: (count) => { unseen = count; showUnseen(); } }),
  },
  pages: { label: "Pages & Sections", panel: pagesPanel },
  brand: { label: "Brand", detail: "Logo, colours, fonts", panel: brandPanel },
  guitars: { label: "Guitars", panel: guitarsPanel },
  contact: { label: "Contact", panel: () => [fields(CONTACT, content.contact)] },
  seo: { label: "SEO", detail: "Google and sharing", panel: seoPanel },
  history: { label: "History", detail: "Old versions, undo", panel: historyArea },
  help: { label: "Help", panel: helpPanel },
};

const showUnseen = () => { document.querySelector('#areas [data-area="enquiries"] small').textContent = AREAS.enquiries.detail; };
function draw() {
  $("areas").replaceChildren(...Object.entries(AREAS).map(([name, { label, detail }]) => {
    const node = button("", () => { goTo({ area: name }); });
    node.append(el("span", { textContent: label }), ...(detail ? [el("small", { textContent: detail })] : []));
    node.dataset.area = name;
    if (name === area) node.setAttribute("aria-current", "page");
    return node;
  }));
  drawLinks();
  $("areaTitle").textContent = AREAS[area].label;
  $("fields").replaceChildren(...AREAS[area].panel());
  $("editor").dataset.area = area; // the chat fills the screen, the forms scroll
  lockPanel();
  if (area === "assistant") assistant.focus();
}
/** While something is being saved the forms are locked. The chat stays usable while it works. */
function lockPanel() {
  $("panel").inert = busy && !(chatting && area === "assistant");
}

/**
 * Opens a part of the editor and points at one setting. target: { area, page, items, key }:
 * the page to edit, the collapsed items to open (outermost first), and the field to focus.
 */
function goTo({ area: name, page, items = [], key }) {
  const otherPage = page && page !== pageId && content.pages.some((p) => p.id === page);
  if (otherPage) { pageId = page; newPage = true; }
  area = name;
  items.forEach((item) => open.add(item));
  show("editor");
  draw();
  if (name !== "history" && viewing) view(null);
  else if (otherPage) refreshPreview();
  const host = items.length ? nodes.get(items.at(-1)) : $("fields");
  const node = (key && host?.querySelector(`[data-key="${key}"]`)) || (items.length ? host : null);
  if (!node) { scrollTo(0, 0); return; }
  node.scrollIntoView({ block: node.offsetHeight > innerHeight / 2 ? "start" : "center", behavior: "instant" });
  (node.matches("details") ? node.querySelector("summary") : node.querySelector("input, textarea, select, button"))?.focus({ preventScroll: true });
  node.classList.add("found");
  setTimeout(() => node.classList.remove("found"), 2500);
}

/* ---------- search ---------- */

function drawResults() {
  const query = $("search").value.trim();
  const found = content && query ? search(content, query) : [];
  $("results").hidden = !query;
  $("results").replaceChildren(...found.map((entry) => {
    const node = button("", () => { $("search").value = ""; drawResults(); goTo(entry.go); });
    node.append(el("span", { textContent: entry.label }), el("small", { textContent: entry.where }));
    return el("li", {}, node);
  }), ...(found.length || !query ? [] : [el("li", { className: "hint", textContent: "Nothing found. Try another word, or ask the Assistant." })]));
  say("searchStatus", query ? `${found.length} results` : "");
}
$("search").addEventListener("input", drawResults);
$("searchBox").addEventListener("keydown", (event) => {
  const options = [...$("results").querySelectorAll("button")];
  const at = options.indexOf(document.activeElement);
  if (event.key === "Escape") { $("search").value = ""; drawResults(); $("search").focus(); }
  else if (event.key === "Enter" && at < 0) { event.preventDefault(); options[0]?.click(); }
  else if (event.key === "ArrowDown") { event.preventDefault(); options[Math.min(at + 1, options.length - 1)]?.focus(); }
  else if (event.key === "ArrowUp") { event.preventDefault(); (at > 0 ? options[at - 1] : $("search")).focus(); }
});
document.addEventListener("click", (event) => { if (!event.target.closest("#searchBox")) $("results").hidden = true; });
$("search").addEventListener("focus", drawResults);

/* ---------- first-run guide ---------- */

const GUIDE_KEY = "dcruz-guide-seen";
function showGuide(on) {
  $("guide").hidden = !on;
  try { if (on) localStorage.removeItem(GUIDE_KEY); else localStorage.setItem(GUIDE_KEY, "1"); } catch { /* private window */ }
}
$("guideDone").addEventListener("click", () => showGuide(false));
try { $("guide").hidden = localStorage.getItem(GUIDE_KEY) === "1"; } catch { /* private window */ }

/* ---------- files dropped anywhere go to the Assistant ---------- */

// Without this a missed drop would replace the editor with the picture.
const carriesFiles = (event) => event.dataTransfer?.types.includes("Files");
addEventListener("dragover", (event) => {
  if (!carriesFiles(event) || event.target.matches?.('input[type="file"]')) return;
  event.preventDefault();
  document.body.classList.toggle("dropping", Boolean(content));
});
addEventListener("dragleave", (event) => { if (!event.relatedTarget) document.body.classList.remove("dropping"); });
addEventListener("drop", (event) => {
  document.body.classList.remove("dropping");
  if (!carriesFiles(event) || event.target.matches?.('input[type="file"]')) return;
  event.preventDefault();
  if (!content || busy) return;
  const files = [...event.dataTransfer.files];
  if (area !== "assistant") goTo({ area: "assistant" });
  assistant.add(files);
});

/* ---------- publish, discard, sign out ---------- */

/** Takes over the content the server answered with, after it changed there. */
function replaceContent(state) {
  ({ version, hasDraft, content } = state);
  dirty = false;
  newPage = !content.pages.some((p) => p.id === pageId);
  if (newPage) pageId = content.pages[0].id;
  viewing = null;
  draw();
  viewChanged();
}

/** Runs one change on the server with the form locked. `rethrow` lets the caller report the error. */
async function finish(action, { rethrow = false, chatting: byChat = false } = {}) {
  if (busy || uploads) return;
  busy = true;
  chatting = byChat;
  lockPanel();
  buttons();
  try {
    await action();
  } catch (err) {
    if (!rethrow) say("saveMessage", err.message, true);
    if (err.status === 401) signedOut(err.message);
    if (rethrow) throw err;
  } finally {
    busy = chatting = false;
    lockPanel();
    buttons();
    if (byChat && area !== "assistant") draw(); // the forms still show what was there before
  }
}

$("editor").addEventListener("submit", (event) => event.preventDefault()); // Enter must not publish
$("publish").addEventListener("click", async () => {
  if (busy || uploads) return;
  let answer;
  try {
    if (nameGuitars(content)) dirty = true;
    await saveDraft();
    const { changes } = await api("GET", "compare?version=draft");
    answer = await confirmPublish({
      title: "Publish your changes?", text: "The website is updated right away. You can go back to any older version in History.",
      changes: changes.length ? changeList(changes, 12) : hint("Nothing is different from the live site."), action: "Publish now",
    });
  } catch (err) {
    say("saveMessage", err.message, true);
    if (err.status === 401) signedOut(err.message);
  }
  if (!answer) return;
  finish(async () => {
    say("saveMessage", "Publishing…");
    const state = await api("POST", "publish", JSON.stringify({ version, note: answer.note }));
    ({ version, hasDraft } = state);
    say("saveMessage", "Published. The website is updated.");
    if (area === "history") draw();
  });
});

$("discard").addEventListener("click", () => {
  if (!confirm("Discard the draft and go back to what is live? The discarded draft stays in the History.")) return;
  finish(async () => {
    clearTimeout(timer);
    dirty = false;
    if (saving) await saving;
    replaceContent(await api("POST", "discard", JSON.stringify({ version })));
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
    unseen = state.unseen;
    if (content) showUnseen();
    if (!content) {
      ({ content, version, hasDraft, defaults } = state);
      viewing = null;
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
