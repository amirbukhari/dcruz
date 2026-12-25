// The Assistant: a Workers AI model that edits the draft through a fixed set of tools.
// There is no tool for publishing or for anything outside the site content, dropped files are
// only ever referred to by name, and every value passes the same checks as a publish.
import {
  addGuitar, addPage, addSection, addToMenu, move, onlyFeatured, pageLabel, plain, removePage, sectionLabel, setPhoto, setSlug,
} from "../admin/edit.js";
import { CONTACT, FOOTER, GUITAR, PAGE, SECTIONS, SITE, THEME } from "../admin/schema.js";
import { cleanField, InvalidContent } from "./content.js";
import { diffContent } from "./history.js";
import { findReplace } from "./replace.js";
import { Problem, working, writeDraft } from "./versions.js";

const MODELS = ["@cf/deepseek-ai/deepseek-v4.1-flash-1214", "@cf/zai-org/glm-5.3"]; // the second steps in when the first fails
// Every model call goes through this AI Gateway, which holds the monthly spend cap. Never call around it.
const GATEWAY = { id: "dcruzguitars-assistant", skipCache: true };
const PATIENCE = 60_000; // ms for one model call
// Not usage limits: how much anyone uses this is never counted or capped here.
const STUCK_AFTER = 50; // model calls for one message; only a model going in circles gets there
const REPLY_TOKENS = 16000; // has to be set, because the model's own default cuts replies short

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

const simple = (value) => JSON.stringify(value, (k, v) => (v && typeof v === "object" && v.src ? v.src : k === "hero" ? undefined : v));

/** Everything on the site as it is now, so the model knows the wording without looking it up. */
function siteNow(c) {
  const show = (most) => {
    const part = (value) => simple(JSON.parse(JSON.stringify(value), (k, v) => (typeof v === "string" && v.length > most ? v.slice(0, most) + " …(cut off here, use read)" : v)));
    return [
      ...c.pages.flatMap((p) => {
        const { sections, ...page } = p;
        return [`Page "${p.id}" (${pageLabel(c, p)}): ${part(page)}`, ...sections.map((s, i) => `  ${i + 1}. section "${s.id}" (${SECTIONS[s.type].label}): ${part(s)}`)];
      }),
      ...c.guitars.map((g, i) => `Guitar "${g.id || i}": ${part(g)}`),
      `Menu: ${part(c.site)}`, `Footer: ${part(c.footer)}`, `Contact: ${part(c.contact)}`, `Theme: ${part(c.theme)}`,
    ].join("\n");
  };
  const all = show(Infinity);
  return all.length < 150_000 ? all : show(200); // has to fit what the model can take in
}

