// Fills the built index.html with the stored content. Static sections (ticker, "why",
// build steps, partners, form) stay in index.html; everything below comes from the store.

const ORIGIN = "https://dcruzguitars.com";
const WORKSHOP_PHOTO = "assets/dcruz-workshop.webp"; // CC BY-SA: its credit line must stay with it

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const html = { html: true };
const money = (n) => `CA$${n.toLocaleString("en-US")}`;
/** Headlines may mark *emphasis*, shown in the italic display face. */
const headline = (s) => esc(s).replace(/\*([^*]+)\*/g, "<em>$1</em>").replace(/\n/g, "<br>");
const absolute = (src) => `${ORIGIN}/${src.replace(/^\//, "")}`;

const ARROW = '<svg class="icon" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M4 10h12m0 0-5-5m5 5-5 5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

// The admin's order drives the hero picker; the catalogue runs from lowest to highest price.
const visible = (c) => c.guitars.filter((g) => !g.hidden);
const byPrice = (guitars) => [...guitars].sort((a, b) => a.price - b.price);
const model = (g) => `${g.name} (${money(g.price)})`;
const shortName = (g) => g.name.split(" — ")[0];
const heroAlt = (g) => `${shortName(g)} electric guitar in ${g.finish} finish`;
const specs = (g) => `<ul class="specs">${g.specs.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>`;

function photoAttrs(p, sizes) {
  const srcset = p.small ? ` srcset="${esc(p.small.src)} ${p.small.width}w, ${esc(p.src)} ${p.width}w" sizes="${sizes}"` : "";
  return `src="${esc(p.src)}"${srcset} data-full="${esc(p.src)}" loading="lazy" decoding="async" width="${p.width}" height="${p.height}"`;
}

function featureHtml(g) {
  return `<article class="feature reveal" data-cat="${g.category}" id="${g.id}">
    <div class="feature-media"><img ${photoAttrs(g.photo, "(max-width: 820px) 100px, 155px")} alt="${esc(g.alt)}"></div>
    <div class="feature-body">
      <span class="tag">${esc(g.tag)}</span>
      <h3>${esc(g.name)}</h3>
      <p>${esc(g.description)}</p>
      ${specs(g)}
      <div class="feature-foot">
        <span class="price">${money(g.price)}</span>
        <a href="#enquire" class="btn btn-primary" data-model="${esc(model(g))}">Commission a build</a>
      </div>
    </div>
  </article>`;
}

function cardHtml(g, i) {
  const delay = i ? ` delay-${Math.min(i, 5)}` : "";
  return `<article class="card reveal${delay}" data-cat="${g.category}" id="${g.id}">
    <div class="card-visual"><img class="card-guitar" ${photoAttrs(g.photo, "115px")} alt="${esc(g.alt)}"></div>
    <div class="card-body">
      <span class="tag">${esc(g.tag)}</span>
      <h3>${esc(g.name)}</h3>
      <p>${esc(g.description)}</p>
      ${specs(g)}
      <div class="card-foot"><span class="price">${money(g.price)}</span><a href="#enquire" class="text-link" data-model="${esc(model(g))}" aria-label="Enquire about the ${esc(g.name)}">Enquire${ARROW}</a></div>
    </div>
  </article>`;
}

function swatchHtml(g, i) {
  const on = i === 0;
  return `<button class="swatch${on ? " is-active" : ""}${g.swatch2 ? " swatch-split" : ""}" type="button" data-img="${esc((g.hero || g.photo).src)}" data-glow="${g.glow}" data-name="${esc(g.finish)}" data-guitar="${esc(shortName(g))}" data-target="#${g.id}" role="radio" aria-label="${esc(`${g.finish} — ${shortName(g)}`)}" aria-checked="${on}" tabindex="${on ? 0 : -1}"></button>`;
}

function testimonialsHtml(items) {
  return `<section class="section" id="words" aria-labelledby="words-title">
    <div class="container">
      <div class="section-head reveal">
        <p class="eyebrow"><span class="sec-idx" aria-hidden="true">05</span>In Their Words</p>
        <h2 id="words-title">Players who’ve plugged\u00a0in.</h2>
        <p class="section-lede">What people say after a build lands in their hands.</p>
      </div>
      <ul class="testimonials">${items.map((t, i) => `
        <li class="testimonial reveal${i % 3 ? ` delay-${i % 3}` : ""}">
          <blockquote>“${esc(t.quote.replace(/^["“]+|["”]+$/g, ""))}”</blockquote>
          <p class="testimonial-attr">— ${esc(t.name)}</p>
        </li>`).join("")}
      </ul>
    </div>
  </section>`;
}

