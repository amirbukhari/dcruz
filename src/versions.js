// The draft, the published versions and the history of both, in D1.
//
// Versions are named p<rev> (published) and e<id> (a draft as it was after an edit); "live" and
// "draft" are the current ones. Nothing here ever deletes a published version or an edit.
import { nameGuitars } from "../admin/edit.js";
import { cleanContent, draftForPreview, InvalidContent } from "./content.js";
import DEFAULTS from "./default.json";
import { diffContent, mergeTyping } from "./history.js";

/** Something the person can act on, with its HTTP status. */
export class Problem extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
const conflict = () => new Problem("This site was changed in another tab or by someone else. Reload to get the latest version.", 409);

// Until something is published from the section editor, the site is the default layout.
const read = (text) => {
  const content = JSON.parse(text);
  return content?.version === 2 ? content : null;
};

/** What visitors see. Nothing on the public side reads the draft or edits tables. */
export async function latest(env) {
  const row = await env.DB.prepare("SELECT rev, json, saved_at FROM content ORDER BY rev DESC LIMIT 1").first();
  const content = row && read(row.json);
  return content ? { rev: row.rev, savedAt: row.saved_at, content } : { rev: 0, savedAt: "2026-12-25", content: DEFAULTS };
}

/** What the editor works on: the draft if there is one, else the published content. */
export async function working(env) {
  const draft = await env.DB.prepare("SELECT version, json FROM draft WHERE id = 1").first();
  const content = draft.json ? JSON.parse(draft.json) : (await latest(env)).content;
  return { version: draft.version, hasDraft: Boolean(draft.json), content };
}

/** The content of any version, or null if there is no such version. */
export async function loadVersion(env, name) {
  if (name === "draft") return (await working(env)).content;
  if (name === "live") return (await latest(env)).content;
  const [, kind, id] = /^([pe])(\d{1,12})$/.exec(name) || [];
  if (!kind) return null;
  const sql = kind === "p" ? "SELECT json FROM content WHERE rev = ?" : "SELECT json FROM edits WHERE id = ?";
  const text = await env.DB.prepare(sql).bind(Number(id)).first("json");
  return text ? read(text) ?? DEFAULTS : null;
}

/* ---------- writing: one transaction each, applied only if the draft is still `version` ---------- */

const IS_CURRENT = "(SELECT version FROM draft WHERE id = 1) = ?";

/** Puts a draft that is not in the history yet (saved before there was one) into it. */
const keepDraft = (env, version) => env.DB.prepare(
  `INSERT INTO edits (saved_at, saved_by, kind, changes, json)
   SELECT COALESCE(saved_at, ''), COALESCE(saved_by, ''), 'edit', '[]', json FROM draft
   WHERE id = 1 AND version = ? AND json IS NOT NULL AND json IS NOT (SELECT json FROM edits ORDER BY id DESC LIMIT 1)`,
).bind(version);

/**
 * Every change to the draft goes through here, and is recorded. Returns the new draft version.
 * `entry` ({ from }: the content before) keeps several writes in one history entry, for the Assistant.
 */
export async function writeDraft(env, { email, version, content, kind = "edit", source = null, clear = false, entry = null }) {
  try {
    draftForPreview(content); // half-finished is fine, but it has to be something the editor can reopen
  } catch {
    throw new Problem("Bad request.");
  }
  const before = await working(env);
  if (before.version !== version) throw conflict();
  const text = JSON.stringify(content);
  const changes = diffContent(before.content, content);
  const last = kind === "edit" && before.hasDraft
    ? await env.DB.prepare("SELECT id, saved_at, saved_by, kind, changes, json FROM edits ORDER BY id DESC LIMIT 1").first() : null;
  const now = new Date();
  const merged = last && last.json === JSON.stringify(before.content) ? mergeTyping(last, email, now.getTime(), changes) : null;

  const steps = [keepDraft(env, version)];
  if (entry?.id) {
    steps.push(env.DB.prepare(`UPDATE edits SET saved_at = ?, changes = ?, json = ? WHERE id = ? AND ${IS_CURRENT}`)
      .bind(now.toISOString(), JSON.stringify(diffContent(entry.from, content)), text, entry.id, version));
  } else if (merged) {
    steps.push(env.DB.prepare(`UPDATE edits SET saved_at = ?, changes = ?, json = ? WHERE id = ? AND ${IS_CURRENT}`)
      .bind(now.toISOString(), JSON.stringify(merged), text, last.id, version));
  } else if (changes.length || kind !== "edit") {
    steps.push(env.DB.prepare(`INSERT INTO edits (saved_at, saved_by, kind, source, changes, json) SELECT ?, ?, ?, ?, ?, ? WHERE ${IS_CURRENT}`)
      .bind(now.toISOString(), email, kind, source, JSON.stringify(changes), text, version));
  }
  steps.push(env.DB.prepare("UPDATE draft SET version = version + 1, json = ?, saved_at = ?, saved_by = ? WHERE id = 1 AND version = ?")
    .bind(clear ? null : text, now.toISOString(), email, version));
  const results = await env.DB.batch(steps);
  if (!results.at(-1).meta.changes) throw conflict();
  if (entry && !entry.id) entry.id = results.at(-2).meta.last_row_id;
  return version + 1;
}

