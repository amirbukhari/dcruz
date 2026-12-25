// The Assistant screen: a chat that edits the draft. Dropped pictures are uploaded the same
// way as in the forms; the chat only sends their names along (src/assistant.js does the work).
import { button, camera, changeList, el, phone, say, statusLine } from "./ui.js";

const IDEAS = ["Change the headline to …", "Make the gold a bit brighter", "Add a page about repairs"];

/** app: { upload(file), send(messages, files, onProgress) → { reply, changes, retry }, preview() } */
export function assistantPanel(app) {
  let messages = [];
  let files = []; // everything dropped in this chat, in order: file1, file2, …
  let pending = 0; // files not mentioned in a message yet
  let working = false;

  const log = el("div", { className: "chat", tabIndex: 0 });
  log.setAttribute("role", "log");
  log.setAttribute("aria-label", "Conversation");
  const chips = el("ul", { className: "chips" });
  const status = statusLine();
  const input = el("textarea", { rows: 1, placeholder: "Ask for a change…" });
  input.setAttribute("aria-label", "Message");
  input.enterKeyHint = "send";
  const picker = el("input", { type: "file", multiple: true, accept: "image/jpeg,image/png,image/webp" + (phone.matches ? "" : ",.woff2"), hidden: true });
  const sendButton = button("Send", () => send(), "primary");
  // Keeps the keyboard up, so the button does not move away under the finger.
  sendButton.addEventListener("mousedown", (event) => event.preventDefault());
  const attach = button("+", () => picker.click(), "attach");
  attach.setAttribute("aria-label", "Attach a file");
  attach.title = "Attach a picture, or drop one anywhere";
  const fresh = button("New chat", reset, "quiet");
  const pick = (from) => { add([...from.files]); from.value = ""; };
  picker.addEventListener("change", () => pick(picker));
  const photo = camera(pick);
  /** Back to typing. Not on a phone, where it would throw the keyboard over the answer. */
  const ready = () => { if (!phone.matches) input.focus({ preventScroll: true }); };
  input.addEventListener("input", grow);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(); }
  });

  /** The box is one line and grows with the text. */
  function grow() {
    input.style.height = "auto";
    if (input.scrollHeight) input.style.height = Math.min(input.scrollHeight + 2, 160) + "px";
  }
  function lock(on) {
    working = on;
    sendButton.disabled = attach.disabled = fresh.disabled = on;
  }
  function bubble(who, ...parts) {
    const node = el("div", { className: `bubble ${who}` }, ...parts);
    log.append(node);
    log.scrollTop = log.scrollHeight;
    return node;
  }
  const words = (textContent) => el("p", { textContent });
  const thumb = (file) => (file.photo.width ? el("img", { src: "/admin" + file.photo.src, alt: file.name }) : null);
  function drawChips() {
    chips.replaceChildren(...files.slice(files.length - pending).map((file) => el("li", {}, thumb(file), el("span", { textContent: file.name }),
      button("Remove", () => { if (working) return; files = files.filter((f) => f !== file); pending--; drawChips(); }))));
  }
  function greet() {
    bubble("them", words("Hi! Tell me what to change on the site, in your own words. You can add pictures too. You’ll see it in the preview, and nothing goes live until you press Publish."),
      el("div", { className: "ideas" }, ...IDEAS.map((idea) => button(idea, () => { input.value = idea.replace("…", ""); grow(); input.focus(); }))));
  }
  function reset() {
    messages = []; files = []; pending = 0;
    drawChips();
    log.replaceChildren();
    say(status, "");
    greet();
    ready();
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
      say(status, "");
    } catch (err) {
      say(status, err.message, true);
    }
    lock(false);
    ready();
  }

  function send() {
    const text = input.value.trim();
    if (working || !(text || pending)) { input.focus(); return; }
    const sent = files.slice(files.length - pending);
    const names = sent.map((file) => `file${files.indexOf(file) + 1}`);
    messages.push({ role: "user", content: text + (names.length ? `\n(Dropped with this message: ${names.join(", ")})` : "") });
    bubble("me", text && words(text), ...sent.map(thumb));
    input.value = "";
    grow();
    pending = 0;
    drawChips();
    answer();
  }

  async function answer() {
    lock(true);
    say(status, "");
    const doing = el("span", { className: "sr-only", textContent: "Working on it" });
    const typing = bubble("them typing", el("span", { className: "dots" }, el("i"), el("i"), el("i")), doing);
    const changed = (changes) => [el("p", { className: "hint", textContent: "Changed in the draft:" }), changeList(changes, 12)];
    const again = () => button("Try again", (event) => { if (working) return; event.target.closest(".bubble").remove(); answer(); });
    try {
      const { reply, changes, retry } = await app.send(messages, files, (soFar) => {
        typing.replaceChildren(...changed(soFar), el("span", { className: "dots" }, el("i"), el("i"), el("i")), doing);
        log.scrollTop = log.scrollHeight;
      });
      typing.remove();
      if (!retry) messages.push({ role: "assistant", content: reply, changes });
      bubble("them", words(reply), ...(changes.length ? [...changed(changes), button("See it in the preview", app.preview, "narrow")] : []), retry && again());
    } catch (err) {
      typing.remove();
      bubble("them problem", words(err.message), again());
    }
    lock(false);
    if (log.isConnected) ready();
  }

  greet();
  const nodes = [
    log,
    el("div", { className: "dropzone" }, chips, el("div", { className: "composer" }, attach, input, sendButton), picker,
      el("div", { className: "composer-foot" }, el("p", { className: "hint", textContent: "Enter sends, Shift+Enter starts a new line." }), photo, fresh), status),
  ];
  return { nodes, add, focus: () => { log.scrollTop = log.scrollHeight; grow(); ready(); }, toEnd: () => { log.scrollTop = log.scrollHeight; } };
}
