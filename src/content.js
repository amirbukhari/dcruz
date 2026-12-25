// The shape of the stored content. Everything the admin saves is rebuilt through here,
// so the renderer only ever sees known fields with safe URLs, colours and numbers.

export class InvalidContent extends Error {}

// While true, problems are patched over with safe stand-ins instead of thrown. Only set
// inside draftForPreview, which is synchronous, so requests can't see each other's mode.
let forgiving = false;
function fail(message, standIn) {
  if (!forgiving) throw new InvalidContent(message);
  return standIn;
}

function text(value, label, { max = 300, required = false } = {}) {
  const clean = String(value ?? "").replace(/\r\n?/g, "\n").trim();
  if (required && !clean) return fail(`${label} is empty.`, "…");
  if (clean.length > max) return fail(`${label} is too long (${max} characters at most).`, clean.slice(0, max));
  return clean;
}
function dollars(value, label) {
  const n = Number(value);
  if (value === "" || value == null || !Number.isInteger(n) || n < 0 || n > 1_000_000) return fail(`${label} must be a whole dollar amount.`, 0);
  return n;
}
function colour(value, label, optional) {
  if (optional && !value) return "";
  return /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : fail(`${label} is not a colour.`, "#888888");
}
function list(value, label, max) {
  if (!Array.isArray(value)) throw new InvalidContent(`${label} is missing.`);
  if (value.length > max) return fail(`${label}: ${max} at most.`, value.slice(0, max));
  return value;
}
const NO_PHOTO = { src: "favicon.svg", width: 400, height: 1200 };

function photo(value, label) {
  const src = String(value?.src ?? "");
  if (!src) return fail(`${label} needs a photo.`, NO_PHOTO);
  if (!/^(assets\/[a-z0-9/-]+\.webp|\/media\/[0-9a-f-]{36}\.(webp|png|jpg))$/.test(src)) return fail(`${label} has an unknown photo.`, NO_PHOTO);
  const size = (n) => (Number.isInteger(n) && n > 0 && n <= 6000 ? n : fail(`${label} has an unknown photo.`, 1));
  const clean = { src, width: size(value.width), height: size(value.height) };
  if (value.small) {
    const { src: smallSrc, width } = photo({ ...value.small, height: 1 }, label);
    clean.small = { src: smallSrc, width };
  }
  return clean;
}

export const CATEGORIES = ["partscaster", "custom", "vintage"];

export function cleanContent(c) {
  if (!c || typeof c !== "object") throw new InvalidContent("Nothing to save.");

  const guitars = list(c.guitars, "Guitars", 60).map((g, i) => {
    const name = text(g?.name, `Guitar ${i + 1}: name`, { max: 120, required: true });
    let id = String(g?.id ?? "");
    if (!/^g-[a-z0-9-]{1,60}$/.test(id)) id = fail(`${name} has a bad link id.`, `g-draft-${i}`);
    const category = CATEGORIES.includes(g?.category) ? g.category : fail(`${name} needs a category.`, "custom");
    return {
      id,
      name,
      category,
      tag: text(g.tag, `${name}: label`, { max: 40, required: true }),
      price: dollars(g.price, `${name}: price`),
      description: text(g.description, `${name}: description`, { max: 1000, required: true }),
      specs: list(g.specs, `${name}: details`, 12).map((s) => text(s, `${name}: details`)).filter(Boolean),
      finish: text(g.finish, `${name}: finish`, { max: 60, required: true }),
      swatch: colour(g.swatch, `${name}: finish colour`),
      swatch2: colour(g.swatch2, `${name}: second colour`, true),
      glow: colour(g.glow, `${name}: glow colour`),
      photo: photo(g.photo, name),
      hero: g.hero ? photo(g.hero, name) : null,
      alt: text(g.alt, `${name}: photo description`, { required: true }),
      featured: Boolean(g.featured),
      hidden: Boolean(g.hidden),
    };
  });
  if (new Set(guitars.map((g) => g.id)).size !== guitars.length) fail("Two guitars share the same link id.");
  if (!guitars.length) fail("Add at least one guitar.");
  if (guitars.length && guitars.every((g) => g.hidden)) {
    fail("Keep at least one guitar visible on the site.");
    guitars[0].hidden = false; // the page can't be drawn without one, so the preview keeps the first
  }
  if (guitars.filter((g) => g.featured).length > 1) fail("Only one guitar can be the featured one.");

  const email = text(c.contact?.email, "Contact email", { required: true, max: 200 });
  if (!/^[^\s@<>"'?&]+@[^\s@<>"'?&]+\.[^\s@<>"'?&]+$/.test(email)) fail("Contact email is not a valid address.");
  const phone = text(c.contact?.phone, "Phone", { max: 40 });
  if (phone && !/^[+\d][\d\s().-]{6,}$/.test(phone)) fail("Phone is not a valid number.");

  const pricing = {
    partscasterFrom: dollars(c.pricing?.partscasterFrom, "Partscasters from"),
    customFrom: dollars(c.pricing?.customFrom, "Custom builds from"),
    customTo: dollars(c.pricing?.customTo, "Custom builds up to"),
  };
  if (pricing.customTo < pricing.customFrom) fail("Custom builds: the top price is below the starting price.");

  return {
    hero: {
      eyebrow: text(c.hero?.eyebrow, "Hero small line"),
      title: text(c.hero?.title, "Hero headline", { required: true }),
      lede: text(c.hero?.lede, "Hero text", { max: 1000 }),
    },
    about: {
      title: text(c.about?.title, "About headline", { required: true }),
      body: text(c.about?.body, "About text", { max: 5000 }),
      tagline: text(c.about?.tagline, "About closing line"),
      photo: photo(c.about?.photo, "About"),
      alt: text(c.about?.alt, "About photo description", { required: true }),
    },
    pricing,
    guitars,
    testimonials: list(c.testimonials, "Testimonials", 30).map((t, i) => ({
      quote: text(t?.quote, `Testimonial ${i + 1}: quote`, { max: 1000, required: true }),
      name: text(t?.name, `Testimonial ${i + 1}: name`, { max: 120, required: true }),
    })),
    ordering: text(c.ordering, "Ordering terms", { max: 1000 }),
    contact: {
      email,
      phone,
      location: text(c.contact?.location, "Location", { max: 120 }),
      services: text(c.contact?.services, "Services line", { max: 200 }),
    },
    social: list(c.social, "Social links", 12).map((s, i) => {
      const label = text(s?.label, `Social link ${i + 1}: name`, { max: 40, required: true });
      let url;
      try { url = new URL(s?.url); } catch { /* reported below */ }
      if (url?.protocol !== "https:") return fail(`${label}: enter the full link, starting with https://`, { label, url: "#" });
      return { label, url: url.href };
    }),
  };
}

/** The draft as the preview should draw it. Throws only if it isn't content at all. */
export function draftForPreview(content) {
  forgiving = true;
  try {
    const guitars = content?.guitars;
    return cleanContent(Array.isArray(guitars) && !guitars.length ? { ...content, guitars: [{ specs: [] }] } : content);
  } finally {
    forgiving = false;
  }
}