export const discardDraft = async (env, email, version) =>
  writeDraft(env, { email, version, content: (await latest(env)).content, kind: "discard", clear: true });

export async function restoreVersion(env, email, version, name) {
  const content = /^[pe]/.test(name) && await loadVersion(env, name);
  if (!content) throw new Problem("That version was not found.", 404);
  return writeDraft(env, { email, version, content, kind: "restore", source: name });
}

/** Publishes the draft, or with `name` that older version. Either way it becomes a new version, and the draft ends. */
export async function publishVersion(env, email, version, { name, note }) {
  const draft = await working(env);
  if (draft.version !== version) throw conflict();
  if (!name && !draft.hasDraft) throw new Problem("There is nothing to publish.");
  let content = draft.content;
  if (name) {
    content = /^[pe]/.test(name) && await loadVersion(env, name);
    if (!content) throw new Problem("That version was not found.", 404);
    content = structuredClone(content);
    nameGuitars(content);
  }
  try {
    content = cleanContent(content);
  } catch (err) {
    if (err instanceof InvalidContent) throw new Problem(err.message);
    throw err;
  }
  const text = JSON.stringify(content);
  const photos = [...text.matchAll(/"\/media\/([^"]+)"/g)].map((m) => m[1]);
  const changes = diffContent((await latest(env)).content, content);
  const [, inserted] = await env.DB.batch([
    keepDraft(env, version),
    env.DB.prepare(
      `INSERT INTO content (rev, json, saved_at, saved_by, note, source, changes)
       SELECT (SELECT MAX(rev) FROM content) + 1, ?, ?, ?, ?, ?, ? WHERE ${IS_CURRENT}`,
    ).bind(text, new Date().toISOString(), email, String(note ?? "").trim().slice(0, 200) || null, name || null, JSON.stringify(changes), version),
    env.DB.prepare(`UPDATE photos SET published = 1 WHERE name IN (SELECT value FROM json_each(?)) AND ${IS_CURRENT}`)
      .bind(JSON.stringify(photos), version),
    env.DB.prepare("UPDATE draft SET version = version + 1, json = NULL WHERE id = 1 AND version = ?").bind(version),
  ]);
  if (!inserted.meta.changes) throw conflict();
  return version + 1;
}

/* ---------- reading the history ---------- */

const PAGE_SIZE = 20;

/** Newest first. `before` is the number of the last entry already shown. */
export async function listHistory(env, kind, before) {
  const published = kind === "published";
  const sql = published
    ? `SELECT rev AS id, saved_at, saved_by, note, source, changes, json_extract(json, '$.version') IS NOT 2 AS original,
       rev = (SELECT MAX(rev) FROM content) AS live FROM content WHERE rev < ? ORDER BY rev DESC LIMIT ?`
    : "SELECT id, saved_at, saved_by, kind, source, changes FROM edits WHERE id < ? ORDER BY id DESC LIMIT ?";
  const { results } = await env.DB.prepare(sql).bind(before || Number.MAX_SAFE_INTEGER, PAGE_SIZE + 1).all();
  return {
    more: results.length > PAGE_SIZE,
    items: results.slice(0, PAGE_SIZE).map(({ changes, original, live, ...row }) => ({
      ...row, name: (published ? "p" : "e") + row.id, changes: changes ? JSON.parse(changes) : [],
      ...(published && { original: original === 1, live: live === 1 }),
    })),
  };
}

/** How a version differs from what visitors see now. */
export async function compareWithLive(env, name) {
  const content = await loadVersion(env, name);
  if (!content) throw new Problem("That version was not found.", 404);
  return { changes: diffContent((await latest(env)).content, content) };
}
