// The Enquiries screen: every message from the contact form, whether or not it could be emailed.
import { api, button, el, hint, row, say, statusLine } from "./ui.js";

const when = (iso) => new Date(iso).toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short" });
const MAIL = {
  sent: ["Emailed", ""],
  waiting: ["Not emailed yet", "warn"],
  failed: ["Email failed", "warn"],
  spam: ["Maybe spam, not emailed", "warn"],
};

/** app: { unseen(count) } */
export function enquiriesPanel(app) {
  function entry(item) {
    const fresh = el("span", { className: "badge", textContent: "New" });
    const state = el("span", {});
    const showState = () => {
      [state.textContent, state.className] = [MAIL[item.mail][0], `badge ${MAIL[item.mail][1] || "quiet"}`];
    };
    showState();
    const node = el("details", { className: "item entry" }, el("summary", {},
      el("span", { className: "entry-title", textContent: item.name }), !item.seen && fresh, state,
      el("span", { className: "entry-meta", textContent: `${when(item.created_at)} · ${item.email}` })));
    node.dataset.enquiry = item.id;
    node.addEventListener("toggle", () => {
      if (!node.open || node.childElementCount > 1) return;
      const status = statusLine();
      const resend = button(item.mail === "spam" ? "Not spam, email it" : "Email it again", async () => {
        resend.disabled = true;
        say(status, "Sending…");
        try {
          await api("POST", "enquiries/send", JSON.stringify({ id: item.id }));
          item.mail = "sent";
          resend.hidden = true;
          say(status, "Emailed.");
        } catch (err) {
          if (item.mail === "waiting") item.mail = "failed";
          say(status, err.message, true);
        }
        showState();
        resend.disabled = false;
      });
      resend.hidden = item.mail === "sent";
      const reply = el("a", { className: "button", textContent: "Reply by email", href: `mailto:${encodeURIComponent(item.email)}?subject=${encodeURIComponent("Your enquiry to D’Cruz Guitars")}` });
      node.append(el("div", {}, el("p", { className: "enquiry-text", textContent: item.message }),
        item.mail === "failed" && item.mail_info && hint(`Why the email failed: ${item.mail_info}`), row(reply, resend), status));
      if (item.seen) return;
      api("POST", "enquiries/seen", JSON.stringify({ id: item.id })).then(({ unseen }) => {
        item.seen = 1;
        fresh.remove();
        app.unseen(unseen);
      }).catch(() => {}); // it just stays marked as new
    });
    return node;
  }

  const box = el("div", { className: "entries" });
  const status = statusLine();
  const more = button("Show older", () => load());
  more.hidden = true;
  let last = "";
  async function load() {
    more.disabled = true;
    try {
      const data = await api("GET", `enquiries?before=${last}`);
      box.append(...data.items.map(entry));
      last = data.items.at(-1)?.id ?? last;
      more.hidden = !data.more;
      app.unseen(data.unseen);
      say(status, box.childElementCount ? "" : "No messages yet. They show up here as soon as someone uses the contact form.");
    } catch (err) {
      say(status, err.message, true);
      more.hidden = false;
    }
    more.disabled = false;
  }
  load();
  return [hint("Messages from the contact form. Each one is saved here first, then emailed, so nothing gets lost."), box, status, row(more)];
}
