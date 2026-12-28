// End-to-end local HTTP latency. Every timed reply is checked outside the timer.
import assert from "node:assert/strict";
import { ask, checkCalls, modes, withServer } from "./local.mjs";

const servers = ["node", ...modes];
const rounds = servers.length;
const warmup = 25;
const samples = 50;
const cases = [
  ["GET", "/"],
  ...[4096, 65536].map((length) => ["POST", "/echo", Uint8Array.from({ length }, (_, index) => index % 256)]),
];

async function measure(mode, port, expected, times) {
  let index = 0;
  // Exercise every payload before sampling. Rotate the first payload too, so
  // GET is not the only case to pay for a still warming Wasm engine.
  for (let n = 0; n < warmup + samples; n++) {
    for (let step = 0; step < cases.length; step++) {
      const i = (n + step) % cases.length;
      const args = cases[i];
      const start = performance.now();
      const { answer, calls } = await ask(port, ...args);
      const elapsed = performance.now() - start;
      index++;
      assert.deepEqual(answer, expected[i], `${mode} request ${index}`);
      checkCalls(mode, calls, index);
      if (n >= warmup) times[i].push(elapsed);
    }
  }
}

const times = new Map(servers.map((mode) => [mode, cases.map(() => [])]));
const expected = await withServer("node", async (port) => {
  const replies = [];
  for (const args of cases) {
    const { answer } = await ask(port, ...args);
    assert.equal(answer.status, 200);
    if (args[2]) assert.deepEqual(answer.bytes, args[2]);
    replies.push(answer);
  }
  return replies;
});
for (let round = 0; round < rounds; round++) {
  for (const mode of [...servers.slice(round), ...servers.slice(0, round)]) {
    await withServer(mode, (port) => measure(mode, port, expected, times.get(mode)));
  }
}

if (process.argv.includes("--json")) {
  console.log(
    JSON.stringify({
      node: process.version,
      rounds,
      warmup,
      samples,
      cases: cases.map(([method, path, body]) => [method, path, body?.length ?? 0]),
      milliseconds: Object.fromEntries(times),
    }),
  );
} else {
  console.log(`Node ${process.version} client, ${rounds} rounds, ${warmup} warmups per case and round`);
  console.table(
    servers.flatMap((mode) =>
      times.get(mode).map((values, i) => {
        assert.equal(values.length, rounds * samples);
        values.sort((a, b) => a - b);
        const percentile = (p) => values[Math.ceil(p * values.length) - 1].toFixed(3);
        return {
          mode,
          request: cases[i].slice(0, 2).join(" "),
          bytes: cases[i][2]?.length ?? 0,
          n: values.length,
          "p50 ms": percentile(0.5),
          "p95 ms": percentile(0.95),
        };
      }),
    ),
  );
}
