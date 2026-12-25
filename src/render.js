// Draws a page from the stored content. index.html supplies the frame (head, header, footer,
// quick view); everything inside <main> is built here, one function per section type.
import { FONTS, ICONS } from "../admin/schema.js";
import DEFAULTS from "./default.json";

const ORIGIN = "https://dcruzguitars.com";
const WORKSHOP_PHOTO = "assets/dcruz-workshop.webp"; // CC BY-SA: its credit line must stay with it

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const html = { html: true };
const money = (n) => `CA$${n.toLocaleString("en-US")}`;
/** Headlines may mark *emphasis*, shown in the italic display face. */
const headline = (s) => esc(s).replace(/\*([^*]+)\*/g, "<em>$1</em>").replace(/\n/g, "<br>");
const lines = (s) => esc(s).replace(/\n/g, "<br>");
const absolute = (src) => `${ORIGIN}/${src.replace(/^\//, "")}`;
const delay = (i, max = 5) => (i ? ` delay-${Math.min(i, max)}` : "");
const newTab = (url) => (/^https:/i.test(url) && !url.startsWith(`${ORIGIN}/`) ? ' target="_blank" rel="noopener"' : "");
export const pagePath = (page) => `/${page.slug}`;

const ARROW = '<svg class="icon" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M4 10h12m0 0-5-5m5 5-5 5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const stroked = (icon) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${ICONS[icon][1]}</svg>`;

/* ---------- text with light markup ---------- */

function inline(text, ctx) {
  // Links first, on the raw text, so the URL is checked before anything is escaped.
  return text.split(/(\[[^\]\n]+\]\([^\s)]+\))/).map((part) => {
    const match = /^\[([^\]\n]+)\]\(([^\s)]+)\)$/.exec(part);
    if (match && ctx.isLink(match[2])) return `<a href="${esc(ctx.link(match[2]))}"${newTab(match[2])}>${esc(match[1])}</a>`;
    return esc(part).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/\*([^*\n]+)\*/g, "<em>$1</em>").replace(/\n/g, "<br>");
  }).join("");
}

function rich(text, className, ctx) {
  const attr = className ? ` class="${className}"` : "";
  return text.split(/\n\s*\n/).filter((block) => block.trim()).map((block) => {
    const rows = block.trim().split("\n");
    if (rows.every((row) => /^[-•] /.test(row))) return `<ul${attr}>${rows.map((row) => `<li>${inline(row.slice(2), ctx)}</li>`).join("")}</ul>`;
    return `<p${attr}>${inline(block.trim(), ctx)}</p>`;
  }).join("");
}

/* ---------- pieces shared by sections ---------- */

const eyebrow = (s, ctx, className = "") =>
  (s.eyebrow ? `<p class="eyebrow${className}"><span class="sec-idx" aria-hidden="true">${ctx.number()}</span>${esc(s.eyebrow)}</p>` : "");

/** The first headline on a page without a hero is its <h1>, styled like the other headlines. */
function heading(s, ctx, attrs = "", className = "") {
  if (!s.title) return "";
  const first = ctx.takeH1();
  const classes = [first && "page-title", className].filter(Boolean).join(" ");
  const tag = first ? "h1" : "h2";
  return `<${tag}${classes ? ` class="${classes}"` : ""}${attrs}>${headline(s.title)}</${tag}>`;
}

function head(s, ctx, attrs) {
  if (!s.eyebrow && !s.title && !s.lede) return "";
  return `<div class="section-head reveal">${eyebrow(s, ctx)}${heading(s, ctx, attrs)}${s.lede ? `<p class="section-lede">${lines(s.lede)}</p>` : ""}</div>`;
}

const buttonLink = (label, link, className, ctx, extra = "") =>
  (label && link ? `<a href="${esc(ctx.link(link))}"${newTab(link)} class="btn ${className}">${esc(label)}${extra}</a>` : "");
const cta = (s, ctx) => {
  const link = buttonLink(s.buttonLabel, s.buttonLink, "btn-outline", ctx);
  return link && `<p class="build-cta reveal">${link}</p>`;
};
const wrap = (s, inner, attrs = "") =>
  `<section class="section${s.tint ? " section-alt" : ""}" id="${s.id}"${attrs}><div class="container">${inner}</div></section>`;

/* ---------- guitars ---------- */

