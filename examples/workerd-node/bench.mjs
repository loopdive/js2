// End-to-end local HTTP latency. Every timed reply is checked outside the timer.
import assert from "node:assert/strict";
import { ask, checkCalls, modes, withNode, withWorker } from "./local.mjs";

const rounds = modes.length;
const warmup = 10;
const samples = 50;
const cases = [
  ["GET", "/"],
  ["POST", "/echo", Uint8Array.from({ length: 4096 }, (_, index) => index % 256)],
];

async function measure(mode, port, expected, times) {
  let index = 0;
  for (const [i, args] of cases.entries()) {
    for (let n = -warmup; n < samples; n++) {
      const start = performance.now();
      const { answer, calls } = await ask(port, ...args);
      const elapsed = performance.now() - start;
      index++;
      assert.deepEqual(answer, expected[i], `${mode} request ${index}`);
      checkCalls(mode, calls, index);
      if (n >= 0) times[i].push(elapsed);
    }
  }
}

const times = new Map(modes.map((mode) => [mode, cases.map(() => [])]));
await withNode(async (local) => {
  const expected = await Promise.all(cases.map(async (args) => (await ask(local, ...args)).answer));
  for (let round = 0; round < rounds; round++) {
    // Rotate the order so one mode does not always run first.
    for (const mode of [...modes.slice(round), ...modes.slice(0, round)]) {
      await withWorker(mode, (port) => measure(mode, port, expected, times.get(mode)));
    }
  }
});

console.log(`Node ${process.version} client, ${rounds} rounds, ${warmup} warmups per case and round`);
console.table(
  modes.flatMap((mode) =>
    times.get(mode).map((values, i) => {
      assert.equal(values.length, rounds * samples);
      values.sort((a, b) => a - b);
      const percentile = (p) => values[Math.ceil(p * values.length) - 1].toFixed(3);
      return {
        mode,
        request: cases[i].slice(0, 2).join(" "),
        n: values.length,
        "p50 ms": percentile(0.5),
        "p95 ms": percentile(0.95),
      };
    }),
  ),
);
