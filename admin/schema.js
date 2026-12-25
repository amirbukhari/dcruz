// What can be edited, in one place. The editor builds its form from this and the Worker
// validates against it (src/content.js), so a new field or section type starts here.
//
// kinds: text (rows = multi-line), url, number, colour, select, bool, lines (one per line),
//        photo, font, list (of `fields`). `half` fields sit side by side in the editor.

const t = (key, label, more) => ({ kind: "text", key, label, max: 300, ...more });
const area = (key, label, rows, more) => t(key, label, { rows, max: 5000, ...more });
const link = (key, label, more) => ({ kind: "url", key, label, hint: "Pick a page or section, or paste a full https:// link.", ...more });
const bool = (key, label, more) => ({ kind: "bool", key, label, initial: false, ...more });
const photo = (key, label, more) => ({ kind: "photo", key, label, ...more });
const list = (key, label, noun, fields, more) => ({ kind: "list", key, label, noun, fields, max: 40, ...more });

const STARS = "Put *stars* around words to show them in italics.";
const RICH = "Empty line = new paragraph. *italic*, **bold**, [link text](https://…), and lines starting with “- ” make a list.";

const head = [
  t("eyebrow", "Small line above the headline"),
  t("title", "Headline", { hint: STARS }),
  area("lede", "Introduction", 3),
];
const tint = bool("tint", "Lighter background band");
const button = [
  t("buttonLabel", "Button text", { half: true, max: 60, hint: "Leave empty for no button." }),
  link("buttonLink", "Button link", { half: true, initial: "#enquire" }),
];

export const ICONS = {
  tag: ["Tag", '<path d="M14 4 4 14l6 6L20 10zM14 4l6 6M9 9l-4 4"/>'],
  arrows: ["Adjust", '<path d="M4 12h16M7 8l-3 4 3 4M17 8l3 4-3 4"/>'],
  star: ["Star", '<path d="M12 3l2.5 5.5L20 9l-4 4 1 6-5-3-5 3 1-6-4-4 5.5-.5z"/>'],
  dollar: ["Dollar", '<path d="M12 2v20M6 5h9a3 3 0 0 1 0 6H8a3 3 0 0 0 0 6h10"/>'],
  body: ["Guitar body", '<path d="M3 7h13l5 5-5 5H3z"/><path d="M7 7v10"/>'],
  pickup: ["Pickup", '<rect x="7" y="4" width="10" height="16" rx="2"/><path d="M10 8h.01M14 8h.01M10 12h.01M14 12h.01M10 16h.01M14 16h.01"/>'],
  wiring: ["Wiring", '<circle cx="6" cy="7" r="2"/><circle cx="6" cy="17" r="2"/><circle cx="18" cy="12" r="2"/><path d="M8 7h6l2 4M8 17h6l2-4"/>'],
};
const iconItems = (noun) => [
  { kind: "select", key: "icon", label: "Icon", options: Object.entries(ICONS).map(([value, [label]]) => [value, label]) },
  t("title", "Title", { required: true }),
  area("text", "Text", 3, { max: 1000 }),
];