function footerContact({ contact, social }) {
  const items = [
    contact.location && esc(contact.location),
    `<a href="mailto:${esc(contact.email)}">${esc(contact.email)}</a>`,
    contact.phone && `<a href="tel:${contact.phone.replace(/[^+\d]/g, "")}">${esc(contact.phone)}</a>`,
    ...social.map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.label)} ↗</a>`),
    contact.services && esc(contact.services),
  ];
  return items.filter(Boolean).map((i) => `<li>${i}</li>`).join("");
}

function structuredData(source, c) {
  const data = JSON.parse(source);
  data.email = c.contact.email;
  if (c.contact.phone) data.telephone = c.contact.phone;
  if (c.social.length) data.sameAs = c.social.map((s) => s.url);
  data.priceRange = `${money(Math.min(c.pricing.partscasterFrom, c.pricing.customFrom))}–${money(c.pricing.customTo)}`;
  data.makesOffer = byPrice(visible(c)).map((g) => ({
    "@type": "Offer",
    priceCurrency: "CAD",
    price: String(g.price),
    availability: "https://schema.org/InStock",
    url: `${ORIGIN}/#${g.id}`,
    itemOffered: { "@type": "Product", name: g.name, image: absolute(g.photo.src) },
  }));
  return JSON.stringify(data, null, 1).replace(/</g, "\\u003c");
}

export function renderHome(template, { rev, content: c }, headers, themeHref = `/theme.css?v=${rev}`) {
  const guitars = visible(c);
  const [first] = guitars;
  const featured = guitars.find((g) => g.featured);
  const cards = byPrice(guitars.filter((g) => g !== featured));
  const { partscasterFrom, customFrom, customTo } = c.pricing;
  const customRange = `${money(customFrom)}–${money(customTo).slice(3)}`;

  // Starting prices are quoted in several static sections; keep them all in step.
  const page = template
    .replaceAll("CA$900&ndash;1,900", () => customRange)
    .replaceAll("from CA$250", () => `from ${money(partscasterFrom)}`);

  const set = (value, options) => ({ element: (el) => { el.setInnerContent(value, options); } });
  const orRemove = (value, options) => (value ? set(value, options) : { element: (el) => { el.remove(); } });

  let jsonLd = "";
  const paragraphs = c.about.body.split(/\n\s*\n/).filter((p) => p.trim());
  const rewriter = new HTMLRewriter()
    .on('link[rel="stylesheet"]', { element: (el) => { el.after(`<link rel="stylesheet" href="${themeHref}">`, html); } })
    .on('link[rel="preload"][as="image"]', { element: (el) => { el.setAttribute("href", (first.hero || first.photo).src); } })
    .on('script[type="application/ld+json"]', {
      text(chunk) {
        jsonLd += chunk.text;
        if (chunk.lastInTextNode) chunk.replace(structuredData(jsonLd, c), html);
        else chunk.remove();
      },
    })
    // hero
    .on(".hero-copy .eyebrow", orRemove(c.hero.eyebrow))
    .on(".hero-copy h1", set(headline(c.hero.title), html))
    .on(".hero-copy .lede", orRemove(c.hero.lede))
    .on(".hero-stats", set(
      `<div><dt>Partscasters</dt><dd>${money(partscasterFrom)}+</dd></div>
       <div><dt>Custom builds</dt><dd>${money(customFrom)}+</dd></div>
       <div><dt>In the catalogue</dt><dd><a class="stat-link" href="#guitars" aria-label="See all ${guitars.length} guitars in the catalogue">${guitars.length}</a></dd></div>`, html))
    .on("#heroGuitar", {
      element(el) {
        const p = first.hero || first.photo;
        el.setAttribute("src", p.src);
        el.setAttribute("alt", heroAlt(first));
        el.setAttribute("width", String(p.width));
        el.setAttribute("height", String(p.height));
      },
    })
    .on("#finishName", set(first.finish))
    .on("#finishView", { element: (el) => { el.setAttribute("href", `#${first.id}`); } })
    .on(".swatches", set(guitars.map(swatchHtml).join(""), html))
    // catalogue
    .on("#guitars .feature", {
      element(el) {
        if (featured) el.replace(featureHtml(featured), html);
        else el.remove();
      },
    })
    .on(".cards", orRemove(cards.map(cardHtml).join(""), html))
    // about
    .on(".story-frame img", {
      element(el) {
        const p = c.about.photo;
        el.setAttribute("src", p.src);
        el.setAttribute("alt", c.about.alt);
        el.setAttribute("width", String(p.width));
        el.setAttribute("height", String(p.height));
        if (p.src !== WORKSHOP_PHOTO) { el.removeAttribute("srcset"); el.removeAttribute("sizes"); }
      },
    })
    .on(".story-copy h2", set(headline(c.about.title), html))
    .on(".story-copy .story-tagline", {
      element(el) {
        el.before(paragraphs.map((p) => `<p class="reveal delay-2">${esc(p)}</p>`).join(""), html);
        if (c.about.tagline) el.setInnerContent(c.about.tagline);
        else el.remove();
      },
    })
    .on('.story-copy > p[class="reveal delay-2"]', { element: (el) => { el.remove(); } })
    // enquire + footer
    .on(".form-alt a", {
      element(el) {
        el.setAttribute("href", `mailto:${c.contact.email}?subject=Build%20enquiry`);
        el.setInnerContent(c.contact.email);
      },
    })
    .on(".footer-grid > div:nth-child(3) > ul", set(footerContact(c), html));

  if (!cards.length) rewriter.on(".filter-bar", { element: (el) => { el.remove(); } });
  if (c.about.photo.src !== WORKSHOP_PHOTO) rewriter.on(".story-credit", { element: (el) => { el.remove(); } });
  if (c.testimonials.length) {
    rewriter
      .on("#enquire", { element: (el) => { el.before(testimonialsHtml(c.testimonials), html); } })
      .on("#enquire .sec-idx", set("06"));
  }
  if (c.ordering) {
    rewriter.on(".enquire-points", {
      element: (el) => { el.after(`<p class="enquire-expect"><strong>What to expect:</strong> ${esc(c.ordering).replace(/\n/g, "<br>")}</p>`, html); },
    });
  }
  return rewriter.transform(new Response(page, { headers }));
}

