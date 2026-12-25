// The site editor. `content` is the single source of truth: inputs write straight into it,
// and lists are redrawn from it when items are added, moved or removed. Every edit is
// saved to the server-side draft, which the preview renders. Visitors see it on Publish.
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  let content = null;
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

  function refreshPreview() {
    if (loading) { stale = true; return; }
    loading = true;
    const next = frames[1 - front];
    next.onload = () => {
      const from = frames[front].contentWindow;
      try { next.contentWindow.scrollTo({ top: from.scrollY, behavior: "instant" }); } catch { /* not loaded yet */ }
      frames[front].classList.remove("current");
      next.classList.add("current");
      front = 1 - front;
      frames[front].inert = false;
      frames[1 - front].inert = true;
      loading = false;
      if (stale) { stale = false; refreshPreview(); }
    };
    next.contentWindow.location.replace("/admin/preview");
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
  function field(label, input, hint) {
    input.id = "f" + nextId++;
    const note = hint && el("p", { className: "hint", id: input.id + "h", textContent: hint });
    if (note) input.setAttribute("aria-describedby", note.id);
    return el("div", { className: "field" }, el("label", { htmlFor: input.id, textContent: label }), input, note);
  }
  function text(label, obj, key, { hint, rows, type = "text", onInput } = {}) {
    const input = rows ? el("textarea", { rows }) : el("input", { type });
    input.value = obj[key] ?? "";
    input.addEventListener("input", () => {
      obj[key] = type === "number" && input.value !== "" ? Number(input.value) : input.value;
      touch();
      if (onInput) onInput();
    });
    return field(label, input, hint);
  }
  function check(label, checked, onChange) {
    const input = el("input", { type: "checkbox", checked });
    input.addEventListener("change", () => { onChange(input.checked); touch(); });
    return el("label", { className: "check" }, input, label);
  }
  const button = (label, onClick, className = "") => {
    const b = el("button", { type: "button", textContent: label, className });
    b.addEventListener("click", onClick);
    return b;
  };
  const grid = (...children) => el("div", { className: "grid" }, ...children);
  const hint = (textContent) => el("p", { className: "hint", textContent });

  /* ---------- photos ---------- */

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

  function photo(label, current, onUploaded, hintText) {
    const image = el("img", { alt: "" });
    const show = (p) => { if (p) image.src = p.src.startsWith("/") ? "/admin" + p.src : "/" + p.src; };
    show(current);
    const input = el("input", { type: "file", accept: "image/jpeg,image/png,image/webp" });
    const status = el("p", { className: "message" });
    status.setAttribute("role", "status");
    const setStatus = (message, isError) => {
      status.textContent = message;
      status.classList.toggle("error", Boolean(isError));
    };
    input.addEventListener("change", async () => {
      const file = input.files[0];
      if (!file) return;
      uploads++;
      buttons();
      setStatus("Uploading…");
      try {
        const { blob, width, height } = await shrink(file);
        const uploaded = await api("POST", `photos?w=${width}&h=${height}`, blob, blob.type);
        onUploaded(uploaded);
        show(uploaded);
        touch();
        setStatus("Uploaded to the draft.");
      } catch (err) {
        setStatus(err.message, true);
        if (err.status === 401) signedOut(err.message);
      } finally {
        input.value = "";
        uploads--;
        buttons();
      }
    });
    const wrapped = field(label, input, hintText);
    wrapped.append(status);
    return el("div", { className: "field photo" }, image, wrapped);
  }

  /* ---------- lists ---------- */

  /** An editable list of collapsible items. `draw(item, retitle)` returns the item's fields. */
  function list(items, { addLabel, empty, title, blank, draw, noun }) {
    const box = el("div");
    const redraw = (openItem) => {
      box.replaceChildren(...items.map((item, i) => {
        const summary = el("summary", { textContent: title(item) });
        const move = (to) => {
          items.splice(i, 1);
          items.splice(to, 0, item);
          touch();
          redraw(item);
        };
        const up = button("Move up", () => move(i - 1));
        const down = button("Move down", () => move(i + 1));
        up.disabled = i === 0;
        down.disabled = i === items.length - 1;
        const remove = button("Remove", () => {
          if (!confirm(`Remove this ${noun}? It leaves the site when you publish.`)) return;
          items.splice(i, 1);
          touch();
          redraw();
        }, "danger");
        const node = el("details", { className: "item", open: item === openItem }, summary,
          el("div", {}, ...draw(item, () => { summary.textContent = title(item); }, () => redraw(item)),
            el("div", { className: "row" }, up, down, remove)));
        return node;
      }), items.length ? "" : hint(empty));
    };
    redraw();
    const add = button(addLabel, () => {
      const item = blank();
      items.push(item);
      touch();
      redraw(item);
      const first = box.querySelector("details[open] input, details[open] textarea");
      if (first) first.focus();
    });
    return el("div", {}, box, el("div", { className: "row" }, add));
  }

  function newId(name) {
    const base = "g-" + (name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "guitar");
    let id = base;
    for (let n = 2; content.guitars.some((g) => g.id === id); n++) id = `${base}-${n}`;
    return id;
  }

  function guitarFields(g, retitle, redraw) {
    const category = el("select", {}, ...[["partscaster", "Partscaster"], ["custom", "Custom"], ["vintage", "Vintage"]]
      .map(([value, label]) => el("option", { value, textContent: label })));
    category.value = g.category;
    category.addEventListener("change", () => { g.category = category.value; touch(); });

    const specs = el("textarea", { rows: 4, value: g.specs.join("\n") });
    specs.addEventListener("input", () => { g.specs = specs.value.split("\n").filter((s) => s.trim()); touch(); });

    return [
      photo("Photo", g.photo, (p) => { g.photo = p; g.hero = null; }, "A tall photo of the whole guitar on a plain or transparent background looks best."),
      text("Photo description", g, "alt", { hint: "For people who can’t see the photo, e.g. “Candy-red T-style electric guitar”." }),
      grid(
        text("Name", g, "name", { onInput: retitle }),
        text("Price (CA$)", g, "price", { type: "number", onInput: retitle }),
        field("Category", category),
        text("Label", g, "tag", { hint: "The small tag above the name." }),
      ),
      text("Description", g, "description", { rows: 3 }),
      field("Details", specs, "One per line."),
      grid(
        text("Finish name", g, "finish"),
        text("Finish colour", g, "swatch", { type: "color" }),
        text("Glow behind the guitar", g, "glow", { type: "color" }),
      ),
      check("Two-colour finish", Boolean(g.swatch2), (on) => { g.swatch2 = on ? "#caa04a" : ""; redraw(); }),
      g.swatch2 && text("Second finish colour", g, "swatch2", { type: "color" }),
      check("Featured (the large one at the top of the catalogue)", g.featured, (on) => {
        content.guitars.forEach((other) => { other.featured = false; });
        g.featured = on;
        redraw();
      }),
      check("Hide from the website", g.hidden, (on) => { g.hidden = on; retitle(); }),
    ];
  }

  /* ---------- the form ---------- */

  function draw() {
    const c = content;
    const sections = [
      ["Hero",
        text("Small line above the headline", c.hero, "eyebrow"),
        text("Headline", c.hero, "title", { hint: "Put *stars* around words to show them in italics." }),
        text("Text", c.hero, "lede", { rows: 4 })],
      ["About",
        text("Headline", c.about, "title"),
        text("Text", c.about, "body", { rows: 9, hint: "Leave an empty line between paragraphs." }),
        text("Closing line", c.about, "tagline", { rows: 2 }),
        photo("Photo", c.about.photo, (p) => { c.about.photo = p; }, "Shown as a square. The current photo’s credit line disappears when you replace it."),
        text("Photo description", c.about, "alt")],
      ["Guitars",
        hint("This order is used for the picker at the top of the page. The catalogue itself always runs from lowest to highest price."),
        list(c.guitars, {
          noun: "guitar", addLabel: "Add a guitar", empty: "No guitars yet.",
          title: (g) => `${g.name || "New guitar"}${g.price === "" ? "" : ` · CA$${Number(g.price).toLocaleString("en-US")}`}${g.hidden ? " · hidden" : ""}`,
          blank: () => ({ id: "", name: "", category: "custom", tag: "Custom Build", price: "", description: "", specs: [], finish: "", swatch: "#c79a56", swatch2: "", glow: "#d8b26a", photo: null, hero: null, alt: "", featured: false, hidden: false }),
          draw: guitarFields,
        })],
      ["Starting prices",
        hint("Quoted in several places on the page. These don’t change by themselves when you edit a guitar’s price."),
        grid(
          text("Partscasters from (CA$)", c.pricing, "partscasterFrom", { type: "number" }),
          text("Custom builds from (CA$)", c.pricing, "customFrom", { type: "number" }),
          text("Custom builds up to (CA$)", c.pricing, "customTo", { type: "number" }),
        )],
      ["Testimonials",
        list(c.testimonials, {
          noun: "testimonial", addLabel: "Add a testimonial", empty: "None yet, so this section is not shown on the site.",
          title: (t) => t.name || "New testimonial", blank: () => ({ quote: "", name: "" }),
          draw: (t, retitle) => [
            text("Quote", t, "quote", { rows: 4, hint: "Quotation marks are added for you." }),
            text("Name and place", t, "name", { onInput: retitle }),
          ],
        })],
      ["Ordering terms",
        text("What to expect", c, "ordering", { rows: 4, hint: "Build time, deposit, shipping. Shown beside the enquiry form. Leave empty to show nothing." })],
      ["Contact",
        text("Email", c.contact, "email", { type: "email", hint: "Enquiries from the form go to this address." }),
        text("Phone", c.contact, "phone", { type: "tel", hint: "Optional." }),
        text("Location", c.contact, "location"),
        text("Services line", c.contact, "services")],
      ["Social links",
        list(c.social, {
          noun: "link", addLabel: "Add a link", empty: "None yet.",
          title: (s) => s.label || "New link", blank: () => ({ label: "", url: "" }),
          draw: (s, retitle) => [
            text("Name", s, "label", { onInput: retitle, hint: "e.g. Instagram" }),
            text("Link", s, "url", { type: "url", hint: "The full address, starting with https://" }),
          ],
        })],
    ];
    const slug = (name) => name.toLowerCase().replace(/ /g, "-");
    $("sections").replaceChildren(...sections.map(([name]) => el("a", { href: "#" + slug(name), textContent: name })));
    $("fields").replaceChildren(...sections.map(([name, ...fields]) =>
      el("fieldset", { id: slug(name) }, el("legend", { textContent: name }), ...fields)));
  }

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

  $("editor").addEventListener("submit", (event) => {
    event.preventDefault();
    finish(async () => {
      if ($("publish").disabled && !hasDraft && !dirty) return;
      for (const g of content.guitars) {
        if (!g.id && g.name.trim()) { g.id = newId(g.name); dirty = true; }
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
        ({ content, version, hasDraft } = state);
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
})();