/** `anchor`: the section uses a fixed id the site's script relies on, so one per page. */
export const SECTIONS = {
  hero: {
    label: "Hero", anchor: "top",
    fields: [
      t("eyebrow", "Small line above the headline"),
      t("title", "Headline", { required: true, hint: STARS }),
      area("lede", "Text", 4),
      t("buttonLabel", "Main button", { half: true, max: 60 }),
      link("buttonLink", "Main button link", { half: true, initial: "#enquire" }),
      t("button2Label", "Second button", { half: true, max: 60 }),
      link("button2Link", "Second button link", { half: true, initial: "#guitars" }),
      list("stats", "Figures", "figure", [
        t("value", "Figure", { half: true, max: 40, required: true, hint: "{count} shows how many guitars are listed." }),
        t("label", "Caption", { half: true, max: 60 }),
      ], { max: 4, title: "label" }),
      bool("showGuitars", "Show the guitar picker", { initial: true }),
    ],
  },
  ticker: {
    label: "Scrolling ticker", single: true,
    fields: [{ kind: "lines", key: "items", label: "Phrases", hint: "One per line.", max: 20, initial: ["Handcrafted in Canada"] }],
  },
  statement: {
    label: "Big statement",
    fields: [area("title", "Statement", 2, { max: 300, required: true, hint: STARS }), t("text", "Line below")],
  },
  text: { label: "Text", fields: [...head, area("body", "Text", 8, { max: 20000, hint: RICH }), ...button, tint] },
  story: {
    label: "Text with photo",
    fields: [
      t("eyebrow", "Small line above the headline"),
      t("title", "Headline", { hint: STARS }),
      area("body", "Text", 9, { max: 20000, hint: RICH }),
      area("tagline", "Closing line", 2, { max: 300 }),
      photo("photo", "Photo", { required: true, hint: "Shown as a square. The workshop photo’s credit line disappears when you replace it." }),
      t("alt", "Photo description", { required: true, hint: "For people who can’t see the photo." }),
      tint,
    ],
  },
  gallery: {
    label: "Image gallery",
    fields: [...head, list("photos", "Photos", "photo", [
      photo("photo", "Photo", { required: true }),
      t("alt", "Photo description", { required: true, hint: "For people who can’t see the photo." }),
      t("caption", "Caption"),
    ], { max: 60, title: "alt" }), tint],
  },
  guitars: {
    label: "Guitars grid", anchor: "guitars",
    fields: [...head, bool("showFilter", "Show the category filter", { initial: true }), area("note", "Note below the grid", 2, { max: 500 }), tint],
  },
  features: { label: "Feature cards", fields: [...head, list("items", "Cards", "card", iconItems(), { max: 12, title: "title" }), tint] },
  steps: { label: "Numbered steps", fields: [...head, list("items", "Steps", "step", iconItems(), { max: 12, title: "title" }), ...button, tint] },
  logos: {
    label: "Logo strip",
    fields: [t("eyebrow", "Small line above"), list("logos", "Logos", "logo", [
      photo("photo", "Logo", { required: true }), t("alt", "Brand name", { required: true }),
    ], { title: "alt" })],
  },
  testimonials: {
    label: "Testimonials",
    note: "Not shown on the site until there is at least one testimonial.",
    fields: [...head, list("items", "Testimonials", "testimonial", [
      area("quote", "Quote", 4, { max: 1000, required: true, hint: "Quotation marks are added for you." }),
      t("name", "Name and place", { max: 120, required: true }),
    ], { title: "name" }), tint],
  },
  contact: {
    label: "Contact form", anchor: "enquire",
    fields: [
      ...head,
      { kind: "lines", key: "points", label: "Points beside the form", hint: "One per line.", max: 12 },
      area("ordering", "Ordering terms", 4, { max: 1000, hint: "Build time, deposit, shipping. Shown under “What to expect”. Leave empty to show nothing." }),
    ],
  },
  html: {
    label: "Custom HTML",
    fields: [area("html", "HTML", 12, { max: 50000, code: true, hint: "Styles, images and embeds such as YouTube or Google Maps work. Scripts are blocked to protect the site and this editor." })],
  },
};

export const GUITAR = [
  photo("photo", "Photo", { required: true, hint: "A tall photo of the whole guitar on a plain or transparent background looks best." }),
  photo("hero", "Hero photo", { internal: true }),
  t("alt", "Photo description", { required: true, hint: "For people who can’t see the photo, e.g. “Candy-red T-style electric guitar”." }),
  t("name", "Name", { half: true, max: 120, required: true }),
  { kind: "number", key: "price", label: "Price (CA$)", half: true },
  { kind: "select", key: "category", label: "Category", half: true, options: [["custom", "Custom"], ["partscaster", "Partscaster"], ["vintage", "Vintage"]] },
  t("tag", "Label", { half: true, max: 40, required: true, initial: "Custom Build", hint: "The small tag above the name." }),
  area("description", "Description", 3, { max: 1000, required: true }),
  { kind: "lines", key: "specs", label: "Details", hint: "One per line.", max: 12 },
  t("finish", "Finish name", { max: 60, required: true }),
  { kind: "colour", key: "swatch", label: "Finish colour", half: true, initial: "#c79a56" },
  { kind: "colour", key: "swatch2", label: "Second finish colour", half: true, optional: true },
  { kind: "colour", key: "glow", label: "Glow behind the guitar", half: true, initial: "#d8b26a" },
  { kind: "colour", key: "cardGlow", label: "Different glow in the grid", half: true, optional: true },
  bool("featured", "Featured (the large one at the top of the grid)"),
  bool("hidden", "Hide from the website"),
];

