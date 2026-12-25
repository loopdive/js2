// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9296) TypeScript's own compiler on the Prepared standalone path, compared with Node, one stage at a time.
 *
 *   ulimit -s $(ulimit -Hs)
 *   node --max-old-space-size=13800 --stack-size=60000 --import tsx scripts/typescript-compiler/run.mts STAGE [--called-only]
 *
 * STAGE is scanner, parser, binder or checker. `--called-only` leaves out the functions the inputs never call in Node.
 * A stage takes 2 to 15 minutes and up to 13 GB: run it alone. It exits with 1 when an answer differs from Node's.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { typedEntryProgram } from "../../src/benchmarks/prepared-compile.ts";
import { compileMulti, requiredPreparedUnsupportedCode } from "../../src/test262/test262-prepared-entry.ts";
import { type Driver, driverText, runInNode, type Stage, STAGES, stageProgram, withoutUncalled } from "./program.mts";

const OUT = join(resolve(dirname(fileURLToPath(import.meta.url)), "../.."), ".tmp/typescript-compiler");
const EXPORTS = [
  { name: "inputs", arity: 0 },
  { name: "prepare", arity: 1 },
  { name: "at", arity: 1 },
];

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { "called-only": { type: "boolean", default: false } },
});
const stage = positionals[0] as Stage;
if (!(stage in STAGES)) throw new Error(`name a stage: ${Object.keys(STAGES).join(", ")}`);

const whole = stageProgram(stage);
mkdirSync(OUT, { recursive: true });
const path = join(OUT, `${stage}.mjs`);
writeFileSync(path, whole);
const { texts, calledEnds } = await runInNode(path);
const source = values["called-only"] ? withoutUncalled(whole, calledEnds) : whole;
console.log(`${stage}: ${source.split("\n").length} lines, ${texts.length} inputs`);

const program = typedEntryProgram(source, EXPORTS, "typescript.mjs");
const started = performance.now();
const compiled = await compileMulti({ ...program.files }, program.entry, {
  allowJs: true,
  target: "standalone",
  unsupportedCode: "throw",
  emitNames: true,
  wholeProgram: { kind: "prepared-program-required", version: 1 },
});
const seconds = Math.round((performance.now() - started) / 1000);
const gigabytes = (process.resourceUsage().maxRSS / 2 ** 20).toFixed(1);
if (!compiled.success) throw new Error(compiled.errors.find(({ severity }) => severity === "error")?.message);
writeFileSync(join(OUT, `${stage}.wasm`), compiled.binary);
console.log(`compiled in ${seconds} s, ${gigabytes} GB, ${compiled.binary.length} bytes`);
for (const code of requiredPreparedUnsupportedCode(compiled) ?? []) {
  if (code.kind === "code") console.log(`throws when called: ${code.function}, line ${code.line}: ${code.reason}`);
}

const { exports } = new WebAssembly.Instance(new WebAssembly.Module(compiled.binary as BufferSource));
(exports.__module_init as (() => void) | undefined)?.();
texts.forEach((expected, index) => {
  let answer: string;
  try {
    answer = driverText(exports as Driver, index);
  } catch (error) {
    answer = `stopped: ${(error as Error).stack ?? error}`;
  }
  if (answer === expected) return console.log(`input ${index}: same as Node, ${expected.length} characters`);
  process.exitCode = 1;
  let at = 0;
  while (answer[at] === expected[at]) at++;
  const part = (text: string): string => JSON.stringify(text.slice(Math.max(0, at - 80), at + 400));
  console.log(`input ${index}: differs at ${at}\n  Node: ${part(expected)}\n  js2:  ${part(answer)}`);
});