// The admin's order drives the hero picker; the catalogue runs from lowest to highest price.
const visible = (c) => c.guitars.filter((g) => !g.hidden);
const byPrice = (guitars) => [...guitars].sort((a, b) => a.price - b.price);
const model = (g) => `${g.name} (${money(g.price)})`;
const shortName = (g) => g.name.split(" — ")[0];
const specs = (g) => `<ul class="specs">${g.specs.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>`;

function photoAttrs(p, sizes) {
  const srcset = p.small ? ` srcset="${esc(p.small.src)} ${p.small.width}w, ${esc(p.src)} ${p.width}w" sizes="${sizes}"` : "";
  return `src="${esc(p.src)}"${srcset} data-full="${esc(p.src)}" loading="lazy" decoding="async" width="${p.width}" height="${p.height}"`;
}

function featureHtml(g, ctx) {
  return `<article class="feature reveal" data-cat="${g.category}" id="${g.id}">
    <div class="feature-media"><img ${photoAttrs(g.photo, "(max-width: 820px) 100px, 155px")} alt="${esc(g.alt)}"></div>
    <div class="feature-body">
      <span class="tag">${esc(g.tag)}</span>
      <h3>${esc(g.name)}</h3>
      <p>${esc(g.description)}</p>
      ${specs(g)}
      <div class="feature-foot">
        <span class="price">${money(g.price)}</span>
        <a href="${esc(ctx.link("#enquire"))}" class="btn btn-primary" data-model="${esc(model(g))}">Commission a build</a>
      </div>
    </div>
  </article>`;
}

function cardHtml(g, i, ctx) {
  const delay = i ? ` delay-${Math.min(i, 5)}` : "";
  return `<article class="card reveal${delay}" data-cat="${g.category}" id="${g.id}">
    <div class="card-visual"><img class="card-guitar" ${photoAttrs(g.photo, "115px")} alt="${esc(g.alt)}"></div>
    <div class="card-body">
      <span class="tag">${esc(g.tag)}</span>
      <h3>${esc(g.name)}</h3>
      <p>${esc(g.description)}</p>
      ${specs(g)}
      <div class="card-foot"><span class="price">${money(g.price)}</span><a href="${esc(ctx.link("#enquire"))}" class="text-link" data-model="${esc(model(g))}" aria-label="Enquire about the ${esc(g.name)}">Enquire${ARROW}</a></div>
    </div>
  </article>`;
}

function swatchHtml(g, i, ctx) {
  const on = i === 0;
  return `<button class="swatch${on ? " is-active" : ""}${g.swatch2 ? " swatch-split" : ""}" type="button" data-img="${esc((g.hero || g.photo).src)}" data-glow="${g.glow}" data-name="${esc(g.finish)}" data-guitar="${esc(shortName(g))}" data-target="${esc(ctx.link(`#${g.id}`))}" data-guitar-id="${g.id}" role="radio" aria-label="${esc(`${g.finish} — ${shortName(g)}`)}" aria-checked="${on}" tabindex="${on ? 0 : -1}"></button>`;
}

const FILTER = `<div class="filter-bar reveal">
  <span class="filter-label" id="filterLabel">Filter</span>
  <div class="filter-btns" role="radiogroup" aria-orientation="horizontal" aria-labelledby="filterLabel">
    <button class="filter-btn is-active" type="button" data-filter="all" role="radio" aria-checked="true" tabindex="0">All</button>
    <button class="filter-btn" type="button" data-filter="partscaster" role="radio" aria-checked="false" tabindex="-1">Partscasters</button>
    <button class="filter-btn" type="button" data-filter="custom" role="radio" aria-checked="false" tabindex="-1">Custom</button>
    <button class="filter-btn" type="button" data-filter="vintage" role="radio" aria-checked="false" tabindex="-1">Vintage</button>
  </div>
  <p class="filter-count" id="filterCount"></p>
</div>`;

/* ---------- section types ---------- */

