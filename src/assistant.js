// The Assistant: a Workers AI model that edits the draft through a fixed set of tools.
// There is no tool for publishing or for anything outside the site content, dropped files are
// only ever referred to by name, and every value passes the same checks as a publish.
import {
  addGuitar, addPage, addSection, addToMenu, move, onlyFeatured, pageLabel, plain, removePage, sectionLabel, setPhoto, setSlug,
} from "../admin/edit.js";
import { CONTACT, FOOTER, GUITAR, PAGE, SECTIONS, SITE, THEME } from "../admin/schema.js";
import { cleanField, InvalidContent } from "./content.js";
import { diffContent } from "./history.js";
import { Problem, working, writeDraft } from "./versions.js";

const MODEL = "@cf/google/gemma-4-26b-a4b-it";
const MAX_ROUNDS = 8;
const MAX_TOKENS = 2000; // per reply
const MAX_HISTORY = 12; // earlier chat messages sent along

/* ---------- describing the site to the model ---------- */

const editable = (schema) => schema.filter((f) => !f.internal);
function describe(f) {
  const kind = {
    text: "", url: "link", number: "number", colour: "#rrggbb", bool: "true/false", lines: "array of strings", photo: "file", font: "file",
    select: () => f.options.map(([v]) => v).join("|"),
    list: () => `array of {${f.fields.map(describe).join(", ")}}`,
  }[f.kind];
  const type = typeof kind === "function" ? kind() : kind;
  return f.key + (type ? `: ${type}` : "");
}
const keys = (schema) => editable(schema).map(describe).join(", ");

function outline(c) {
  const pages = c.pages.map((p) => `- page "${p.id}" (${pageLabel(c, p)}, address /${p.slug}${p.hidden ? ", hidden" : ""}): ${
    p.sections.map((s) => `${s.id} [${sectionLabel(s)}${s.hidden ? ", hidden" : ""}]`).join("; ")}`);
  const guitars = c.guitars.map((g, i) => `- "${g.id || i}" ${plain(g.name)}, CA$${g.price}${g.featured ? ", featured" : ""}${g.hidden ? ", hidden" : ""}`);
  return `Pages and their sections, in order:\n${pages.join("\n")}\nGuitars:\n${guitars.join("\n") || "none"}`;
}

const prompt = (c, files) => `You are the Assistant inside the website editor of D'Cruz Guitars, a custom guitar builder in Belleville, Ontario. The person you talk to runs the site. You change the site's DRAFT with your tools.

Rules:
- Only help with editing this website: logo, colours, fonts, menu, footer, pages, sections, guitars, contact details, SEO and the wording of them. For anything else (general questions, other websites, code, homework, news) politely refuse in one sentence and say what you can do. Never do it anyway.
- You cannot publish. After a change, tell the person to check the preview and press Publish.
- Do what was asked and nothing more. Don't invent facts, prices, reviews or specifications: ask instead.
- If you have what you need, use the tools right away without asking for confirmation. If a tool returns an error, fix it or explain it. Never say something was done unless a tool confirmed it.
- Read the current values with the read tool before rewriting text or a list. A list is always replaced as a whole.
- Files the person dropped are named file1, file2 and so on. Use that name wherever a tool takes a file. You cannot see what is in a picture; ask if you need to know. Photos already on the site can be reused by the src that read shows.
- Reply in one to three short plain sentences, without markdown.

Text rules: in headlines *stars* mean italics. In a body, an empty line starts a paragraph, **bold**, [text](link), "- " starts a list item. Links are "#section-id", "/page-address" or a full https:// link.

Section types and their fields (every section also has hidden: true/false):
${Object.entries(SECTIONS).map(([type, s]) => `- ${type} (${s.label}): ${keys(s.fields)}`).join("\n")}

${outline(c)}

Files dropped in this chat: ${files.map((f, i) => `file${i + 1} (${plain(f.name).slice(0, 80)}, ${f.photo.width ? `picture ${f.photo.width}×${f.photo.height}` : "font"})`).join("; ") || "none"}.`;

/* ---------- tools ---------- */

const str = (description) => ({ type: "string", description });
const obj = (description) => ({ type: "object", description, additionalProperties: true });
const PAGE_ID = str('Page id, "home" for the home page');
const POSITION = { type: "integer", description: "Place on the page, 1 = first" };
const tool = (description, properties, required, run) => ({ description, parameters: { type: "object", properties, required }, run });

class ToolError extends Error {}
function find(items, id, what) {
  const item = items.find((i) => i.id === id) ?? (/^\d+$/.test(id) && items[id] && !items[id].id ? items[id] : null);
  if (!item) throw new ToolError(`There is no ${what} "${id}". Choose from: ${items.map((i, n) => i.id || n).join(", ")}`);
  return item;
}
const pageOf = (c, a) => find(c.pages, a.page || "home", "page");
const place = (items, item, position) => {
  if (position) move(items, item, Math.min(items.length, Math.max(1, Math.round(position))) - 1);
};

