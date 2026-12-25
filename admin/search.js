// The search box: every setting with its label, plus the everyday words people look for.
import { pageLabel, plain, sectionLabel } from "./edit.js";
import { CONTACT, FOOTER, GUITAR, PAGE, SECTIONS, SITE, THEME } from "./schema.js";

const ALSO = {
  logo: "brand picture image header", fontFile: "typeface woff2 upload", title: "heading headline", headingFont: "typeface lettering heading", bodyFont: "typeface lettering text",
  phone: "telephone number call mobile", email: "mail address enquiries contact", location: "address city where", services: "setups repairs",
  social: "instagram facebook youtube tiktok links", menu: "navigation nav header links top", description: "google search summary meta",
  shareTitle: "facebook social preview", price: "cost dollars money", photo: "picture image", tag: "label badge", privacy: "cookies legal",
  base: "copyright bottom", ordering: "deposit shipping terms", buttonLabel: "cta link",
};
const colour = "color colour palette theme";

/** Everything that can be found, as { label, where, words, go }. `go` is a goTo() target. */
function entries(content) {
  const list = [];
  const add = (label, where, words, go) => list.push({ label, where, words: `${label} ${where} ${words}`.toLowerCase(), first: label.toLowerCase(), go });
  const fields = (schema, obj, where, go) => {
    for (const f of schema) {
      if (f.internal) continue;
      const value = typeof obj[f.key] === "string" && f.kind === "text" ? plain(obj[f.key]).slice(0, 400) : "";
      add(f.label, where, `${ALSO[f.key] ?? ""} ${f.kind === "colour" ? colour : ""} ${value}`, { ...go, key: f.key });
    }
  };
  add("Brand", "Logo, colours and fonts", "theme design style look", { area: "brand" });
  fields(THEME.filter((f) => f.key === "logo"), content.theme, "Brand", { area: "brand" });
  fields(THEME.filter((f) => f.key !== "logo"), content.theme, "Brand", { area: "brand" });
  fields(CONTACT, content.contact, "Contact", { area: "contact" });
  fields(SITE, content.site, "Menu", { area: "pages", items: [content.site] });
  fields(FOOTER, content.footer, "Footer", { area: "pages", items: [content.footer] });
  add("History", "Old versions and edits", "undo restore previous backup version builds changes revert", { area: "history" });
  add("Enquiries", "Messages from the contact form", "inbox customers leads mail email contact messages", { area: "enquiries" });
  add("Start over", "History", "reset default original undo", { area: "history", key: "reset" });
  add("Assistant", "Ask for a change in your own words", "ai chat bot help drop file", { area: "assistant" });
  add("Help", "What is where", "guide how to instructions", { area: "help" });
  add("Add a page", "Pages & Sections", "new create", { area: "pages", key: "addPage" });
  add("Add a section", "Pages & Sections", "new create block", { area: "pages", key: "addSection" });
  add("Add a guitar", "Guitars", "new create product", { area: "guitars", key: "addGuitar" });
  for (const page of content.pages) {
    const name = pageLabel(content, page);
    fields(PAGE, page, `SEO › ${name}`, { area: "seo", items: [page] });
    add(`${name} page`, "Pages & Sections", "", { area: "pages", page: page.id });
    for (const s of page.sections) {
      const go = { area: "pages", page: page.id, items: [s] };
      add(sectionLabel(s), `${name} page`, "section", go);
      fields(SECTIONS[s.type].fields, s, `${name} › ${SECTIONS[s.type].label}`, go);
    }
  }
  for (const g of content.guitars) {
    const name = plain(g.name) || "New guitar";
    add(name, "Guitars", `${plain(g.description)} ${g.finish}`, { area: "guitars", items: [g] });
    fields(GUITAR.filter((f) => ["price", "photo"].includes(f.key)), g, `Guitars › ${name}`, { area: "guitars", items: [g] });
  }
  return list;
}

/** The best matches: every word typed must start a word of the entry; matches on the label come first. */
export function search(content, query) {
  const wanted = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!wanted.length) return [];
  const starts = (text, word) => text.split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(word));
  return entries(content)
    .filter((e) => wanted.every((word) => starts(e.words, word)))
    .map((e) => ({ ...e, score: e.first === wanted.join(" ") ? 2 : wanted.every((word) => starts(e.first, word)) ? 1 : 0 }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 8);
}
