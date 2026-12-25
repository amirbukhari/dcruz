// Test entry point: the real Worker, with Google's public keys swapped for a local test key.
// Never deployed (wrangler.jsonc points at src/worker.js).
import worker from "../src/worker.js";

const realFetch = globalThis.fetch;
let jwks = "";
globalThis.fetch = (input, init) =>
  String(input) === "https://www.googleapis.com/oauth2/v3/certs"
    ? Promise.resolve(new Response(jwks, { headers: { "Cache-Control": "max-age=60" } }))
    : realFetch(input, init);

/**
 * Stands in for the model, in the shape Workers AI answers with. It understands "set this as the
 * logo", "TOOLS [[name, args], …]" to call tools, and a few fixed phrases below; after a tool call it repeats the results.
 */
const AI = {
  async run(model, { messages, tools, tool_choice }, options) {
    if (options?.gateway?.id !== "dcruzguitars-assistant") throw new Error("called around the gateway");
    const answer = (message) => ({ choices: [{ message: { role: "assistant", ...message } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    const use = (name, args) => answer({ content: null, tool_calls: [{ id: "c" + messages.length, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
    const last = messages.at(-1);
    const asked = messages.findLast((m) => m.role === "user" && !m.content.startsWith("(From the editor")).content;
    const steps = messages.filter((m) => m.role === "tool").length;
    if (asked === "20 steps") return steps === 20 ? answer({ content: "done after 20" }) : use("set_contact", { location: `Town ${steps}` });
    if (asked === "go in circles") return tool_choice === "none" ? answer({ content: "" }) : use("read", { what: "section", page: "home", section: "nowhere" });
    if (asked === "only claim it") return answer({ content: last.content.startsWith("(From the editor") ? "Which headline do you mean?" : "The headline has been updated." });
    if (asked === "break halfway") { if (steps) throw new Error("model unavailable"); return use("set_contact", { location: "Halfway" }); }
    if (asked === "over budget" || (asked === "over budget halfway" && steps)) {
      if (!model.includes("deepseek")) throw new Error("the backup model should not be asked");
      throw Object.assign(new Error(steps ? "Spending limit exceeded" : "2045: Spend limit exceeded: $100 per month"), { name: "AiGatewayError" });
    }
    if (asked === "over budget halfway") return use("set_contact", { location: "Before the cap" });
    if (asked === "first model is down" && model.includes("deepseek")) throw new Error("model unavailable");
    if (/instead of ready to play/.test(asked)) {
      await new Promise((done) => setTimeout(done, 600)); // long enough to see that it is working
      return steps ? answer({ content: "The headline now reads “Custom electrics, *ready to JAM*.”" }) : use("find_replace", { find: "ready to play", replace: "ready to JAM" });
    }
    if (last.role === "tool") {
      const results = messages.slice(messages.findLastIndex((m) => m.tool_calls) + 1);
      return answer({ content: results.map((m) => m.content).join(" | ") });
    }
    const text = last.content;
    if (text === "fail") throw new Error("model unavailable");
    if (text === "how long is this chat") return answer({ content: `${messages.length - 1} messages, first ${messages[1].content.length}` });
    let calls = [];
    if (/set this as the logo/i.test(text)) calls = [["set_logo", { file: /file\d+/.exec(text)?.[0] }]];
    if (text.startsWith("TOOLS ")) calls = JSON.parse(text.slice(6));
    if (text === "what can you do") return answer({ content: tools.map((t) => t.function.name).join(" ") });
    if (!calls.length) return answer({ content: "I can only help with this website." });
    return answer({ content: null, tool_calls: calls.map(([name, args], i) => ({ id: `call${i}`, type: "function", function: { name, arguments: JSON.stringify(args) } })) });
  },
};

/** Keeps what was sent, after passing it to wrangler's own local stand-in, which checks the message. */
const sent = [];
const mailer = (env) => ({
  async send(message) {
    if (message.text.startsWith("mail is down") && !sent.some((m) => m.failed)) {
      sent.push({ failed: true });
      throw Object.assign(new Error("destination address is not a verified address"), { code: "E_RECIPIENT_NOT_ALLOWED" });
    }
    const result = await env.EMAIL.send(message);
    sent.push(message);
    return result;
  },
});

export default {
  fetch(request, env, ctx) {
    jwks = env.TEST_JWKS;
    if (new URL(request.url).pathname === "/__sent") return Response.json(sent);
    env = { ...env, EMAIL: mailer(env) };
    return worker.fetch(request, env.REAL_AI ? env : { ...env, AI }, ctx);
  },
};
