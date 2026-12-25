// Validates content against admin/schema.js. Everything is rebuilt field by field, so the
// renderer only ever sees known fields with safe URLs, colours and numbers.
//
// The stored shape:
//   { version: 2, theme, site, footer, contact, guitars: [...],
//     pages: [{ id, slug, title, …, hidden, sections: [{ id, type, hidden, … }] }] }   (home has slug "")
import { CONTACT, FONTS, FOOTER, GUITAR, PAGE, RESERVED_SLUGS, SECTIONS, SITE, THEME } from "../admin/schema.js";

export class InvalidContent extends Error {}

// While true, problems are patched over with safe stand-ins instead of thrown. Only set
// inside draftForPreview, which is synchronous, so requests can't see each other's mode.
let forgiving = false;
function fail(message, standIn) {
  if (!forgiving) throw new InvalidContent(message);
  return standIn;
}

const NO_PHOTO = { src: "favicon.svg", width: 400, height: 400 };
const isUpload = (src, types) => new RegExp(`^/media/[0-9a-f-]{36}\\.(${types})$`).test(src);

function cleanPhoto(value, label, required) {
  if (!value?.src) return required ? fail(`${label} is missing.`, NO_PHOTO) : null;
  const known = (src) => typeof src === "string" && (/^assets\/[a-z0-9/-]+\.(webp|png)$/.test(src) || isUpload(src, "webp|png|jpg"));
  const size = (n) => Number.isInteger(n) && n > 0 && n <= 6000;
  const { src, width, height, small } = value;
  if (!known(src) || !size(width) || !size(height)) return fail(`${label}: upload the photo again.`, NO_PHOTO);
  const clean = { src, width, height };
  if (small && known(small.src) && size(small.width)) clean.small = { src: small.src, width: small.width };
  return clean;
}

