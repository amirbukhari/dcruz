// The History screen: published versions and edits, each of which can be previewed,
// compared with the live site, restored as the draft, or published again.
import { api, button, changeList, confirmPublish, el, heading, hint, row, say, statusLine } from "./ui.js";

const when = (iso) => (iso ? new Date(iso).toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short" }) : "Earlier");
const KIND = { assistant: "Assistant", restore: "Restored", discard: "Draft discarded" };

export function versionName(name) {
  return name[0] === "p" ? `Version ${name.slice(1)}` : `Edit ${name.slice(1)}`;
}

/** app: { view(name, title), change(path, body, message), run(work), hasDraft() } */
export function historyPanel(app) {
  function entry(item, published) {
    const title = published ? (item.original ? "Original site" : versionName(item.name)) : item.changes[0]?.label ?? (KIND[item.kind] || "Draft saved");
    const more = !published && item.changes.length > 1 ? ` and ${item.changes.length - 1} more` : "";
    const summary = el("summary", {},
      el("span", { className: "entry-title", textContent: published ? title : (KIND[item.kind] && item.changes.length ? `${KIND[item.kind]}: ` : "") + title + more }),
      item.live && el("span", { className: "badge", textContent: "Live now" }),
      el("span", { className: "entry-meta", textContent: [when(item.saved_at), !item.original && item.saved_by].filter(Boolean).join(" · ") }),
      item.note && el("span", { className: "entry-note", textContent: `“${item.note}”` }),
      item.source && el("span", { className: "entry-meta", textContent: `${published ? "Published again from" : "From"} ${versionName(item.source)}` }));
    const node = el("details", { className: "item entry", name: "history" }, summary);
    node.dataset.version = item.name;
    const label = published ? title : `Edit from ${when(item.saved_at)}`;

    node.addEventListener("toggle", () => {
      if (!node.open) return;
      app.view(item.name, label);
      if (node.childElementCount > 1) return;
      const status = statusLine();
      const compared = el("div", {});
      const compare = button("Compare with live site", async () => {
        try {
          const { changes } = await api("GET", "compare?version=" + item.name);
          compared.replaceChildren(el("h3", { textContent: changes.length ? "Different from the live site (live → this version)" : "This is the same as the live site." }), ...(changes.length ? [changeList(changes)] : []));
          say(status, changes.length ? "Use “This version” and “Live site” above the preview to switch between them." : "");
        } catch (err) {
          say(status, err.message, true);
        }
      });
      const restore = button("Restore as draft", () => {
        if (!confirm(`Load “${label}” as your draft? Visitors see nothing until you publish.${app.hasDraft() ? " Your current draft is replaced, but stays in the history." : ""}`)) return;
        app.change("restore", { name: item.name }, `“${label}” is now your draft. Not on the website until you publish.`);
      });
      const republish = button(published ? "Republish this version" : "Publish this version", async () => {
        const answer = await confirmPublish({
          title: published ? "Republish this version?" : "Publish this version?",
          text: `“${label}” replaces what visitors see right now. It is added as a new version, so nothing in the history is lost.${app.hasDraft() ? " Your current draft is closed, but stays in the history." : ""}`,
          action: "Publish it now",
        });
        if (answer) app.change("publish", { name: item.name, note: answer.note }, `Published. The website now shows “${label}”.`);
      }, "primary");
      const buttons = row(button("Preview", () => app.view(item.name, label, true)), compare, restore, ...(item.live ? [] : [republish]));
      node.append(el("div", {}, buttons, status, compared,
        el("h3", { textContent: "What changed" }), item.changes.length ? changeList(item.changes) : hint(item.original ? "The site as it was first built." : "No details were recorded.")));
    });
    return node;
  }

  function list(kind) {
    const box = el("div", { className: "entries" });
    box.dataset.kind = kind;
    const status = statusLine();
    const more = button("Show older", () => load());
    more.hidden = true;
    let last = "";
    async function load() {
      more.disabled = true;
      try {
        const data = await api("GET", `history?kind=${kind}&before=${last}`);
        box.append(...data.items.map((item) => entry(item, kind === "published")));
        last = data.items.at(-1)?.id ?? last;
        more.hidden = !data.more;
        say(status, box.childElementCount ? "" : "Nothing yet. Every change you make from now on shows up here.");
      } catch (err) {
        say(status, err.message, true);
        more.hidden = false;
      }
      more.disabled = false;
    }
    load();
    return [box, status, row(more)];
  }

  return [
    hint("Open an entry to see it in the preview. Restoring or republishing never deletes anything from this list."),
    heading("Published versions"), ...list("published"),
    heading("Edits"), hint("Every change to the draft. Typing in one field counts as one edit."), ...list("edits"),
  ];
}
