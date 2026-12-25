// The JavaScript part of the Worker. `workload` is the program to run: `build.mts` puts the source itself there or
// `compiled.js` with the program as WebAssembly, so that the two Workers differ in nothing else.
import { start } from "workload";

let shared;

/** How often to run the program for one request, for the benchmark: a Worker sees no time pass while it computes. */
const repeatsOf = (request) => Number(request.headers.get("x-repeat")) || 1;

export default {
  async fetch(request) {
    const input = {
      method: request.method,
      url: request.url,
      headers: Object.fromEntries(request.headers),
      body: await request.text(),
    };
    // "fresh" gives the request an instance of its own, which nothing of another request can reach.
    const isFresh = request.headers.get("x-instance") === "fresh";
    let answer;
    for (let count = repeatsOf(request); count > 0; count--) {
      const handle = isFresh ? start() : (shared ??= start());
      answer = handle(input);
    }
    return new Response(answer.body || null, { status: answer.status, headers: answer.headers });
  },
};
