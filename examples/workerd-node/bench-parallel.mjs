// Fixed concurrency, complete HTTP replies. Check all bytes after each timed run.
import assert from "node:assert/strict";
import { ask, withServer } from "./local.mjs";

const clients = 8;
const warmup = 8;
const samples = 32;
const modes = process.argv.includes("--pool") ? ["node", "joined", "pool"] : ["node", "llhttp", "scalar", "joined"];
const runs = modes.flatMap((mode) => (mode === "node" ? [mode] : [mode, mode + "-threads"]));
const bodies = Array.from({ length: clients }, (_, client) =>
  Array.from({ length: warmup + samples }, (_, n) =>
    Uint8Array.from({ length: 4096 }, (_, i) => (i + client * 41 + n) & 255),
  ),
);
async function batch(port, start, count) {
  const before = performance.now();
  const responses = await Promise.all(
    bodies.map(async (requests) => {
      const replies = [];
      for (let n = start; n < start + count; n++) replies.push(await ask(port, "POST", "/echo", requests[n]));
      return replies;
    }),
  );
  const elapsed = performance.now() - before;
  for (const [client, replies] of responses.entries()) {
    for (const [index, { answer }] of replies.entries()) {
      assert.equal(answer.status, 200);
      assert.equal(answer.type, "application/octet-stream");
      assert.deepEqual(answer.bytes, bodies[client][start + index]);
    }
  }
  const cold = responses.flat().filter(({ calls }) => calls === 1).length;
  return { elapsed, cold };
}

const milliseconds = Object.fromEntries(runs.map((run) => [run, []]));
const firstCalls = Object.fromEntries(runs.map((run) => [run, []]));
for (let round = 0; round < runs.length; round++) {
  for (const run of [...runs.slice(round), ...runs.slice(0, round)]) {
    const [mode, threads] = run.split("-");
    await withServer(
      mode,
      async (port) => {
        await batch(port, 0, warmup);
        const { elapsed, cold } = await batch(port, warmup, samples);
        milliseconds[run].push(elapsed);
        firstCalls[run].push(cold);
      },
      { multithreaded: !!threads },
    );
  }
}
if (process.argv.includes("--json")) {
  console.log(
    JSON.stringify({ node: process.version, clients, warmup, samples, bytes: 4096, milliseconds, firstCalls }),
  );
} else {
  console.log(`${clients} clients, ${samples} measured POSTs each, 4096 bytes, ${runs.length} rounds`);
  console.table(
    runs.map((run) => {
      const rates = milliseconds[run].map((ms) => (clients * samples * 1000) / ms).sort((a, b) => a - b);
      return {
        run,
        "median req/s": Math.round(rates[Math.floor(rates.length / 2)]),
        min: Math.round(rates[0]),
        max: Math.round(rates.at(-1)),
      };
    }),
  );
}