/** Per-guitar colours. A stylesheet because the page's CSP blocks inline styles. */
export function renderTheme(c) {
  return visible(c).map((g) => {
    const fill = g.swatch2
      ? `linear-gradient(135deg, ${g.swatch} 0 47%, rgba(255, 255, 255, 0.4) 47% 53%, ${g.swatch2} 53% 100%)`
      : g.swatch;
    return `.swatch[data-target="#${g.id}"] { background: ${fill}; }
#${g.id} .card-visual, #${g.id} .feature-media { --cardglow: ${g.glow}; }`;
  }).join("\n");
}

/**
 * The same page from the draft, served at /admin/preview: relative URLs are made absolute
 * and photos come from /admin/media, which also serves unpublished ones to admins.
 */
export function renderPreview(template, content, headers) {
  const fix = (url) => (url.startsWith("/media/") ? `/admin${url}` : /^(\/|#|[a-z]+:)/i.test(url) || !url ? url : `/${url}`);
  const rewriter = new HTMLRewriter();
  for (const name of ["src", "href", "data-img", "data-full"]) {
    rewriter.on(`[${name}]`, { element: (el) => { el.setAttribute(name, fix(el.getAttribute(name))); } });
  }
  rewriter.on("[srcset]", {
    element: (el) => { el.setAttribute("srcset", el.getAttribute("srcset").split(",").map((part) => fix(part.trim())).join(", ")); },
  });
  return rewriter.transform(renderHome(template, { content }, headers, "/admin/preview-theme.css"));
}

/** Draft colours, and no scroll-in animations: the preview reloads on every edit. */
export const renderPreviewTheme = (c) =>
  `${renderTheme(c)}\n.reveal { opacity: 1 !important; transform: none !important; transition: none !important; animation: none !important; }`;

export function renderSitemap({ savedAt, content }) {
  const images = visible(content).map((g) => `
    <image:image>
      <image:loc>${esc(absolute(g.photo.src))}</image:loc>
      <image:title>${esc(g.name)}</image:title>
    </image:image>`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
  <url>
    <loc>${ORIGIN}/</loc>
    <lastmod>${savedAt.slice(0, 10)}</lastmod>${images}
  </url>
</urlset>
`;
}
