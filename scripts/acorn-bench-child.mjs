// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * One fresh Node.js process of scripts/generate-acorn-benchmark.mjs; the Wasmtime counterpart is
 * benchmarks/wasmtime-cold-host/src/bin/acorn.rs and prints the same fields.
 *   node acorn-bench-child.mjs <acorn.mjs | module.wasm> <source.js> <warmup> <measured>
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { loadRuntimeInput } from "../tests/dogfood/acorn-runtime-input.mjs";
import { PARSE_OPTIONS } from "./lib/acorn-benchmark.mjs";

const [parser, sourceFile, warmup, measured] = process.argv.slice(2);
const source = readFileSync(sourceFile, "utf8");

/** Loads the parser and answers a function that parses `source` and counts its top-level statements. */
async function loadParser() {
  if (!parser.endsWith(".wasm")) {
    const { parse } = await import(pathToFileURL(parser).href);
    return () => parse(source, PARSE_OPTIONS).body.length;
  }
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(parser)));
  return () => {
    loadRuntimeInput(exports, source);
    return exports.parseSource();
  };
}

const start = performance.now();
const parse = await loadParser();
const loadMs = performance.now() - start;
const statements = parse();
const coldMs = performance.now() - start;

for (let i = 0; i < Number(warmup); i++) parse();
const warmMs = Array.from({ length: Number(measured) }, () => {
  const before = performance.now();
  parse();
  return performance.now() - before;
});
console.log(JSON.stringify({ loadMs, coldMs, warmMs, statements }));