export const PAGE = [
  t("title", "Page title", { required: true, hint: "Shown in the browser tab and in Google results." }),
  t("shareTitle", "Title when shared", { hint: "For Facebook, iMessage and so on. Leave empty to use the page title." }),
  area("description", "SEO description", 3, { max: 500, hint: "The summary under the title in Google results. About 150 characters." }),
];

export const SITE = [
  list("menu", "Menu", "menu item", [t("label", "Text", { half: true, max: 60, required: true }), link("link", "Link", { half: true, required: true })], { max: 12, title: "label" }),
  t("buttonLabel", "Menu button", { half: true, max: 60, hint: "Leave empty for no button." }),
  link("buttonLink", "Menu button link", { half: true }),
  t("buttonShort", "Menu button on phones", { max: 20 }),
];
export const FOOTER = [
  area("tag", "Line under the logo", 2, { max: 300 }),
  t("heading", "Contact heading", { max: 80 }),
  area("privacy", "Privacy note", 2, { max: 500 }),
  t("base", "Bottom line"),
];
export const CONTACT = [
  t("email", "Email", { max: 200, required: true, hint: "Shown on the website. Messages from the contact form are under Enquiries, and are emailed too." }),
  t("phone", "Phone", { max: 40, hint: "Optional." }),
  t("location", "Location", { max: 120 }),
  t("services", "Services line", { max: 200 }),
  list("social", "Social links", "link", [t("label", "Name", { half: true, max: 40, required: true }), link("link", "Link", { half: true, required: true, hint: "The full address, starting with https://" })], { max: 12, title: "label" }),
];

export const FONTS = {
  fraunces: ["Fraunces", '"Fraunces", Georgia, "Times New Roman", serif'],
  inter: ["Inter", '"Inter", system-ui, -apple-system, sans-serif'],
  georgia: ["Georgia", 'Georgia, "Times New Roman", serif'],
  palatino: ["Palatino", '"Palatino Linotype", Palatino, "Book Antiqua", serif'],
  helvetica: ["Helvetica / Arial", '"Helvetica Neue", Helvetica, Arial, sans-serif'],
  verdana: ["Verdana", "Verdana, Geneva, sans-serif"],
  system: ["The visitor’s system font", "system-ui, -apple-system, sans-serif"],
  mono: ["Typewriter", 'ui-monospace, "Courier New", monospace'],
  custom: ["Your uploaded font", '"Uploaded", system-ui, sans-serif'],
};
const fontOptions = Object.entries(FONTS).map(([value, [label]]) => [value, label]);
export const THEME = [
  ...[["bg", "Background"], ["panel", "Lighter background band"], ["surface", "Cards"], ["surface2", "Form fields"],
    ["text", "Text"], ["muted", "Secondary text"], ["accent", "Accent"], ["accentStrong", "Bright accent"]]
    .map(([key, label]) => ({ kind: "colour", key, label, half: true })),
  { kind: "select", key: "headingFont", label: "Headline font", half: true, options: fontOptions },
  { kind: "select", key: "bodyFont", label: "Text font", half: true, options: fontOptions },
  { kind: "font", key: "fontFile", label: "Upload a font", hint: "A .woff2 file you have the rights to use. Then choose “Your uploaded font” above." },
  photo("logo", "Logo", { standard: "/assets/dcruz-logo-cream-sm.png", hint: "Shown at the top and bottom of every page. A wide logo with a transparent background works best." }),
];

/** Paths the site already uses for other things. */
export const RESERVED_SLUGS = ["admin", "assets", "media", "index", "404", "cdn-cgi"];

export function blank(fields) {
  return Object.fromEntries(fields.map((f) => {
    const empty = { list: [], lines: [], bool: false, photo: null, font: "", number: "", select: f.options?.[0][0] }[f.kind];
    return [f.key, structuredClone(f.initial ?? (empty === undefined ? "" : empty))];
  }));
}
