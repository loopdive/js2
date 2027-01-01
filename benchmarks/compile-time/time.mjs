// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10787) Child process: compile every program once with each of two compilers, one directly after the other, so that
// a slow phase of the machine hits both. Prints the CPU milliseconds as JSON: one `[base, head]` per program, or null
// where a compiler refuses it.
//
//   node --expose-gc time.mjs <programs.json> <base.mjs> <head.mjs> <turn>
//
// `turn` varies between the processes which compiler is loaded first and which one starts: both have an effect of a few
// percent for the whole life of a process.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const [programsPath, base, head, turn] = process.argv.slice(2);
const paths = [base, head];
const inOrder = (swapped) => (swapped ? [1, 0] : [0, 1]);

const compilers = [];
for (const build of inOrder(turn & 2)) {
  compilers[build] = await import(pathToFileURL(paths[build]).href);
  // As in the queue's test262 run, where one file in 400 has them.
  compilers[build].setPreparedValidation(false);
}

async function cpuTime(compiler, { source, options }) {
  globalThis.gc();
  const start = process.cpuUsage();
  const { success } = await compiler.compile(source, options);
  const { user, system } = process.cpuUsage(start);
  return success ? (user + system) / 1000 : undefined;
}

const rows = [];
for (const [index, program] of JSON.parse(readFileSync(programsPath, "utf8")).entries()) {
  const times = [];
  for (const build of inOrder((index + Number(turn)) & 1))
    times[build] = await cpuTime(compilers[build], program).catch(() => undefined);
  rows.push(times.includes(undefined) ? null : times);
}
console.log(JSON.stringify(rows));
