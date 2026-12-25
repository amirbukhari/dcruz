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
 * logo", "TOOLS [[name, args], …]" to call tools, and "quota"; after a tool call it repeats the results.
 */
const AI = {
  async run(model, { messages, tools }) {
    const answer = (message) => ({ choices: [{ message: { role: "assistant", ...message } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    const last = messages.at(-1);
    if (last.role === "tool") {
      const results = messages.slice(messages.findLastIndex((m) => m.tool_calls) + 1);
      return answer({ content: results.map((m) => m.content).join(" | ") });
    }
    const text = last.content;
    if (text === "quota") throw new Error("4006: you have used up your daily free allocation of 10,000 neurons");
    let calls = [];
    if (/set this as the logo/i.test(text)) calls = [["set_logo", { file: /file\d+/.exec(text)?.[0] }]];
    if (text.startsWith("TOOLS ")) calls = JSON.parse(text.slice(6));
    if (text === "what can you do") return answer({ content: tools.map((t) => t.function.name).join(" ") });
    if (!calls.length) return answer({ content: "I can only help with this website." });
    return answer({ content: null, tool_calls: calls.map(([name, args], i) => ({ id: `call${i}`, type: "function", function: { name, arguments: JSON.stringify(args) } })) });
  },
};

export default {
  fetch(request, env, ctx) {
    jwks = env.TEST_JWKS;
    return worker.fetch(request, env.REAL_AI ? env : { ...env, AI }, ctx);
  },
};
