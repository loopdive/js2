// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * One fresh Node.js process of scripts/generate-acorn-benchmark.mjs; the Wasmtime counterpart is
 * benchmarks/wasmtime-cold-host/src/bin/acorn.rs and prints the same fields.
 *   node acorn-bench-child.mjs <acorn script | module.wasm> <source.js> <warmup> <measured> [UTF-16 bridge JSON]
 */
import { readFileSync } from "node:fs";
import { loadRuntimeInput, loadUtf16 } from "../tests/dogfood/acorn-runtime-input.mjs";
import { KINDS, timed } from "../benchmarks/cold/steps.mjs";
import { PARSE_OPTIONS } from "./lib/acorn-benchmark.mjs";

const [parser, sourceFile, warmup, measured, direct] = process.argv.slice(2);
const bridge = direct && JSON.parse(direct);
const source = readFileSync(sourceFile, "utf8");

const isModule = parser.endsWith(".wasm");
const kind = KINDS[isModule ? "wasm" : "js"];

/** Each invocation includes the transfer of the current text. */
function parserOf(exports) {
  if (!isModule) return (text) => exports.parse(text, PARSE_OPTIONS).body.length;
  if (!bridge && typeof exports.appendSourceBlock64 !== "function") throw new Error("missing 64-unit text export");
  const load = bridge ? loadUtf16 : loadRuntimeInput;
  return (text) => {
    load(exports, text, bridge);
    return exports.parseSource();
  };
}

// As in Wasmtime, which maps the file it runs, opening the file is a part of loading it.
const [program, startup] = timed(() => kind.load(readFileSync(parser, isModule ? undefined : "utf8")));
const [parse, init] = timed(() => parserOf(kind.start(program)));
const [statements, cold] = timed(() => parse(source));

function check(result) {
  if (result !== statements) throw new Error("statement count changed between parses");
}
for (let i = 0; i < Number(warmup); i++) check(parse(source));
const warmMs = Array.from({ length: Number(measured) }, () => {
  const before = performance.now();
  const result = parse(source);
  const elapsed = performance.now() - before;
  check(result);
  return elapsed;
});
// Exercise replacement on the same instance after timing. This process
// checks only the input path of the Node lane that invoked it.
if (warmMs.length && isModule) {
  if (parse('export const example = "😀";') !== 1 || parse("") !== 0) throw new Error("wrong replacement input");
  check(parse(source));
}
console.log(JSON.stringify({ steps: { startup, init, cold }, warmMs, statements }));
