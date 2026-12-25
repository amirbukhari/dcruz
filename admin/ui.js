// Small DOM builders and the API call, shared by the editor's modules.
export const $ = (id) => document.getElementById(id);

export async function api(method, path, body, type) {
  const headers = { "X-Dcruz-Admin": "1" };
  if (body) headers["Content-Type"] = type || "application/json";
  let response;
  try {
    response = await fetch("/admin/api/" + path, { method, headers, body });
  } catch {
    throw new Error("Could not reach the site. Check your connection and try again.");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || "Something went wrong. Please try again.");
    error.status = response.status;
    throw error;
  }
  return data;
}

/** Posts and hands over each line of the answer as it arrives. Returns the last one. */
export async function stream(path, body, onEvent) {
  let response;
  const lost = () => new Error("The connection was lost. Check your internet connection, then try again.");
  try {
    response = await fetch("/admin/api/" + path, { method: "POST", headers: { "X-Dcruz-Admin": "1", "Content-Type": "application/json" }, body });
  } catch {
    throw lost();
  }
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({}));
    throw Object.assign(new Error(error || "The site did not answer. Please try again."), { status: response.status });
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = "", last = null;
  for (;;) {
    const { done, value } = await reader.read().catch(() => { throw lost(); });
    if (done) break;
    text += value;
    const lines = text.split("\n");
    text = lines.pop();
    for (const line of lines) {
      last = JSON.parse(line);
      if (last.error) throw new Error(last.error);
      onEvent(last);
    }
  }
  if (!last?.reply) throw lost();
  return last;
}

export function say(target, message, isError) {
  const node = typeof target === "string" ? $(target) : target;
  node.textContent = message;
  node.classList.toggle("error", Boolean(isError));
}

export function el(tag, props, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
}
let nextId = 0;
export function labelled(label, input, hintText) {
  input.id = "f" + nextId++;
  const note = hintText && el("p", { className: "hint", id: input.id + "h", textContent: hintText });
  if (note) input.setAttribute("aria-describedby", note.id);
  return el("div", { className: "field" }, el("label", { htmlFor: input.id, textContent: label }), input, note);
}
export function button(label, onClick, className = "") {
  const node = el("button", { type: "button", textContent: label, className });
  node.addEventListener("click", onClick);
  return node;
}
export function select(options, value, onChange) {
  const input = el("select", {}, ...options.map(([v, label]) => el("option", { value: v, textContent: label })));
  input.value = value;
  input.addEventListener("change", () => onChange(input.value));
  return input;
}
/** Below this the editor is one column with a menu. The same width is used in admin.css. */
export const phone = matchMedia("(max-width: 999px)");
/** “Take a photo”, only shown on phones and tablets. `onPick(input)` gets the input that holds the picture. */
export function camera(onPick) {
  const input = el("input", { type: "file", accept: "image/*", hidden: true });
  input.setAttribute("capture", "environment");
  input.addEventListener("change", () => onPick(input));
  return el("span", { className: "camera" }, input, button("Take a photo", () => input.click()));
}
export const hint = (textContent) => el("p", { className: "hint", textContent });
export const heading = (textContent) => el("h2", { textContent });
export const row = (...children) => el("div", { className: "row" }, ...children);
export function statusLine() {
  const status = el("p", { className: "message" });
  status.setAttribute("role", "status");
  return status;
}

/** Asks before something that visitors will see. Resolves to { note }, or null if cancelled. */
export function confirmPublish({ title, text, changes, action }) {
  return new Promise((resolve) => {
    const note = el("input", { type: "text", maxLength: 200 });
    const dialog = el("dialog", {});
    const close = (result) => { dialog.close(); dialog.remove(); resolve(result); };
    dialog.append(
      el("h2", { textContent: title, id: "dialogTitle", ...(phone.matches && { tabIndex: -1, autofocus: true }) }), el("p", { textContent: text }),
      ...(changes ? [changes] : []),
      labelled("Note for the history (optional)", note, "For example “Christmas prices”. Only shown in this editor."),
      row(button(action, () => close({ note: note.value }), "primary"), button("Cancel", () => close(null))),
    );
    dialog.setAttribute("aria-labelledby", "dialogTitle");
    dialog.addEventListener("cancel", (event) => { event.preventDefault(); close(null); });
    document.body.append(dialog);
    dialog.showModal();
  });
}

const WORDS = { changed: "changed", added: "added", removed: "removed", moved: "moved", more: "" };
/** The change list from the server (src/history.js) as a list. */
export function changeList(changes, limit = 60) {
  const extra = changes.length - limit;
  return el("ul", { className: "changes" }, ...changes.slice(0, limit).map((c) => {
    const values = c.before !== undefined || c.after !== undefined;
    return el("li", {}, el("strong", { textContent: c.label }), ` ${WORDS[c.what]}`,
      values && el("span", { className: "values" },
        c.before ? el("del", { textContent: c.before }) : "", c.before && c.after ? " → " : "", c.after ? el("ins", { textContent: c.after }) : ""));
  }), extra > 0 && el("li", { textContent: `and ${extra} more` }));
}