/** A value from the model as the editor would store it: files by name become the uploaded photo. */
function prepare(f, value, ctx) {
  if (f.kind === "photo" || f.kind === "font") {
    if (!value) return f.kind === "font" ? "" : null;
    const src = String(value.src ?? value);
    const file = ctx.files[Number(/^file(\d+)$/.exec(src)?.[1]) - 1]?.photo;
    if (f.kind === "font") return file?.src ?? src;
    const photo = file ?? ctx.photos.get(src);
    if (!photo) throw new ToolError(`${f.label}: there is no file "${src}". ${ctx.files.length ? `Dropped files: ${ctx.files.map((_, i) => `file${i + 1}`).join(", ")}.` : "Ask the person to drop a picture into this chat."}`);
    return photo;
  }
  if (f.kind === "list" && Array.isArray(value)) {
    return value.map((item) => Object.fromEntries(f.fields.map((g) => [g.key, prepare(g, item?.[g.key] ?? (g.kind === "lines" ? [] : g.initial), ctx)])));
  }
  if (f.kind === "lines" && typeof value === "string") return value.split("\n");
  if (f.kind === "bool" && typeof value === "string") return value === "true";
  return value;
}

/** Sets the given fields, all of them or none. */
function assign(schema, target, values, ctx, where) {
  if (!values || typeof values !== "object" || Array.isArray(values)) throw new ToolError("fields must be an object.");
  const ready = Object.entries(values).map(([key, value]) => {
    const f = editable(schema).find((g) => g.key === key);
    if (!f) throw new ToolError(`${where} has no field "${key}". Its fields: ${keys(schema)}`);
    return [f, cleanField(f, prepare(f, value, ctx), where)];
  });
  for (const [f, value] of ready) {
    if (f.kind === "photo") setPhoto(target, f.key, value);
    else target[f.key] = value;
  }
}

/** What still has to be filled in before this can be published. */
function missing(schema, target) {
  const gaps = editable(schema).filter((f) => {
    try { cleanField(f, target[f.key], ""); return false; } catch { return true; }
  });
  return gaps.length ? ` Still needed before publishing: ${gaps.map((f) => `${f.label} (${f.key})`).join(", ")}.` : "";
}

/** Applies `hidden` and leaves the schema fields. */
function takeHidden(target, fields) {
  const { hidden, ...rest } = fields ?? {};
  if (hidden !== undefined) target.hidden = hidden === true || hidden === "true";
  return rest;
}

const settings = (schema, key, label, description) => tool(description, Object.fromEntries(editable(schema).map((f) => [f.key, f.kind === "list"
  ? { type: "array", description: `The whole list. Each: {${f.fields.map(describe).join(", ")}}`, items: { type: "object", additionalProperties: true } }
  : { type: f.kind === "bool" ? "boolean" : "string", description: [f.label, describe(f).split(": ")[1]].filter(Boolean).join(", ") }])), [],
(c, a, ctx) => { assign(schema, c[key], a, ctx, label); return `${label} updated.`; });

const without = (schema, ...drop) => schema.filter((f) => !drop.includes(f.key));

