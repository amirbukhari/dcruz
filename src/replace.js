// Find and replace over all wording on the site. It matches what a person reads: capitals, *stars*,
// curly quotes and odd spaces make no difference, and links, photos and settings are left alone.
import { CONTACT, FOOTER, GUITAR, PAGE, SECTIONS, SITE } from "../admin/schema.js";
import { cleanField } from "./content.js";

const LOOKALIKES = ["'’‘`", "\"“”", "-–—‑"];
const LETTER = "[\\p{L}\\p{N}]";

function pattern(find) {
  const chars = [...find.replace(/\*/g, "").trim().replace(/\s+/g, " ")];
  const body = chars.map((c) => {
    if (c === " ") return "\\s+";
    const alike = LOOKALIKES.find((set) => set.includes(c));
    return alike ? `[${alike.replace("-", "\\-")}]` : c.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
  }).join("\\*{0,3}");
  const edge = (c, look) => (new RegExp(LETTER, "u").test(c) ? look : "");
  // link addresses and HTML tags are matched first, so nothing inside them is replaced
  return new RegExp(`\\]\\([^)]*\\)|<[^>]*>|(${edge(chars[0], `(?<!${LETTER})`)}${body}${edge(chars.at(-1), `(?!${LETTER})`)})`, "giu");
}

function replacer(find, replacement) {
  const wanted = pattern(find);
  const lower = /^\p{Ll}/u.test(find.replace(/^[*\s]+/, ""));
  let count = 0;
  const line = (text) => {
    let broken = false; // the match held one half of a *pair*
    const next = text.replace(wanted, (all, hit, at) => {
      if (hit === undefined) return all;
      count++;
      if ((hit.split("*").length - 1) % 2) broken = true;
      const marked = find.includes("*") || text[at - 1] === "*" || text[at + all.length] === "*";
      const words = marked ? replacement.replace(/\*/g, "") : replacement;
      // "Ready to play" at the start of a sentence keeps its capital
      return lower && /^\p{Lu}/u.test(hit) ? words.replace(/^\p{Ll}/u, (c) => c.toUpperCase()) : words;
    });
    return broken ? next.replace(/\*/g, "") : next;
  };
  return { text: (value) => value.split("\n").map(line).join("\n"), count: () => count };
}

/** Changes `content`; returns how many times the words were found. `page` limits it to one page. */
export function findReplace(content, find, replacement, page) {
  const words = replacer(find, replacement);
  const visit = (schema, target, where) => {
    for (const f of schema) {
      const value = target[f.key];
      if (f.kind === "list") for (const item of value ?? []) visit(f.fields, item, where);
      else if (f.kind === "text" && typeof value === "string") {
        const next = words.text(value);
        if (next !== value) target[f.key] = cleanField(f, next, where);
      } else if (f.kind === "lines") {
        const next = (value ?? []).map(words.text);
        if (next.some((text, i) => text !== value[i])) target[f.key] = cleanField(f, next, where);
      }
    }
  };
  for (const p of page ? [page] : content.pages) {
    visit(PAGE, p, "Page");
    for (const s of p.sections) visit(SECTIONS[s.type].fields, s, SECTIONS[s.type].label);
  }
  if (!page) {
    visit(SITE, content.site, "Menu");
    visit(FOOTER, content.footer, "Footer");
    visit(CONTACT, content.contact, "Contact");
    for (const g of content.guitars) visit(GUITAR, g, "Guitar");
  }
  return words.count();
}