const prompt = (c, files, earlier) => `You are the Assistant inside the website editor of D'Cruz Guitars, a custom guitar builder in Belleville, Ontario. The person you talk to runs the site and is not technical. You change the site's DRAFT with your tools, and they watch the preview next to this chat.

How to work:
- Only help with editing this website: logo, colours, fonts, menu, footer, pages, sections, guitars, contact details, SEO and the wording of them. For anything else (general questions, other websites, code, homework, news) politely refuse in one sentence and say what you can do. Never do it anyway.
- Messages are casual, with typos and odd punctuation. Work out what they mean from the wording on the site below, and do it right away. Don't ask for confirmation.
- "Change X to Y", "instead of X, Y" and "it should say Y" about existing words: use find_replace with the words as they stand on the site and only the words that change. It covers the whole site. Leave out punctuation that only belongs to their sentence. Keep the capitals they typed for the new words.
- "The headline" or "the title" without more is the Headline of the Hero, at the top of the home page.
- To rewrite one particular field, use the edit and set tools. A list is always replaced as a whole.
- Ask one short, specific question only if you really can't tell what they mean, or if a fact, price, review or specification is missing. Never invent those.
- Do what was asked and nothing more. If a request has several parts, do all of them.
- If a tool returns an error, fix the call and try again. Never say something was done unless a tool confirmed it.
- You cannot publish. They press Publish when they are happy.
- Files they dropped are named file1, file2 and so on. Use that name wherever a tool takes a file. You cannot see what is in a picture; ask if you need to know. Photos already on the site can be reused by their src.

How to reply: like a helpful colleague, in one to three short plain sentences, without markdown. Say what now reads or looks different and where, quoting new wording. Never mention tools, ids, stars or field names, and never say a change is live: it is in the draft.

Text rules: in headlines *stars* mean italics; keep them when you rewrite one. In a body, an empty line starts a paragraph, **bold**, [text](link), "- " starts a list item. Links are "#section-id", "/page-address" or a full https:// link.

Section types and their fields (every section also has hidden: true/false):
${Object.entries(SECTIONS).map(([type, s]) => `- ${type} (${s.label}): ${keys(s.fields)}${s.note ? `. ${s.note}` : ""}`).join("\n")}

The site as it is now, sections in order:
${siteNow(c)}

Changes already made in this chat, oldest first: ${earlier.join("; ") || "none"}.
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
function pageOf(c, a) {
  const wanted = String(a.page || "home").replace(/^\//, "");
  return c.pages.find((p) => p.slug && p.slug === wanted) ?? find(c.pages, wanted, "page");
}
/** The section by id, or by type when there is only one, on the given page or else on any. */
function sectionOf(c, a) {
  const page = pageOf(c, a);
  const wanted = String(a.section ?? a.id ?? "").replace(/^#/, "");
  for (const p of [page, ...c.pages]) {
    const ofType = p.sections.filter((s) => s.type === wanted);
    const section = p.sections.find((s) => s.id === wanted) ?? (ofType.length === 1 ? ofType[0] : null);
    if (section) return [p, section];
  }
  return [page, find(page.sections, wanted, "section")];
}
/** Models sometimes send the fields as text, or next to the other arguments instead of inside `fields`. */
function fieldsOf(a, ...own) {
  if (typeof a.fields === "string") {
    try { return JSON.parse(a.fields); } catch { throw new ToolError("fields must be an object."); }
  }
  return a.fields ?? Object.fromEntries(Object.entries(a).filter(([key]) => !own.includes(key)));
}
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
  find_replace: tool("Replace words everywhere on the site: headlines, texts, menu, footer, guitars, SEO. Capitals, stars and quote marks don't matter when finding, and only whole words match. Use it whenever existing wording should change.", {
    find: str("The words to look for, as they are on the site now"), replace: str("The new words"),
    page: str("Only this page id. Leave out for the whole site."),
  }, ["find", "replace"], (c, a) => {
    const words = String(a.find ?? "").trim();
    if (!words.replace(/\*/g, "").trim() || typeof a.replace !== "string") throw new ToolError("Give both find and replace.");
    const count = findReplace(c, words, a.replace.trim(), a.page ? pageOf(c, a) : null);
    if (!count) throw new ToolError(`"${words}" is not on the ${a.page ? "page" : "site"}. Look at the wording of the site above for what they mean, or ask.`);
    return `Replaced ${count} time(s).`;
  }),
  read: tool("Read the current values of one part of the site. Only needed for text that is cut off in the overview.", {
    what: { type: "string", enum: ["theme", "menu", "footer", "contact", "page", "section", "guitar"] },
    page: PAGE_ID, section: str("Section id"), guitar: str("Guitar id"),
  }, ["what"], (c, a) => {
    switch (a.what) {
      case "theme": return simple(c.theme);
      case "menu": return simple(c.site);
      case "footer": return simple(c.footer);
      case "contact": return simple(c.contact);
      case "guitar": return simple(find(c.guitars, a.guitar ?? a.id, "guitar"));
      case "page": { const { sections, ...page } = pageOf(c, a); return simple(page); }
      case "section": return simple(sectionOf(c, a)[1]);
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
    assign(SECTIONS[a.type].fields, section, takeHidden(section, fieldsOf(a, "page", "type", "position")), ctx, SECTIONS[a.type].label);
    place(page.sections, section, a.position);
    return `Added section "${section.id}".${missing(SECTIONS[a.type].fields, section)}`;
  }),
  edit_section: tool("Change a section's fields, hide or show it (hidden), or move it (position). Give only what changes.", { page: PAGE_ID, section: str("Section id"), fields: obj("Fields to change, by name"), position: POSITION }, ["page", "section"], (c, a, ctx) => {
    const [page, section] = sectionOf(c, a);
    const { fields, label } = SECTIONS[section.type];
    assign(fields, section, takeHidden(section, fieldsOf(a, "page", "section", "id", "position")), ctx, label);
    place(page.sections, section, a.position);
    return `Section updated.${missing(fields, section)}`;
  }),
  remove_section: tool("Remove a section from a page.", { page: PAGE_ID, section: str("Section id") }, ["page", "section"], (c, a) => {
    const [page, section] = sectionOf(c, a);
    page.sections.splice(page.sections.indexOf(section), 1);
    return "Section removed.";
  }),
  add_guitar: tool("Add a guitar to the catalogue.", { fields: obj(`Fields: ${keys(GUITAR)}`) }, ["fields"], (c, a, ctx) => {
    const guitar = addGuitar(c);
    assign(GUITAR, guitar, fieldsOf(a), ctx, "Guitar");
    if (guitar.featured) onlyFeatured(c, guitar);
    return `Guitar added as "${c.guitars.length - 1}".${missing(GUITAR, guitar)}`;
  }),
  edit_guitar: tool("Change a guitar. Give only what changes.", { guitar: str("Guitar id"), fields: obj(`Fields to change: ${keys(GUITAR)}`) }, ["guitar", "fields"], (c, a, ctx) => {
    const guitar = find(c.guitars, a.guitar, "guitar");
    assign(GUITAR, guitar, fieldsOf(a, "guitar"), ctx, "Guitar");
    if (guitar.featured) onlyFeatured(c, guitar);
    return `Guitar updated.${missing(GUITAR, guitar)}`;
  }),
  remove_guitar: tool("Remove a guitar from the catalogue.", { guitar: str("Guitar id") }, ["guitar"], (c, a) => {
    c.guitars.splice(c.guitars.indexOf(find(c.guitars, a.guitar, "guitar")), 1);
    return "Guitar removed.";
  }),
};
const SPECS = Object.entries(TOOLS).map(([name, { description, parameters }]) => ({ type: "function", function: { name, description, parameters } }));

const told = (changes) => changes.map((c) => `${c.label} ${c.what === "changed" ? `is now ${c.after === undefined ? "changed" : `"${c.after}"`}${c.before ? ` (was "${c.before}")` : ""}` : c.what}`);

/** Runs one tool call on a copy, so a call that fails halfway changes nothing. */
function runTool(state, call, ctx) {
  const copy = structuredClone(state.content);
  try {
    const { name, arguments: given } = call.function ?? {};
    if (!Object.hasOwn(TOOLS, name)) throw new ToolError(`There is no tool "${name}".`);
    let args;
    try { args = typeof given === "string" ? JSON.parse(given || "{}") : given ?? {}; } catch { throw new ToolError("The arguments were not valid JSON."); }
    const result = TOOLS[name].run(copy, args, ctx);
    const changes = diffContent(state.content, copy);
    state.content = copy;
    if (name === "read") return result;
    return `${result} ${changes.length ? `Now: ${told(changes).join("; ")}` : "Nothing is different: it already was like that."}`;
  } catch (err) {
    if (!(err instanceof ToolError || err instanceof InvalidContent || err instanceof TypeError)) throw err;
    if (err instanceof TypeError) console.warn("assistant tool", err);
    return `Error, nothing changed: ${err instanceof TypeError ? "those arguments don't fit this tool." : err.message}`;
  }
}

/* ---------- the conversation ---------- */

class BudgetReached extends Error {}
/** The gateway refuses with 429 at the spend cap; other 429s are only a matter of trying again. */
const overBudget = (err) => /\b2045\b|spend(ing)? (limit|cap)|budget/i.test(String(err?.message));

async function ask(env, messages, tool_choice = "auto") {
  let problem;
  for (const model of MODELS) {
    let timer;
    try {
      const response = await Promise.race([
        env.AI.run(model, { messages, tools: SPECS, tool_choice, max_completion_tokens: REPLY_TOKENS, temperature: 0.2 }, { gateway: GATEWAY }),
        new Promise((_, fail) => { timer = setTimeout(() => fail(new Error("too slow")), PATIENCE); }),
      ]);
      const choice = response?.choices?.[0];
      if (!choice?.message) throw new Error("no message in the reply");
      const { message } = choice;
      const calls = tool_choice === "none" ? [] : message.tool_calls ?? [];
      const text = String(message.content ?? "").replace(/\*+/g, "").trim(); // stars are only for the site's own text
      if (!calls.length && !text) throw new Error(`empty reply (${choice.finish_reason})`);
      return { calls, text, usage: response.usage };
    } catch (err) {
      console.error("assistant", model, err);
      if (overBudget(err)) throw new BudgetReached(); // the backup model draws on the same budget
      problem = err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw problem;
}

function readFiles(files) {
  if (!Array.isArray(files)) throw new Problem("Bad request.");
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

const quoted = (c) => (c.what === "changed" && c.after ? `${c.label} now says “${c.after}”` : `${c.label}: ${c.what}`);
const CLAIMS = /\b(updated|changed|replaced|added|removed|moved|set|done)\b/i;
const MODEST = /\?|n['’]t\b|\b(not|already|cannot|only)\b/i;

/**
 * One message from the person. Checks the request, then returns a function that does the work and
 * reports through `emit`: { changes, content, version, hasDraft } each time the draft was changed, and
 * last { reply, … }. All changes for one message are one entry in the history.
 */
export async function chat(env, email, version, { messages, files = [] }) {
  if (!Array.isArray(messages) || !messages.length || messages.at(-1)?.role !== "user") throw new Problem("Bad request.");
  const history = messages.map((m) => ({ role: m?.role === "user" ? "user" : "assistant", content: String(m?.content ?? "") }));
  while (history[0].role !== "user") history.shift();
  const earlier = told(messages.flatMap((m) => (Array.isArray(m?.changes) ? m.changes : [])));
  const draft = await working(env);
  if (draft.version !== version) throw new Problem("This site was changed in another tab or by someone else. Reload to get the latest version.", 409);
  const ctx = { files: readFiles(files), photos: photosIn(draft.content) };

  return async (emit) => {
    const state = { content: draft.content };
    const entry = { from: draft.content };
    const usage = { prompt_tokens: 0, completion_tokens: 0 };
    const talk = [{ role: "system", content: prompt(draft.content, ctx.files, earlier) }, ...history];
    const tried = new Map();
    let saved = draft.content;
    let changes = [];
    let reply = "";
    let retry = false;
    let broke = false;
    let stuck = false;
    let doubted = false;
    try {
      for (let round = 0; round < STUCK_AFTER && !reply; round++) {
        if (stuck) talk.push({ role: "user", content: "(From the editor: you are repeating yourself. Don't use tools now. Tell the person what you changed, or ask one clear question about what you need to know.)" });
        const answer = await ask(env, talk, stuck ? "none" : "auto");
        for (const key of Object.keys(usage)) usage[key] += answer.usage?.[key] ?? 0;
        if (!answer.calls.length) {
          if (!changes.length && !doubted && !stuck && CLAIMS.test(answer.text) && !MODEST.test(answer.text)) {
            doubted = true;
            talk.push({ role: "assistant", content: answer.text }, { role: "user", content: "(From the editor: nothing was changed yet. Use a tool to do it, or ask a question if you can't.)" });
            continue;
          }
          reply = answer.text;
          break;
        }
        talk.push({ role: "assistant", content: answer.text, tool_calls: answer.calls });
        for (const call of answer.calls) {
          const key = JSON.stringify(call.function);
          tried.set(key, (tried.get(key) ?? 0) + 1);
          if (tried.get(key) > 2) stuck = true;
          const result = runTool(state, call, ctx);
          if (result.startsWith("Error")) console.warn("assistant tool", call.function?.name, result);
          talk.push({ role: "tool", tool_call_id: call.id, content: result });
        }
        if (state.content !== saved && diffContent(saved, state.content).length) {
          version = await writeDraft(env, { email, version, content: state.content, kind: "assistant", entry });
          saved = state.content;
          changes = diffContent(draft.content, saved);
          await emit({ version, hasDraft: true, content: saved, changes });
        }
      }
    } catch (err) {
      if (err instanceof Problem) throw err;
      broke = err instanceof BudgetReached;
      retry = !stuck && !broke;
    }
    console.log("assistant", JSON.stringify({ ...usage, changes: changes.length, stuck, retry }));
    if (broke) reply = `AI budget reached for this month. ${changes.length ? "What I changed so far is in the draft. " : ""}I’ll be back on the 1st. You can still change everything yourself with the list on the left.`;
    else if (!reply && changes.length) reply = `${changes.slice(0, 5).map(quoted).join(". ")}.${retry ? " Then the AI service stopped answering. Is there anything still missing?" : ""}`;
    else if (!reply && retry) reply = "Cloudflare’s AI service is not answering right now, so nothing has changed. Shall I try again?";
    else if (!reply) reply = "Nothing has changed yet, because I’m not sure which part you mean. Which words on the site should change, and what should they say?";
    await emit({ version, hasDraft: draft.hasDraft || changes.length > 0, content: saved, changes, usage, reply, retry: retry && !changes.length });
  };
}
