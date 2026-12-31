// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9322) Child process: time several builds of one program in turns, so that a slow phase of the machine hits them
// all, and print the fastest run of each in milliseconds as a JSON array.
//
//   node time.mjs <program> <a.wasm> [<b.wasm>]
import { readFileSync } from "node:fs";

import { programNamed } from "./programs.mjs";

/**
 * One timed call lasts at least this long. The fastest call counts, so each has to contain several garbage collections:
 * of 40 ms calls the fastest is one that happened to contain none (one takes 25 ms in Splay, #9914).
 */
const CALL_MS = 200;
const SAMPLES = 6;

const [name, ...builds] = process.argv.slice(2);
const { prepare, minRuns } = programNamed(name);
const calls = builds.map((path) =>
  prepare(new WebAssembly.Instance(new WebAssembly.Module(readFileSync(path))).exports),
);

let runs = minRuns;
const msPerCall = (call) => {
  const start = performance.now();
  call(runs);
  return performance.now() - start;
};

// Growing the number of runs is also the warm-up in which V8 replaces its first, slow machine code.
for (;;) {
  const fastest = Math.min(...calls.map(msPerCall), ...calls.map(msPerCall));
  if (fastest >= CALL_MS) break;
  runs = Math.ceil(runs * Math.min(8, Math.max(1.3, CALL_MS / fastest)));
}

const best = calls.map(() => Infinity);
for (let sample = 0; sample < SAMPLES; sample++) {
  for (let turn = 0; turn < calls.length; turn++) {
    const build = (sample + turn) % calls.length;
    best[build] = Math.min(best[build], msPerCall(calls[build]) / runs);
  }
}
console.log(JSON.stringify(best));
