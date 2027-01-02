// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Builds the module for linear memory named first as a program for this machine, and runs its tests. The result goes to
// the file named second. Without clang's optimizer: that takes seconds instead of minutes, and no test measures speed.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import binaryen from "binaryen";

import { buildExecutable } from "../../../src/native/build-executable.ts";
import { EMBEDDER_WAKE } from "../../../src/shared/contracts/host-time.ts";

const ENTRIES = [
  "takeWake",
  "__module_init",
  "__js2b_resume",
  "upstreamStandaloneCount",
  "upstreamStandaloneStart",
  "upstreamStandaloneOutcome",
  "upstreamStandaloneSelectText",
  "upstreamStandaloneTextCharCode",
];
/** For one run of the executable, which may end early at a test and then starts again behind it. */
const RUN_LIMIT_MS = 300_000;

/**
 * A native program has no host to ask for a timer. Here the module keeps the request in a variable, which
 * `executable.c` takes each time the module returns.
 */
function withWakeVariable(binary) {
  const { f64, none, Features } = binaryen;
  const module = binaryen.readBinary(binary);
  module.setFeatures(Features.All & ~(Features.CompactImports ?? 0));
  const functions = Array.from({ length: module.getNumFunctions() }, (_, index) =>
    binaryen.getFunctionInfo(module.getFunctionByIndex(index)),
  );
  const wake = functions.find(({ module: from, base }) => from === EMBEDDER_WAKE.module && base === EMBEDDER_WAKE.name);
  const read = () => module.global.get("wake", f64);
  const write = (value) => module.global.set("wake", value);
  module.addGlobal("wake", f64, true, module.f64.const(-1));
  if (wake) {
    module.removeFunction(wake.name);
    module.addFunction(wake.name, f64, none, [], write(module.local.get(0, f64)));
  }
  const taken = [module.local.set(0, read()), write(module.f64.const(-1)), module.local.get(0, f64)];
  module.addFunction("takeWake", none, f64, [f64], module.block(null, taken, f64));
  module.addFunctionExport("takeWake", "takeWake");
  return module.emitBinary();
}

/** Runs all tests, each once: where one ends the program, the rest run in a new one. */
function runTests(program, lines) {
  const result = { count: 0, names: [], statuses: [], errors: [] };
  for (let first = 0; ; ) {
    const { status, signal, stderr } = spawnSync(program, [lines, String(first)], {
      encoding: "utf8",
      timeout: RUN_LIMIT_MS,
      stdio: ["ignore", "ignore", "pipe"],
      maxBuffer: 1 << 28,
    });
    const said = readFileSync(lines, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const reason = stderr.trim().split("\n").at(-1) || `the program ended with ${signal ?? status}`;
    if (said.length === 0) return { ...result, fatal: reason };
    result.count = said[0].count;
    for (const { start, name = "", end, passed, error = "" } of said) {
      if (start !== undefined)
        [result.names[start], result.statuses[start], result.errors[start]] = [name, false, reason];
      if (end !== undefined) [result.statuses[end], result.errors[end]] = [passed, error];
    }
    if (status === 0) return result;
    first = result.names.length;
    if (first === result.count || said.length === 1) return result;
  }
}

const [binary, output] = process.argv.slice(2);
const program = `${binary}.exe`;
const text = readFileSync(join(import.meta.dirname, "executable.c"), "utf8");
buildExecutable(
  withWakeVariable(readFileSync(binary)),
  program,
  { optimize: false },
  { text, entries: { names: ENTRIES } },
);
writeFileSync(output, JSON.stringify(runTests(program, `${binary}.lines`)));
