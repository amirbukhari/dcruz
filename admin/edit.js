// Changes to the site content, shared by the editor (admin.js) and the Assistant (src/assistant.js),
// so both add pages, sections and guitars in exactly the same way.
import { blank, GUITAR, PAGE, SECTIONS } from "./schema.js";

export const plain = (text) => String(text ?? "").replace(/\*/g, "").replace(/\s+/g, " ").trim();
export const slugify = (text) =>
  text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");

export function unused(base, taken) {
  let name = base;
  for (let n = 2; taken.includes(name); n++) name = `${base}-${n}`;
  return name;
}

/* ---------- names, as shown in the editor and in the history ---------- */

export const pageLabel = (content, page) => (page === content.pages[0] ? "Home" : plain(page.title) || "Untitled page");
export function sectionLabel(s) {
  const words = plain(s.title || s.eyebrow);
  return (SECTIONS[s.type]?.label ?? "Section") + (words ? `: ${words.length > 50 ? words.slice(0, 50) + "…" : words}` : "");
}

/* ---------- pages ---------- */

export function addPage(content, title = "New page", slug = "new-page") {
  const free = unused(slug, content.pages.map((p) => p.slug));
  const page = { id: unused(free, content.pages.map((p) => p.id)), slug: free, hidden: false, ...blank(PAGE), title, sections: [] };
  content.pages.push(page);
  addSection(content, page, "text").title = title;
  return page;
}

export function removePage(content, page) {
  content.pages = content.pages.filter((p) => p !== page);
  content.site.menu = content.site.menu.filter((m) => m.link !== "/" + page.slug);
}

/** Changes a page's address and keeps the menu pointing at it. */
export function setSlug(content, page, slug) {
  const before = "/" + page.slug;
  page.slug = slugify(slug) || page.slug;
  for (const item of content.site.menu) if (item.link === before) item.link = "/" + page.slug;
}

/** False if the page is in the menu already. */
export function addToMenu(content, page) {
  const link = "/" + page.slug;
  if (content.site.menu.some((m) => m.link === link)) return false;
  content.site.menu.push({ label: pageLabel(content, page).slice(0, 60), link });
  return true;
}

/* ---------- sections ---------- */

/** Adds a section to the end of a page, or returns null if the page can only have one of that type. */
export function addSection(content, page, type) {
  const { anchor, single, fields } = SECTIONS[type];
  if ((anchor || single) && page.sections.some((s) => s.type === type)) return null;
  const taken = content.pages.flatMap((p) => p.sections.map((s) => s.id));
  const section = { id: anchor || unused(`${type}-1`, taken), type, hidden: false, ...blank(fields) };
  page.sections.push(section);
  return section;
}

export function move(items, item, to) {
  items.splice(items.indexOf(item), 1);
  items.splice(to, 0, item);
}

/* ---------- guitars ---------- */

export function addGuitar(content) {
  const guitar = { id: "", ...blank(GUITAR) };
  content.guitars.push(guitar);
  return guitar;
}

/** Only one guitar is the large one at the top of the grid. */
export function onlyFeatured(content, guitar) {
  for (const other of content.guitars) if (other !== guitar) other.featured = false;
}

/** Guitars get their address (#g-…) from their name, once. True if any was added. */
export function nameGuitars(content) {
  let added = false;
  for (const g of content.guitars) {
    if (g.id || !plain(g.name)) continue;
    g.id = unused("g-" + (slugify(g.name) || "guitar"), content.guitars.map((other) => other.id));
    added = true;
  }
  return added;
}

/** Sets a photo field. The original guitars have a separate hero cut-out, which goes with the old photo. */
export function setPhoto(obj, key, photo) {
  obj[key] = photo;
  if ("hero" in obj && key === "photo") obj.hero = null;
}
