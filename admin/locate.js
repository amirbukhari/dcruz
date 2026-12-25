// Click-to-edit: works out which setting an element in the preview comes from.
// Returns a target for the editor's goTo(): { area, page, items: [...], key }.
import { SECTIONS } from "./schema.js";

const FIELDS = [
  [".eyebrow", "eyebrow"], ["h1, h2, .statement-line", "title"], [".lede, .section-lede", "lede"], [".statement-kicker", "text"],
  [".hero-actions .btn-primary, .build-cta", "buttonLabel"], [".hero-actions .btn-outline", "button2Label"],
  [".story-visual", "photo"], [".story-tagline", "tagline"], [".prose, .story-copy p, .story-copy ul", "body"],
  [".collection-note", "note"], [".filter-bar", "showFilter"], [".enquire-expect", "ordering"], [".enquire-points", "points"], [".strip", "items"],
];
const LISTS = [
  [".hero-stats > div", "stats"], [".why-item", "items"], [".step", "items"], [".testimonial", "items"],
  [".gallery > li", "photos"], [".partners > li", "logos"],
];
const ITEM_FIELDS = [
  ["dt", "label"], ["dd", "value"], [".why-icon, .step-icon", "icon"], ["h3", "title"], ["blockquote", "quote"],
  [".testimonial-attr", "name"], ["figcaption", "caption"], ["img", "photo"], ["p", "text"],
];
const GUITAR_FIELDS = [
  ["img, .card-visual, .feature-media", "photo"], [".tag", "tag"], ["h3", "name"], [".price", "price"], [".specs", "specs"], ["p", "description"],
];
const match = (node, table) => table.find(([selector]) => node.closest(selector))?.[1];
const position = (node) => [...node.parentElement.children].indexOf(node);

export function locate(node, content, pageId) {
  if (node.closest(".brand")) return { area: "brand", key: "logo" };
  if (node.closest(".site-header, .site-footer nav")) {
    const items = [content.site];
    const own = node.closest("li");
    if (node.closest(".nav-cta")) return { area: "pages", items, key: "buttonLabel" };
    if (node.closest(".nav-cta-compact")) return { area: "pages", items, key: "buttonShort" };
    const item = own && content.site.menu[position(own)];
    if (item) return { area: "pages", items: [...items, item], key: "label" };
    return { area: "pages", items, key: own ? "buttonLabel" : "menu" };
  }
  if (node.closest(".site-footer")) {
    const footer = (key) => ({ area: "pages", items: [content.footer], key });
    if (node.closest(".footer-tag")) return footer("tag");
    if (node.closest(".footer-privacy")) return footer("privacy");
    if (node.closest(".footer-base > p:nth-child(2)")) return footer("base");
    if (node.closest("h3")) return footer("heading");
    const line = node.closest("li");
    if (!line) return footer("tag");
    const href = line.querySelector("a")?.getAttribute("href") ?? "";
    if (href.startsWith("mailto:")) return { area: "contact", key: "email" };
    if (href.startsWith("tel:")) return { area: "contact", key: "phone" };
    const social = content.contact.social.find((s) => s.link === href);
    if (social) return { area: "contact", items: [social], key: "link" };
    return { area: "contact", key: position(line) === 0 && content.contact.location ? "location" : "services" };
  }

  // Guitars: in the grid, or the one showing in the hero
  const box = node.closest("main [id^='g-']");
  const swatch = node.closest(".swatch") ?? (node.closest(".hero-visual") && node.ownerDocument.querySelector(".swatch.is-active"));
  const id = box?.id ?? swatch?.dataset.guitarId;
  if (id) {
    const draft = /^g-draft-(\d+)$/.exec(id); // a new guitar without a name yet
    const guitar = content.guitars.find((g) => g.id === id) ?? content.guitars[draft?.[1]];
    if (guitar) return { area: "guitars", items: [guitar], key: box ? match(node, GUITAR_FIELDS) : node.closest(".swatch") ? "swatch" : "photo" };
  }

  const page = content.pages.find((p) => p.id === pageId) ?? content.pages[0];
  const root = node.closest("[data-section]");
  const section = root && page.sections.find((s) => s.id === root.dataset.section);
  if (!section) return { area: "pages", page: page.id };
  const known = (fields, key) => (fields.some((f) => f.key === key) ? key : undefined);
  const schema = SECTIONS[section.type].fields;
  if (section.type === "html") return { area: "pages", page: page.id, items: [section], key: "html" };
  if (section.type === "contact" && node.closest(".form-alt a")) return { area: "contact", key: "email" };
  for (const [selector, key] of LISTS) {
    const own = node.closest(selector);
    const item = own && section[key]?.[position(own)];
    if (item) return { area: "pages", page: page.id, items: [section, item], key: known(schema.find((f) => f.key === key).fields, match(node, ITEM_FIELDS)) };
  }
  return { area: "pages", page: page.id, items: [section], key: known(schema, match(node, FIELDS)) };
}

