// The Assistant screen: a chat that edits the draft. Dropped pictures are uploaded the same
// way as in the forms; the chat only sends their names along (src/assistant.js does the work).
import { button, changeList, el, hint, labelled, row, say, statusLine } from "./ui.js";

/** app: { upload(file), send(messages, files) → { reply, changes }, canStart() } */
export function assistantPanel(app) {
  let messages = [];
  let files = []; // everything dropped in this chat, in order: file1, file2, …
  let pending = 0; // files not mentioned in a message yet
  let working = false;

  const log = el("div", { className: "chat" });
  log.setAttribute("role", "log");
  log.setAttribute("aria-label", "Conversation");
  const chips = el("ul", { className: "chips" });
  const status = statusLine();
  const input = el("textarea", { rows: 3, maxLength: 4000, placeholder: "e.g. Set this as the logo" });
  const picker = el("input", { type: "file", multiple: true, accept: "image/jpeg,image/png,image/webp,.woff2", hidden: true });
  const sendButton = button("Send", () => send(), "primary");
  const attach = button("Attach a file", () => picker.click());
  picker.addEventListener("change", () => { add([...picker.files]); picker.value = ""; });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(); }
  });

  function lock(on) {
    working = on;
    sendButton.disabled = attach.disabled = on;
  }
  function bubble(who, text, ...extra) {
    log.append(el("div", { className: `bubble ${who}` }, el("p", { textContent: text }), ...extra));
    log.lastElementChild.scrollIntoView({ block: "nearest" });
  }
  const thumb = (file) => (file.photo.width ? el("img", { src: "/admin" + file.photo.src, alt: "" }) : null);
  function drawChips() {
    chips.replaceChildren(...files.slice(files.length - pending).map((file) => el("li", {}, thumb(file), el("span", { textContent: file.name }),
      button("Remove", () => { files = files.filter((f) => f !== file); pending--; drawChips(); }))));
  }

  async function add(list) {
    if (working || !list.length) return;
    lock(true);
    say(status, "Uploading…");
    try {
      for (const file of list) {
        files.push({ name: file.name, photo: await app.upload(file) });
        pending++;
        drawChips();
      }
      say(status, "Attached. Now say what to do with it.");
    } catch (err) {
      say(status, err.message, true);
    }
    lock(false);
    input.focus();
  }

  async function send() {
    const text = input.value.trim();
    if (working) return;
    if (!text) { say(status, "Write what you would like to change first.", true); return; }
    lock(true);
    const sent = files.slice(files.length - pending);
    const names = sent.map((file) => `file${files.indexOf(file) + 1}`);
    messages.push({ role: "user", content: text + (names.length ? `\n(Dropped with this message: ${names.join(", ")})` : "") });
    bubble("me", text, ...sent.map(thumb));
    input.value = "";
    const before = pending;
    pending = 0;
    drawChips();
    say(status, "Working on it…");
    try {
      const { reply, changes } = await app.send(messages, files);
      messages.push({ role: "assistant", content: reply });
      bubble("them", reply, ...(changes.length ? [el("p", { className: "hint", textContent: "Changed in the draft:" }), changeList(changes, 12)] : []));
      say(status, "");
    } catch (err) {
      messages.pop();
      log.lastElementChild.remove();
      input.value = text;
      pending = before;
      drawChips();
      say(status, err.message, true);
    }
    lock(false);
    input.focus();
  }

  const nodes = [
    hint("Say what you want changed, and drop in pictures if you need them. The Assistant only changes your draft: check the preview, then publish. Every change is in the History, where you can go back."),
    log,
    el("div", { className: "dropzone" }, chips, labelled("Message", input), row(sendButton, attach, picker,
      button("New chat", () => { if (working) return; messages = []; files = []; pending = 0; drawChips(); log.replaceChildren(); say(status, ""); })),
    status, hint("You can drop JPEG, PNG or WebP pictures anywhere on this page.")),
  ];
  return { nodes, add, focus: () => input.focus() };
}