const RENDER = {
  hero(s, ctx) {
    const guitars = s.showGuitars ? ctx.guitars : [];
    const [first] = guitars;
    const stats = s.stats.map((stat) => {
      const count = stat.value === "{count}";
      const value = count
        ? `<a class="stat-link" href="${esc(ctx.link("#guitars"))}" aria-label="See all ${ctx.guitars.length} guitars in the catalogue">${ctx.guitars.length}</a>`
        : esc(stat.value);
      return `<div><dt>${esc(stat.label)}</dt><dd>${value}</dd></div>`;
    }).join("");
    const image = first && (first.hero || first.photo);
    ctx.takeH1();
    return `<section class="hero" id="top">
      <div class="hero-glow" aria-hidden="true"></div>
      <div class="container hero-grid">
        <div class="hero-copy">
          ${s.eyebrow ? `<p class="eyebrow reveal">${esc(s.eyebrow)}</p>` : ""}
          <h1 class="reveal delay-1">${headline(s.title)}</h1>
          ${s.lede ? `<p class="lede reveal delay-2">${lines(s.lede)}</p>` : ""}
          <div class="hero-actions reveal delay-3">${buttonLink(s.buttonLabel, s.buttonLink, "btn-primary", ctx)}${buttonLink(s.button2Label, s.button2Link, "btn-outline", ctx, ARROW)}</div>
          ${stats ? `<dl class="hero-stats reveal delay-4">${stats}</dl>` : ""}
        </div>
        ${first ? `<div class="hero-visual">
          <div class="hero-disc" aria-hidden="true"></div>
          <div class="hero-stage" id="heroStage">
            <img class="hero-guitar" id="heroGuitar" src="${esc(image.src)}" fetchpriority="high" alt="${esc(`${shortName(first)} electric guitar in ${first.finish} finish`)}" width="${image.width}" height="${image.height}">
          </div>
          <div class="finish-picker" id="finishes">
            <span class="finish-label">Now showing: <span id="finishName">${esc(first.finish)}</span>
              <a class="finish-view" id="finishView" href="${esc(ctx.link(`#${first.id}`))}">View this guitar</a>
            </span>
            <div class="swatches" role="radiogroup" aria-orientation="horizontal" aria-label="Preview a catalogue guitar">${guitars.map((g, i) => swatchHtml(g, i, ctx)).join("")}</div>
          </div>
        </div>` : ""}
      </div>
    </section>`;
  },

  ticker(s) {
    if (!s.items.length) return "";
    const group = (copy) => `<div class="strip-inner${copy ? " strip-copy" : ""}"${copy ? ' aria-hidden="true"' : ""}>${s.items.map((item, i) =>
      `<span>${esc(item)}</span><span class="dot${i === s.items.length - 1 ? " strip-end-dot" : ""}"${copy ? "" : ' aria-hidden="true"'}></span>`).join("")}</div>`;
    return `<section class="strip" aria-label="D'Cruz at a glance">
      <button class="strip-pause" type="button" id="stripPause" aria-label="Pause scrolling ticker">
        <svg class="ic-pause" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><rect x="5" y="4" width="3.5" height="12" rx="1"/><rect x="11.5" y="4" width="3.5" height="12" rx="1"/></svg>
        <svg class="ic-play" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M6.5 4.5v11l9-5.5z"/></svg>
      </button>
      <div class="strip-track">${group(false)}${group(true).repeat(3)}</div>
    </section>`;
  },

  statement: (s) => `<section class="statement" id="${s.id}"${s.id === "promise" ? ' aria-label="The D\'Cruz promise"' : ""}>
    <div class="container">
      <p class="statement-line reveal">${headline(s.title)}</p>
      ${s.text ? `<p class="statement-kicker reveal delay-1">${esc(s.text)}</p>` : ""}
    </div>
  </section>`,

  text: (s, ctx) => wrap(s, `${head(s, ctx)}<div class="prose reveal">${rich(s.body, "", ctx)}</div>${cta(s, ctx)}`),

  story(s, ctx) {
    const workshop = s.photo.src === WORKSHOP_PHOTO;
    const srcset = workshop ? ' srcset="assets/dcruz-workshop-sm.webp 500w, assets/dcruz-workshop.webp 900w" sizes="(max-width: 900px) 420px, 340px"' : "";
    return `<section class="section${s.tint ? " section-alt" : ""}" id="${s.id}">
      <div class="container story-grid">
        <div class="story-visual reveal">
          <div class="story-frame"><img src="${esc(s.photo.src)}"${srcset} alt="${esc(s.alt)}" width="${s.photo.width}"${workshop ? ` height="${s.photo.height}"` : ""} loading="lazy" decoding="async"></div>
          ${workshop ? '<p class="story-credit">Workshop photo by <a href="https://commons.wikimedia.org/wiki/File:Guitar_Luthier_in_Workshop.jpg" target="_blank" rel="noopener noreferrer">Christian Ericksen</a> &middot; <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a></p>' : ""}
        </div>
        <div class="story-copy">
          ${eyebrow(s, ctx, " reveal")}
          ${heading(s, ctx, "", "reveal delay-1")}
          ${rich(s.body, "reveal delay-2", ctx)}
          ${s.tagline ? `<p class="story-tagline reveal delay-3">${esc(s.tagline)}</p>` : ""}
        </div>
      </div>
    </section>`;
  },

  gallery: (s, ctx) => wrap(s, `${head(s, ctx)}<ul class="gallery">${s.photos.map((p, i) => `<li class="reveal${delay(i % 3)}"><figure>
      <img src="${esc(p.photo.src)}" alt="${esc(p.alt)}" width="${p.photo.width}" height="${p.photo.height}" loading="lazy" decoding="async">
      ${p.caption ? `<figcaption>${esc(p.caption)}</figcaption>` : ""}</figure></li>`).join("")}</ul>`),

  guitars(s, ctx) {
    const featured = ctx.guitars.find((g) => g.featured);
    const cards = byPrice(ctx.guitars.filter((g) => g !== featured));
    return wrap(s, `${head(s, ctx, ' id="catalogueHeading"')}
      ${featured ? featureHtml(featured, ctx) : ""}
      ${s.showFilter && cards.length ? FILTER : ""}
      ${cards.length ? `<div class="cards">${cards.map((g, i) => cardHtml(g, i, ctx)).join("")}</div>` : ""}
      ${s.note ? `<p class="collection-note reveal">${lines(s.note)}</p>` : ""}`);
  },

  features: (s, ctx) => wrap(s, `${head(s, ctx)}<div class="why-grid">${s.items.map((item, i) => `<div class="why-item reveal${delay(i)}">
      <div class="why-icon" aria-hidden="true">${stroked(item.icon)}</div><h3>${esc(item.title)}</h3><p>${lines(item.text)}</p></div>`).join("")}</div>`),

  steps: (s, ctx) => wrap(s, `${head(s, ctx)}<ol class="steps">${s.items.map((item, i) => `<li class="step reveal${delay(i)}">
      <span class="step-num" aria-hidden="true">${String(i + 1).padStart(2, "0")}</span>
      <div class="step-icon" aria-hidden="true">${stroked(item.icon)}</div><h3>${esc(item.title)}</h3><p>${lines(item.text)}</p></li>`).join("")}</ol>${cta(s, ctx)}`),

  logos: (s) => `<section class="partners-section" id="${s.id}"${s.id === "partners" ? ' aria-label="Our partners"' : ""}>
    <div class="container">
      ${s.eyebrow ? `<p class="eyebrow partners-eyebrow reveal">${esc(s.eyebrow)}</p>` : ""}
      <ul class="partners reveal">${s.logos.map((l) => `<li><img src="${esc(l.photo.src)}" alt="${esc(l.alt)}" width="${l.photo.width}" height="${l.photo.height}" loading="lazy"></li>`).join("")}</ul>
    </div>
  </section>`,

  testimonials(s, ctx) {
    if (!s.items.length) return "";
    return wrap(s, `${head(s, ctx)}<ul class="testimonials">${s.items.map((t, i) => `<li class="testimonial reveal${delay(i % 3)}">
      <blockquote>“${lines(t.quote.replace(/^["“]+|["”]+$/g, ""))}”</blockquote>
      <p class="testimonial-attr">— ${esc(t.name)}</p></li>`).join("")}</ul>`);
  },

  contact: (s, ctx) => `<section class="section commission" id="enquire">
    <div class="container enquire-grid">
      <div class="enquire-copy reveal">
        ${eyebrow(s, ctx)}${heading(s, ctx)}
        ${s.lede ? `<p class="section-lede">${lines(s.lede)}</p>` : ""}
        ${s.points.length ? `<ul class="enquire-points">${s.points.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>` : ""}
        ${s.ordering ? `<p class="enquire-expect"><strong>What to expect:</strong> ${lines(s.ordering)}</p>` : ""}
      </div>
      <form class="enquire-form reveal delay-1" id="enquireForm" novalidate>
        <p class="form-required-note" id="formReq">All fields required.</p>
        <div class="field">
          <label for="ef-name">Name <span class="req" aria-hidden="true">*</span></label>
          <input id="ef-name" name="name" type="text" autocomplete="name" autocapitalize="words" required placeholder="Your name" aria-describedby="ef-name-err">
          <p class="field-error" id="ef-name-err" hidden>Please add your name.</p>
        </div>
        <div class="field">
          <label for="ef-email">Email <span class="req" aria-hidden="true">*</span></label>
          <input id="ef-email" name="email" type="email" inputmode="email" autocomplete="email" spellcheck="false" required placeholder="you@email.com" aria-describedby="ef-email-err">
          <p class="field-error" id="ef-email-err" hidden>Please enter a valid email address so we can reply.</p>
        </div>
        <div class="field">
          <label for="ef-msg">What are you after? <span class="req" aria-hidden="true">*</span></label>
          <textarea id="ef-msg" name="message" rows="4" required maxlength="800" enterkeyhint="enter" placeholder="e.g. a surf-green S-style with a killswitch" aria-describedby="ef-msg-err"></textarea>
          <p class="field-error" id="ef-msg-err" hidden>Tell us a little about what you&rsquo;re after.</p>
          <p class="char-count" id="msgCount" hidden></p>
        </div>
        <div class="field-extra" aria-hidden="true">
          <label for="ef-website">Leave this empty</label>
          <input id="ef-website" name="website" type="text" tabindex="-1" autocomplete="off">
        </div>
        <button type="submit" class="btn btn-primary btn-block" id="efSubmit">Send enquiry</button>
        <p class="form-note" id="formNote">No obligation. Your message comes straight to us, and we keep a copy so it can’t get lost.</p>
        <p class="form-alt">Rather write yourself? <a href="mailto:${esc(ctx.email)}?subject=Build%20enquiry">${esc(ctx.email)}</a></p>
      </form>
      ${ctx.anchors.has("guitars") ? `<p class="enquire-back reveal"><a href="#guitars" class="text-link"><svg class="icon" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M10 16V4m0 0 5 5m-5-5-5 5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>Back to the catalogue</a></p>` : ""}
    </div>
  </section>`,

  // Trusted markup from a signed-in admin. The page's CSP still blocks scripts.
  html: (s) => `<section class="section" id="${s.id}"><div class="container custom-html">${s.html}</div></section>`,
};

/* ---------- links between pages ---------- */

const shown = (page) => page.sections.filter((s) => !s.hidden);

/** Everything on a page that a #link can point at. */
function anchorsOf(page, guitars) {
  const sections = shown(page);
  const ids = new Set(sections.filter((s) => s.type !== "ticker" && !(s.type === "testimonials" && !s.items.length)).map((s) => s.id));
  if (sections.some((s) => s.type === "guitars")) guitars.forEach((g) => ids.add(g.id));
  return ids;
}

/** "#guitars" stays as it is on the page that has it, and becomes "/#guitars" elsewhere. */
function linker(page, pages, guitars) {
  const own = anchorsOf(page, guitars);
  return (url) => {
    if (!url.startsWith("#") || own.has(url.slice(1))) return url;
    const owner = pages.find((p) => p !== page && anchorsOf(p, guitars).has(url.slice(1)));
    return owner ? pagePath(owner) + url : url;
  };
}

/* ---------- the page ---------- */

/** The business for search engines. Only what visitors can read: `main` is the drawn page. */
function structuredData(source, c, main, guitars) {
  const data = JSON.parse(source);
  const [locality, region, country] = c.contact.location.split(",").map((part) => part.trim());
  const put = (key, value) => { if (value) data[key] = value; else delete data[key]; };
  put("description", c.pages[0].description);
  put("email", c.contact.email);
  put("telephone", c.contact.phone);
  put("address", locality && {
    "@type": "PostalAddress",
    addressLocality: locality,
    ...(region && { addressRegion: region }),
    ...(country && { addressCountry: country === "Canada" ? "CA" : country }),
  });
  put("sameAs", c.contact.social.length && c.contact.social.map((s) => s.link));
  if (!/Phil D(’|&#39;)Cruz/.test(main)) delete data.founder;
  put("priceRange", guitars.length && `${money(guitars[0].price)}–${money(guitars.at(-1).price)}`);
  put("makesOffer", guitars.length && guitars.map((g) => ({
    "@type": "Offer",
    priceCurrency: "CAD",
    price: String(g.price),
    url: `${ORIGIN}${g.path}#${g.id}`,
    itemOffered: { "@type": "Product", name: g.name, description: g.description, image: absolute(g.photo.src) },
  })));
  return JSON.stringify(data, null, 1).replace(/</g, "\\u003c");
}

function footerContact({ location, email, phone, services, social }) {
  return [
    location && esc(location),
    `<a href="mailto:${esc(email)}">${esc(email)}</a>`,
    phone && `<a href="tel:${phone.replace(/[^+\d]/g, "")}">${esc(phone)}</a>`,
    ...social.map((s) => `<a href="${esc(s.link)}" target="_blank" rel="noopener">${esc(s.label)} ↗</a>`),
    services && esc(services),
  ].filter(Boolean).map((item) => `<li>${item}</li>`).join("");
}

const setAttr = (name, value) => ({ element: (el) => { el.setAttribute(name, value); } });
const setHtml = (value) => ({ element: (el) => { el.setInnerContent(value, html); } });
const remove = { element: (el) => { el.remove(); } };

/** Logo and theme colour, also used on the 404 page. */
function brand(rewriter, theme, themeHref) {
  rewriter
    .on('link[rel="stylesheet"]', { element: (el) => { el.after(`<link rel="stylesheet" href="${themeHref}">`, html); } })
    .on('meta[name="theme-color"]', setAttr("content", theme.bg));
  if (isLight(theme.bg)) rewriter.on('meta[name="color-scheme"]', setAttr("content", "light"));
  if (theme.logo) {
    rewriter.on(".brand-logo", {
      element(el) {
        el.setAttribute("src", theme.logo.src);
        el.setAttribute("width", String(theme.logo.width));
        el.setAttribute("height", String(theme.logo.height));
      },
    });
  }
  return rewriter;
}

export function renderNotFound(response, { rev, content }) {
  return brand(new HTMLRewriter(), content.theme, `/theme.css?v=${rev}`).transform(response);
}

export function renderPage(template, page, { rev, content: c }, headers, isLink, preview = "") {
  const pages = c.pages.filter((p) => !p.hidden || p === page);
  const guitars = visible(c);
  const anchors = anchorsOf(page, guitars);
  const link = linker(page, pages, guitars);
  const sections = shown(page);
  let count = 0;
  let h1 = !sections.some((s) => s.type === "hero");
  const ctx = {
    guitars, anchors, link, isLink,
    email: c.contact.email,
    number: () => String(++count).padStart(2, "0"),
    takeH1: () => { const was = h1; h1 = false; return was; },
  };
  // In the preview each section says which one it is, so a click on it can open its editor.
  const main = sections.map((s) => {
    const drawn = RENDER[s.type](s, ctx);
    return preview ? drawn.replace("<section", `<section data-section="${s.id}"`) : drawn;
  }).join("\n");

  const { site, footer } = c;
  const canonical = ORIGIN + pagePath(page);
  const shareTitle = page.shareTitle || page.title;
  const current = (url) => (link(url) === pagePath(page) ? ' aria-current="page"' : "");
  const navItem = (label, url, extra = "") => `<li><a href="${esc(link(url))}"${newTab(url)}${extra}>${esc(label)}</a></li>`;
  const hero = sections.find((s) => s.type === "hero");
  const heroImage = hero?.showGuitars && guitars.length ? guitars[0].hero || guitars[0].photo : null;

  const offers = sections.some((s) => s.type === "guitars") ? byPrice(guitars).map((g) => ({ ...g, path: pagePath(page) })) : [];

  let jsonLd = "";
  const rewriter = brand(new HTMLRewriter(), c.theme, preview || `/theme.css?v=${rev}`)
    .on("title", { element: (el) => { el.setInnerContent(page.title); } })
    .on('meta[name="description"], meta[property="og:description"], meta[name="twitter:description"]', page.description ? setAttr("content", page.description) : remove)
    .on('meta[property="og:title"], meta[name="twitter:title"]', setAttr("content", shareTitle))
    .on('link[rel="canonical"]', setAttr("href", canonical))
    .on('meta[property="og:url"]', setAttr("content", canonical))
    .on('link[rel="preload"][as="image"]', heroImage ? setAttr("href", heroImage.src) : remove)
    .on('script[type="application/ld+json"]', {
      text(chunk) {
        jsonLd += chunk.text;
        if (chunk.lastInTextNode) chunk.replace(structuredData(jsonLd, c, main, offers), html);
        else chunk.remove();
      },
    })
    // header
    .on(".site-header .brand", setAttr("href", page.slug ? "/" : "#top"))
    .on(".nav-links", setHtml(site.menu.map((m) => navItem(m.label, m.link, current(m.link))).join("")))
    .on("main", setHtml(main))
    // footer
    .on(".site-footer .brand", setAttr("href", "#top"))
    .on(".footer-tag", setHtml(lines(footer.tag)))
    .on(".site-footer nav ul", setHtml([...site.menu.map((m) => navItem(m.label, m.link)), site.buttonLabel && site.buttonLink ? navItem(site.buttonLabel, site.buttonLink) : ""].join("")))
    .on(".footer-grid > div:nth-child(3) > h3", setHtml(esc(footer.heading)))
    .on(".footer-grid > div:nth-child(3) > ul", setHtml(footerContact(c.contact)))
    .on(".footer-privacy", footer.privacy ? setHtml(lines(footer.privacy)) : remove)
    .on(".footer-base > p:nth-child(2)", footer.base ? setHtml(esc(footer.base)) : remove)
    .on("#lbEnquire", setAttr("href", link("#enquire")));

  for (const [selector, label] of [[".nav-cta", site.buttonLabel], [".nav-cta-compact", site.buttonShort]]) {
    rewriter.on(selector, {
      element(el) {
        if (!label || !site.buttonLink) { el.remove(); return; }
        el.setAttribute("href", link(site.buttonLink));
        el.setInnerContent(label);
      },
    });
  }
  if (!anchors.has("guitars")) rewriter.on('.skip-link[href="#guitars"]', remove);
  if (sections.some((s) => s.type === "html")) {
    // Let custom HTML use inline styles, outside images and embeds. Scripts stay blocked.
    rewriter.on('meta[http-equiv="Content-Security-Policy"]', {
      element(el) {
        el.setAttribute("content", el.getAttribute("content")
          .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")
          .replace("img-src 'self' data:", "img-src 'self' data: https:")
          .concat("; frame-src https:; media-src 'self' https:"));
      },
    });
  }
  return rewriter.transform(new Response(template, { headers }));
}

/**
 * A page from the draft or an older version, served at /admin/preview?page=<id>&version=<name>: relative URLs are made absolute,
 * photos come from /admin/media (which also serves unpublished ones) and links between
 * pages stay inside the preview.
 */
export function renderPreview(template, page, content, version, headers, isLink) {
  const suffix = version === "draft" ? "" : `&version=${version}`;
  const asset = (url) => (url.startsWith("/media/") ? `/admin${url}` : /^(\/|#|[a-z]+:)/i.test(url) || !url ? url : `/${url}`);
  const href = (url) => {
    const [path, hash] = url.split("#");
    const target = path.startsWith("/") && content.pages.find((p) => pagePath(p) === path);
    return target ? `/admin/preview?page=${target.id}${suffix}${hash ? `#${hash}` : ""}` : asset(url);
  };
  const rewriter = new HTMLRewriter();
  for (const [name, fix] of [["src", asset], ["href", href], ["data-img", asset], ["data-full", asset]]) {
    rewriter.on(`[${name}]`, { element: (el) => { el.setAttribute(name, fix(el.getAttribute(name))); } });
  }
  rewriter.on("[srcset]", {
    element: (el) => { el.setAttribute("srcset", el.getAttribute("srcset").split(",").map((part) => asset(part.trim())).join(", ")); },
  });
  return rewriter.transform(renderPage(template, page, { content }, headers, isLink, `/admin/preview-theme.css?version=${version}`));
}

/* ---------- theme stylesheet ---------- */

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const isLight = (hex) => { const [r, g, b] = rgb(hex); return r * 0.299 + g * 0.587 + b * 0.114 > 140; };

/**
 * Colours and fonts that differ from the default, then per-guitar colours. A stylesheet
 * because the page's CSP blocks inline styles. The default theme adds no overrides at all.
 */
export function renderTheme({ theme, ...c }) {
  const base = DEFAULTS.theme;
  const changed = (key) => theme[key] !== base[key];
  const vars = [];
  const set = (name, value) => vars.push(`--${name}: ${value};`);
  for (const [key, name] of [["bg", "bg"], ["panel", "bg-elevated"], ["surface", "surface"], ["surface2", "surface-2"],
    ["text", "text"], ["muted", "text-muted"], ["accent", "accent"], ["accentStrong", "accent-strong"]]) {
    if (changed(key)) set(name, theme[key]);
  }
  if (changed("bg")) {
    set("overlay-header", `rgba(${rgb(theme.bg)}, 0.85)`);
    set("scrim", `rgba(${rgb(theme.bg)}, 0.84)`);
    if (isLight(theme.bg)) vars.push("color-scheme: light;");
  }
  if (changed("panel")) set("overlay-menu", theme.panel);
  if (changed("muted")) set("placeholder", theme.muted);
  if (changed("accent")) {
    const [r, g, b] = rgb(theme.accent);
    set("glow-rgb", `${r}, ${g}, ${b}`);
    set("border", `rgba(${r}, ${g}, ${b}, 0.16)`);
    set("border-strong", `rgba(${r}, ${g}, ${b}, 0.32)`);
    set("accent-soft", `rgba(${r}, ${g}, ${b}, 0.16)`);
    set("accent-deep", `rgb(${[r, g, b].map((n) => Math.round(n * 0.65)).join(", ")})`);
  }
  if (changed("headingFont")) set("font-display", FONTS[theme.headingFont][1]);
  if (changed("bodyFont")) set("font-body", FONTS[theme.bodyFont][1]);

  const css = [];
  if (theme.fontFile && [theme.headingFont, theme.bodyFont].includes("custom")) {
    css.push(`@font-face { font-family: "Uploaded"; font-display: swap; src: url("${theme.fontFile}") format("woff2"); }`);
  }
  // Screen only, so the print stylesheet keeps its black on white.
  if (vars.length) css.push(`@media screen { :root { ${vars.join(" ")} } }`);
  if (changed("text") || changed("bg")) css.push(".btn-primary:hover { background: var(--accent-strong); }");
  // The built-in logo is cream; darken it on a light background.
  if (!theme.logo && isLight(theme.bg)) css.push("@media screen { .brand-logo { filter: brightness(0.2); } }");
  for (const g of visible(c)) {
    const fill = g.swatch2
      ? `linear-gradient(135deg, ${g.swatch} 0 47%, rgba(255, 255, 255, 0.4) 47% 53%, ${g.swatch2} 53% 100%)`
      : g.swatch;
    css.push(`.swatch[data-guitar-id="${g.id}"] { background: ${fill}; }`);
    css.push(`#${g.id} .card-visual, #${g.id} .feature-media { --cardglow: ${g.cardGlow || g.glow}; }`);
  }
  return css.join("\n");
}

/** Draft colours, and no scroll-in animations: the preview reloads on every edit. */
export const renderPreviewTheme = (c) =>
  `${renderTheme(c).replaceAll('url("/media/', 'url("/admin/media/')}\n.reveal { opacity: 1 !important; transform: none !important; transition: none !important; animation: none !important; }
/* the editor sets this class while a click opens the matching form */
.click-to-edit * { cursor: pointer !important; }
.click-to-edit body *:hover:not(:has(:hover)) { outline: 3px solid #edc37f !important; outline-offset: 3px; }`;

// Named as well as covered by *, so it is plain that AI search and assistants are welcome.
const CRAWLERS = ["Googlebot", "Bingbot", "DuckDuckBot", "Applebot", "GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "Claude-SearchBot",
  "Claude-User", "PerplexityBot", "Perplexity-User", "Google-Extended", "Applebot-Extended", "Meta-ExternalAgent", "Amazonbot", "CCBot"];

/** Unpublished pages are not named here: they are a 404. /admin answers with noindex. */
export const renderRobots = () => `${["*", ...CRAWLERS].map((name) => `User-agent: ${name}`).join("\n")}
Allow: /

Sitemap: ${ORIGIN}/sitemap.xml
`;

export function renderSitemap({ savedAt, content }) {
  const guitars = visible(content);
  const urls = content.pages.filter((p) => !p.hidden).map((page) => {
    const images = shown(page).some((s) => s.type === "guitars") ? guitars.map((g) => `
    <image:image>
      <image:loc>${esc(absolute(g.photo.src))}</image:loc>
      <image:title>${esc(g.name)}</image:title>
    </image:image>`).join("") : "";
    return `
  <url>
    <loc>${ORIGIN}${pagePath(page)}</loc>
    <lastmod>${savedAt.slice(0, 10)}</lastmod>${images}
  </url>`;
  }).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">${urls}
</urlset>
`;
}
