// What changed between two versions of the content, in the words the editor uses.
// Each change: { path, label, what: changed|added|removed|moved, before?, after?, typed? }
// `typed` marks fields edited by typing or dragging, whose autosaves are merged into one entry.
import { pageLabel, plain, sectionLabel } from "../admin/edit.js";
import { CONTACT, FOOTER, GUITAR, PAGE, SECTIONS, SITE, THEME } from "../admin/schema.js";

const MOST = 60;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const clip = (text) => (text.length > 160 ? text.slice(0, 160) + "…" : text);

/** Values as they compare: publishing trims text, so a trailing space is not a change. */
function normal(f, value) {
  if (value == null || value === "") return "";
  if (f.kind === "lines") return value.map((line) => String(line).trim());
  if (f.kind === "photo") return value.src ?? "";
  if (f.kind === "bool") return Boolean(value);
  return String(value).replace(/\r\n?/g, "\n").trim();
}

function shown(f, value) {
  if (f.kind === "photo" || f.kind === "font") return undefined;
  if (f.kind === "bool") return value ? "on" : "off";
  if (f.kind === "lines") return clip([...value].join(" · "));
  if (f.kind === "select") return f.options.find(([v]) => v === value)?.[1];
  return clip(value);
}

export function diffContent(a, b) {
  const changes = [];
  const add = (path, label, what, more) => changes.push({ path, label, what, ...more });

  function fields(schema, x, y, path, where) {
    for (const f of schema) {
      if (f.internal) continue;
      const at = `${path}.${f.key}`;
      const label = `${where} › ${f.label}`;
      if (f.kind === "list") { list(f, x?.[f.key] ?? [], y?.[f.key] ?? [], at, label); continue; }
      const before = normal(f, x?.[f.key]);
      const after = normal(f, y?.[f.key]);
      if (same(before, after)) continue;
      add(at, label, "changed", {
        before: shown(f, before), after: shown(f, after),
        typed: ["text", "url", "number", "lines", "colour"].includes(f.kind),
      });
    }
  }

  function list(f, x, y, path, label) {
    if (same(x, y)) return;
    if (y.length > x.length) add(path, label, "added", { after: `${y.length - x.length} ${f.noun}(s)` });
    else if (y.length < x.length) add(path, label, "removed", { before: `${x.length - y.length} ${f.noun}(s)` });
    else if (same(x.map((i) => JSON.stringify(i)).sort(), y.map((i) => JSON.stringify(i)).sort())) add(path, label, "moved");
    else y.forEach((item, i) => fields(f.fields, x[i], item, `${path}.${i}`, `${label} › ${f.noun} ${i + 1}`));
  }

  /** Things with an id. A guitar has none until its first publish, so those pair up by position. */
  function items(x, y, path, name, inside) {
    const pairs = y.map((item, i) => [item, x.find((o) => o.id && o.id === item.id) ?? (x[i] && !x[i].id ? x[i] : null)]);
    const kept = new Set(pairs.map(([, old]) => old));
    for (const old of x) if (!kept.has(old)) add(`${path}.${old.id}`, name(old, a), "removed");
    pairs.forEach(([item, old], i) => {
      const at = `${path}.${item.id || i}`;
      if (old) inside(old, item, at, name(item, b));
      else add(at, name(item, b), "added");
    });
    const order = pairs.map(([, old]) => old).filter(Boolean);
    if (!same(order.map((o) => x.indexOf(o)), order.map((o) => x.indexOf(o)).sort((m, n) => m - n))) return true;
    return false;
  }

  const hidden = (x, y, at, label) => {
    if (Boolean(x.hidden) !== Boolean(y.hidden)) add(`${at}.hidden`, label, "changed", { before: x.hidden ? "hidden" : "shown", after: y.hidden ? "hidden" : "shown" });
  };

  fields(THEME, a.theme, b.theme, "theme", "Brand");
  fields(SITE, a.site, b.site, "site", "Menu");
  fields(FOOTER, a.footer, b.footer, "footer", "Footer");
  fields(CONTACT, a.contact, b.contact, "contact", "Contact");
  const moved = items(a.guitars, b.guitars, "guitars", (g) => `Guitars › ${plain(g.name) || "New guitar"}`,
    (x, y, at, label) => fields(GUITAR, x, y, at, label));
  if (moved) add("guitars", "Guitars › Order", "moved");
  items(a.pages, b.pages, "pages", (p, c) => `${pageLabel(c, p)} page`, (x, y, at, label) => {
    fields(PAGE, x, y, at, label);
    hidden(x, y, at, label);
    if ((x.slug ?? "") !== (y.slug ?? "")) add(`${at}.slug`, `${label} › Address`, "changed", { before: `/${x.slug}`, after: `/${y.slug}` });
    const reordered = items(x.sections, y.sections, `${at}.sections`, (s) => `${label} › ${sectionLabel(s)}`, (s, t, where, name) => {
      fields(SECTIONS[t.type].fields, s, t, where, name);
      hidden(s, t, where, name);
    });
    if (reordered) add(`${at}.sections`, `${label} › Section order`, "moved");
  });

  if (changes.length <= MOST) return changes;
  return [...changes.slice(0, MOST), { path: "", label: `${changes.length - MOST} more changes`, what: "more" }];
}

const MERGE_MS = 5 * 60 * 1000;

/**
 * Autosave runs at every pause in typing. When the same person is still typing in the same
 * fields, returns the combined change list for the newest entry; otherwise null.
 */
export function mergeTyping(last, by, now, changes) {
  if (last?.kind !== "edit" || last.saved_by !== by || now - Date.parse(last.saved_at) > MERGE_MS) return null;
  const old = JSON.parse(last.changes);
  if (!changes.length) return old; // a stray space: keep the entry, store the newest text
  if (!changes.every((c) => c.typed) || !same(old.map((c) => c.path), changes.map((c) => c.path))) return null;
  return changes.map((c, i) => ({ ...c, before: old[i].before }));
}
