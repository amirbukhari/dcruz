// Test entry point: the real Worker, with Google's public keys swapped for a local test key.
// Never deployed (wrangler.jsonc points at src/worker.js).
import worker from "../src/worker.js";

const realFetch = globalThis.fetch;
let jwks = "";
globalThis.fetch = (input, init) =>
  String(input) === "https://www.googleapis.com/oauth2/v3/certs"
    ? Promise.resolve(new Response(jwks, { headers: { "Cache-Control": "max-age=60" } }))
    : realFetch(input, init);

export default {
  fetch(request, env, ctx) {
    jwks = env.TEST_JWKS;
    return worker.fetch(request, env, ctx);
  },
};