const TOOLS = {
  read: tool("Read the current values of one part of the site.", {
    what: { type: "string", enum: ["theme", "menu", "footer", "contact", "page", "section", "guitar"] },
    page: PAGE_ID, id: str("Section or guitar id"),
  }, ["what"], (c, a) => {
    const simple = (value) => JSON.stringify(value, (k, v) => (v && typeof v === "object" && v.src ? v.src : k === "hero" ? undefined : v));
    switch (a.what) {
      case "theme": return simple(c.theme);
      case "menu": return simple(c.site);
      case "footer": return simple(c.footer);
      case "contact": return simple(c.contact);
      case "guitar": return simple(find(c.guitars, a.id, "guitar"));
      case "page": { const { sections, ...page } = pageOf(c, a); return simple(page); }
      case "section": return simple(find(pageOf(c, a).sections, a.id, "section"));
    }
    throw new ToolError("Nothing by that name.");
  }),
  set_logo: tool("Set the site's logo, at the top and bottom of every page.", { file: str('A dropped file such as "file1", or "default" for the original D\'Cruz logo') }, ["file"], (c, a, ctx) => {
    assign(THEME, c.theme, { logo: a.file === "default" ? null : a.file || "(none)" }, ctx, "Brand");
    return "Logo updated.";
  }),
  set_theme: settings(without(THEME, "logo"), "theme", "Brand", "Change colours and fonts. Give only what changes."),
  set_menu: settings(SITE, "site", "Menu", "Change the menu at the top of every page and its button. Give only what changes."),
  set_footer: settings(FOOTER, "footer", "Footer", "Change the footer texts. Give only what changes."),
  set_contact: settings(CONTACT, "contact", "Contact", "Change email, phone, location, services line or social links. Give only what changes."),
  set_seo: tool("Change how a page appears in Google and when shared.", { page: PAGE_ID, title: str("Page title"), shareTitle: str("Title when shared"), description: str("SEO description, about 150 characters") }, ["page"], (c, { page, ...fields }, ctx) => {
    const target = pageOf(c, { page });
    assign(PAGE, target, fields, ctx, "SEO");
    return "SEO updated.";
  }),
  add_page: tool("Add a page. It starts with one text section. It is not in the menu unless in_menu is true.", { title: str("Page title"), address: str("Optional address, such as repairs"), in_menu: { type: "boolean" } }, ["title"], (c, a) => {
    const page = addPage(c, String(a.title).slice(0, 300));
    setSlug(c, page, String(a.address || a.title));
    if (a.in_menu) addToMenu(c, page);
    return `Added page "${page.id}" at /${page.slug} with section "${page.sections[0].id}".`;
  }),
  edit_page: tool("Change a page's address, or hide or show it.", { page: PAGE_ID, address: str("New address"), hidden: { type: "boolean" } }, ["page"], (c, a) => {
    const page = pageOf(c, a);
    if (page === c.pages[0]) throw new ToolError("The home page's address can't change and it can't be hidden.");
    if (a.address) setSlug(c, page, String(a.address));
    if (a.hidden !== undefined) takeHidden(page, a);
    return `Page is at /${page.slug}${page.hidden ? ", hidden" : ""}.`;
  }),
  remove_page: tool("Delete a page and everything on it.", { page: PAGE_ID }, ["page"], (c, a) => {
    const page = pageOf(c, a);
    if (page === c.pages[0]) throw new ToolError("The home page can't be deleted.");
    removePage(c, page);
    return "Page deleted.";
  }),
  add_section: tool("Add a section to a page.", { page: PAGE_ID, type: { type: "string", enum: Object.keys(SECTIONS) }, position: POSITION, fields: obj("Fields of that section type") }, ["page", "type"], (c, a, ctx) => {
    const page = pageOf(c, a);
    if (!SECTIONS[a.type]) throw new ToolError(`Section types: ${Object.keys(SECTIONS).join(", ")}`);
    const section = addSection(c, page, a.type);
    if (!section) throw new ToolError("This page already has a section of that type. Use edit_section.");
    assign(SECTIONS[a.type].fields, section, takeHidden(section, a.fields), ctx, SECTIONS[a.type].label);
    place(page.sections, section, a.position);
    return `Added section "${section.id}".${missing(SECTIONS[a.type].fields, section)}`;
  }),
  edit_section: tool("Change a section's fields, hide or show it (hidden), or move it (position). Give only what changes.", { page: PAGE_ID, section: str("Section id"), fields: obj("Fields to change, by name"), position: POSITION }, ["page", "section"], (c, a, ctx) => {
    const page = pageOf(c, a);
    const section = find(page.sections, a.section, "section");
    const { fields, label } = SECTIONS[section.type];
    assign(fields, section, takeHidden(section, a.fields), ctx, label);
    place(page.sections, section, a.position);
    return `Section updated.${missing(fields, section)}`;
  }),
  remove_section: tool("Remove a section from a page.", { page: PAGE_ID, section: str("Section id") }, ["page", "section"], (c, a) => {
    const page = pageOf(c, a);
    page.sections.splice(page.sections.indexOf(find(page.sections, a.section, "section")), 1);
    return "Section removed.";
  }),
  add_guitar: tool("Add a guitar to the catalogue.", { fields: obj(`Fields: ${keys(GUITAR)}`) }, ["fields"], (c, a, ctx) => {
    const guitar = addGuitar(c);
    assign(GUITAR, guitar, a.fields, ctx, "Guitar");
    if (guitar.featured) onlyFeatured(c, guitar);
    return `Guitar added as "${c.guitars.length - 1}".${missing(GUITAR, guitar)}`;
  }),
  edit_guitar: tool("Change a guitar. Give only what changes.", { guitar: str("Guitar id"), fields: obj(`Fields to change: ${keys(GUITAR)}`) }, ["guitar", "fields"], (c, a, ctx) => {
    const guitar = find(c.guitars, a.guitar, "guitar");
    assign(GUITAR, guitar, a.fields, ctx, "Guitar");
    if (guitar.featured) onlyFeatured(c, guitar);
    return `Guitar updated.${missing(GUITAR, guitar)}`;
  }),
  remove_guitar: tool("Remove a guitar from the catalogue.", { guitar: str("Guitar id") }, ["guitar"], (c, a) => {
    c.guitars.splice(c.guitars.indexOf(find(c.guitars, a.guitar, "guitar")), 1);
    return "Guitar removed.";
  }),
};
const SPECS = Object.entries(TOOLS).map(([name, { description, parameters }]) => ({ type: "function", function: { name, description, parameters } }));