export function isLink(url) {
  if (/^#[a-z][a-z0-9-]*$/i.test(url) || /^\/(?![/\\])[^\s"'<>\\]*$/.test(url)) return true;
  if (/^(mailto|tel):[^\s"'<>]+$/i.test(url)) return true;
  try { return new URL(url).protocol === "https:"; } catch { return false; }
}

export function cleanField(f, value, where) {
  const label = where ? `${where}: ${f.label}` : f.label;
  switch (f.kind) {
    case "text": {
      const text = String(value ?? "").replace(/\r\n?/g, "\n").trim();
      if (f.required && !text) return fail(`${label} is empty.`, "…");
      if (text.length > f.max) return fail(`${label} is too long (${f.max} characters at most).`, text.slice(0, f.max));
      return text;
    }
    case "url": {
      const url = String(value ?? "").trim();
      if (!url && !f.required) return "";
      return isLink(url) ? url : fail(`${label}: enter a full link starting with https://, or pick a page or section.`, "#top");
    }
    case "number": {
      const n = Number(value);
      const ok = value !== "" && value != null && Number.isInteger(n) && n >= 0 && n <= 1_000_000;
      return ok ? n : fail(`${label} must be a whole dollar amount.`, 0);
    }
    case "colour":
      if (f.optional && !value) return "";
      return /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : fail(`${label} is not a colour.`, "#888888");
    case "select":
      return f.options.some(([v]) => v === value) ? value : fail(`${label}: choose an option.`, f.options[0][0]);
    case "bool": return Boolean(value);
    case "lines":
      return asList(value, label, f.max).map((line) => cleanField({ ...f, kind: "text", max: 300 }, line, where)).filter(Boolean);
    case "photo": return cleanPhoto(value, label, f.required);
    case "font": return !value || isUpload(value, "woff2") ? value || "" : fail(`${label}: upload the font again.`, "");
    case "list":
      return asList(value, label, f.max).map((item, i) => cleanFields(f.fields, item, `${where ? `${where}, ` : ""}${f.noun} ${i + 1}`));
  }
  throw new Error(`unknown field kind ${f.kind}`);
}
const cleanFields = (fields, value, where) =>
  Object.fromEntries(fields.map((f) => [f.key, cleanField(f, value?.[f.key], where)]));

function asList(value, label, max) {
  if (!Array.isArray(value)) throw new InvalidContent(`${label} is missing.`); // never repairable: not our content
  return value.length > max ? fail(`${label}: ${max} at most.`, value.slice(0, max)) : value;
}

function uniqueIds(items, pattern, prefix, what) {
  const seen = new Set();
  items.forEach((item, i) => {
    if (!pattern.test(item.id) || seen.has(item.id)) {
      item.id = fail(`${what(item)}: bad or repeated id. Remove it and add it again.`, `${prefix}${i}`);
    }
    seen.add(item.id);
  });
  return items;
}

function cleanSection(s, page) {
  const type = SECTIONS[s?.type];
  if (!type) throw new InvalidContent(`${page}: unknown section type.`);
  return {
    id: type.anchor || String(s.id ?? ""),
    type: s.type,
    hidden: Boolean(s.hidden),
    ...cleanFields(type.fields, s, `${page}, ${type.label}`),
  };
}

function cleanPage(p, i) {
  const home = i === 0;
  const name = home ? "Home page" : String(p?.title || `Page ${i + 1}`).slice(0, 60);
  let slug = home ? "" : String(p?.slug ?? "");
  if (!home && (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length > 60)) {
    slug = fail(`${name}: the address may only use small letters, numbers and dashes.`, `page-${i}`);
  }
  if (RESERVED_SLUGS.includes(slug)) slug = fail(`${name}: the address “${slug}” is reserved. Choose another.`, `page-${i}`);
  let sections = asList(p?.sections, `${name}: sections`, 40).map((s) => cleanSection(s, name));
  for (const [type, { label, anchor, single }] of Object.entries(SECTIONS)) {
    const [first, ...more] = sections.filter((s) => s.type === type);
    if (first && (anchor || single) && more.length) {
      fail(`${name}: only one “${label}” section per page.`);
      sections = sections.filter((s) => s.type !== type || s === first);
    }
  }
  return {
    id: String(p.id ?? ""),
    slug,
    hidden: !home && Boolean(p.hidden),
    ...cleanFields(PAGE, p, name),
    // ids starting g- and ef- belong to guitars and form fields; main and year to the page frame
    sections: uniqueIds(sections, /^(?!g-|ef-|main$|year$|lightbox$|finishes$)[a-z][a-z0-9-]{0,60}$/, "section-", (s) => `${name}, ${SECTIONS[s.type].label}`),
  };
}

export function cleanContent(c) {
  if (!c || typeof c !== "object") throw new InvalidContent("Nothing to save.");

  const guitars = uniqueIds(
    asList(c.guitars, "Guitars", 60).map((g, i) => {
      const name = String(g?.name || `Guitar ${i + 1}`).slice(0, 60);
      return { id: String(g?.id ?? ""), ...cleanFields(GUITAR, g, name) };
    }),
    /^g-[a-z0-9-]{1,60}$/, "g-draft-", (g) => g.name,
  );
  if (guitars.filter((g) => g.featured).length > 1) fail("Only one guitar can be the featured one.");

  const contact = cleanFields(CONTACT, c.contact, "Contact");
  if (!/^[^\s@<>"'?&]+@[^\s@<>"'?&]+\.[^\s@<>"'?&]+$/.test(contact.email)) fail("Contact: the email is not a valid address.");
  if (contact.phone && !/^[+\d][\d\s().-]{6,}$/.test(contact.phone)) fail("Contact: the phone number is not valid.");

  const theme = cleanFields(THEME, c.theme, "Theme");
  for (const key of ["headingFont", "bodyFont"]) {
    if (theme[key] === "custom" && !theme.fontFile) theme[key] = fail("Theme: upload a font first, or choose another one.", Object.keys(FONTS)[0]);
  }

  const pages = asList(c.pages, "Pages", 40);
  if (!pages.length) throw new InvalidContent("The home page is missing.");
  const cleanPages = uniqueIds(pages.map(cleanPage), /^[a-z0-9-]{1,60}$/, "page-", (p) => p.title);
  const slugs = cleanPages.map((p) => p.slug);
  cleanPages.forEach((p, i) => {
    if (slugs.indexOf(p.slug) !== i) p.slug = fail(`Two pages share the address “/${p.slug}”.`, `page-${i}`);
  });

  return {
    version: 2,
    theme,
    site: cleanFields(SITE, c.site, "Menu"),
    footer: cleanFields(FOOTER, c.footer, "Footer"),
    contact,
    guitars,
    pages: cleanPages,
  };
}

/** The draft as the preview should draw it. Throws only if it isn't content at all. */
export function draftForPreview(content) {
  forgiving = true;
  try {
    return cleanContent(content);
  } finally {
    forgiving = false;
  }
}