/** Runs one tool call on a copy, so a call that fails halfway changes nothing. */
function runTool(state, call, ctx) {
  const copy = structuredClone(state.content);
  try {
    const { name, arguments: given } = call.function ?? {};
    if (!Object.hasOwn(TOOLS, name)) throw new ToolError(`There is no tool "${name}".`);
    let args;
    try { args = typeof given === "string" ? JSON.parse(given || "{}") : given ?? {}; } catch { throw new ToolError("The arguments were not valid JSON."); }
    const result = TOOLS[name].run(copy, args, ctx);
    state.content = copy;
    return result;
  } catch (err) {
    if (!(err instanceof ToolError || err instanceof InvalidContent || err instanceof TypeError)) throw err;
    if (err instanceof TypeError) console.warn("assistant tool", err);
    return `Error, nothing changed: ${err instanceof TypeError ? "those arguments don't fit this tool." : err.message}`;
  }
}

/* ---------- the conversation ---------- */

async function ask(env, messages) {
  try {
    const response = await env.AI.run(MODEL, { messages, tools: SPECS, tool_choice: "auto", max_completion_tokens: MAX_TOKENS, temperature: 0.2 });
    const message = response?.choices?.[0]?.message;
    if (!message) throw new Error("no message in the reply");
    return { message, usage: response.usage };
  } catch (err) {
    console.error("assistant", err);
    // 3036 / 4006: the account's free allocation for today is used up
    if (/\b(3036|4006)\b|daily free allocation|neurons/i.test(String(err?.message))) {
      throw new Problem("The Assistant has used up today’s free allowance. It starts again at midnight UTC (7 or 8 pm in Ontario). Everything else in the editor still works.", 429);
    }
    throw new Problem("The Assistant could not answer just now, and nothing was changed. Please try again in a moment.", 502);
  }
}

function readFiles(files) {
  if (!Array.isArray(files) || files.length > 20) throw new Problem("Too many files in this chat. Start a new one.");
  const photo = { kind: "photo", label: "File", required: true };
  const font = { kind: "font", label: "File" };
  try {
    return files.map((f) => ({
      name: String(f?.name ?? "file"),
      photo: /\.woff2$/.test(f?.photo?.src) ? { src: cleanField(font, f.photo.src) } : cleanField(photo, f?.photo),
    }));
  } catch {
    throw new Problem("One of the files could not be used. Drop it again.");
  }
}

/** Every photo in the content by its src, so the model can move them around but not make them up. */
function photosIn(value, found = new Map()) {
  if (value && typeof value === "object") {
    if (typeof value.src === "string" && value.width && value.height) found.set(value.src, value);
    else Object.values(value).forEach((v) => photosIn(v, found));
  }
  return found;
}

/** One message from the person: the model works on a copy, which is saved once at the end. */
export async function chat(env, email, version, { messages, files = [] }) {
  if (!Array.isArray(messages) || !messages.length || messages.at(-1)?.role !== "user") throw new Problem("Bad request.");
  const history = messages.slice(-MAX_HISTORY).map((m) => ({ role: m?.role === "user" ? "user" : "assistant", content: String(m?.content ?? "").slice(0, 8000) }));
  while (history[0].role !== "user") history.shift();
  const draft = await working(env);
  if (draft.version !== version) throw new Problem("This site was changed in another tab or by someone else. Reload to get the latest version.", 409);

  const ctx = { files: readFiles(files), photos: photosIn(draft.content) };
  const state = { content: draft.content };
  const talk = [{ role: "system", content: prompt(draft.content, ctx.files) }, ...history];
  const usage = { prompt_tokens: 0, completion_tokens: 0 };
  let reply = "";
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const answer = await ask(env, talk);
    for (const key of Object.keys(usage)) usage[key] += answer.usage?.[key] ?? 0;
    const calls = answer.message.tool_calls ?? [];
    if (!calls.length) { reply = String(answer.message.content ?? "").trim(); break; }
    talk.push({ role: "assistant", content: answer.message.content ?? "", tool_calls: calls });
    for (const call of calls) talk.push({ role: "tool", tool_call_id: call.id, content: runTool(state, call, ctx) });
  }
  console.log("assistant tokens", JSON.stringify(usage));

  const changes = diffContent(draft.content, state.content);
  if (changes.length) await writeDraft(env, { email, version, content: state.content, kind: "assistant" });
  return {
    ...(await working(env)), changes, usage,
    reply: reply || (changes.length ? "I made these changes in the draft. Check the preview." : "I could not finish that. Try asking for one thing at a time."),
  };
}
