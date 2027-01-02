// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Builds the module for linear memory named first as a program for this machine, and runs its tests. The result goes to
// the file named second. Without clang's optimizer: that takes seconds instead of minutes, and no test measures speed.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import binaryen from "binaryen";

import { buildExecutable } from "../../../src/native/build-executable.ts";
import { EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK, EMBEDDER_WAKE } from "../../../src/shared/contracts/host-time.ts";

const ENTRIES = [
  "takeWake",
  "skipTime",
  "__module_init",
  "__js2b_resume",
  "upstreamStandaloneCount",
  "upstreamStandaloneStart",
  "upstreamStandaloneOutcome",
  "upstreamStandaloneSelectText",
  "upstreamStandaloneTextCharCode",
];
/** For all runs of the executable together. `executable.c` ends one where a single test hangs. */
const RUN_LIMIT_MS = 600_000;

/**
 * Lets `executable.c` be the host of a module's timers. The module keeps the timer that it asks for in a variable, which
 * `takeWake` empties, and its clocks are ahead by what `skipTime` adds.
 */
function withTimers(binary) {
  const { f64, none, Features } = binaryen;
  const module = binaryen.readBinary(binary);
  // The decoder of `buildExecutable` reads the older form of imports only.
  module.setFeatures(Features.All & ~(Features.CompactImports ?? 0));
  const { add, const: number } = module.f64;
  const read = (name) => module.global.get(name, f64);
  const given = () => module.local.get(0, f64);
  const addExport = (name, ...definition) => {
    module.addFunction(name, ...definition);
    module.addFunctionExport(name, name);
  };
  module.addGlobal("wake", f64, true, number(-1));
  module.addGlobal("skipped", f64, true, number(0));

  const functions = Array.from({ length: module.getNumFunctions() }, (_, index) =>
    binaryen.getFunctionInfo(module.getFunctionByIndex(index)),
  );
  const replace = ({ module: from, name: base }, change) => {
    const found = functions.find((info) => info.module === from && info.base === base);
    if (!found) return;
    module.removeFunction(found.name);
    change(found.name);
  };
  replace(EMBEDDER_WAKE, (name) => module.addFunction(name, f64, none, [], module.global.set("wake", given())));
  for (const clock of [EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK])
    replace(clock, (name) => {
      const real = `real ${clock.name}`;
      module.addFunctionImport(real, clock.module, clock.name, none, f64);
      module.addFunction(name, none, f64, [], add(module.call(real, [], f64), read("skipped")));
    });
  const taken = [module.local.set(0, read("wake")), module.global.set("wake", number(-1)), given()];
  addExport("takeWake", none, f64, [f64], module.block(null, taken, f64));
  addExport("skipTime", f64, none, [], module.global.set("skipped", add(read("skipped"), given())));
  return module.emitBinary();
}

/** Runs all tests, each once: where one ends the program, the rest run in a new one. */
function runTests(program, lines) {
  const until = performance.now() + RUN_LIMIT_MS;
  let result;
  for (let next = 0; ; next++) {
    const { status, signal, stderr } = spawnSync(program, [lines, String(next)], {
      encoding: "utf8",
      timeout: Math.max(1, Math.ceil(until - performance.now())),
      stdio: ["ignore", "ignore", "pipe"],
      maxBuffer: 1 << 28,
    });
    const said = readFileSync(lines, "utf8").split("\n").filter(Boolean);
    const [first, ...steps] = said.map((line) => JSON.parse(line));
    const reason = stderr.trim().split("\n").at(-1) || `the program ended with ${signal ?? status}`;
    if (!first && !result) return { count: 0, names: [], statuses: [], errors: [], fatal: reason };
    result ??= {
      count: first.names.length,
      names: first.names,
      statuses: first.names.map(() => false),
      errors: first.names.map(() => "the program ended before this test"),
    };
    for (const { start, end, passed, error } of steps) {
      if (start !== undefined) [next, result.errors[start]] = [start, reason];
      else [result.statuses[end], result.errors[end]] = [passed, error];
    }
    if (status === 0 || steps.length === 0 || performance.now() > until) return result;
  }
}

const [binary, output] = process.argv.slice(2);
const program = `${binary}.exe`;
const text = readFileSync(join(import.meta.dirname, "executable.c"), "utf8");
buildExecutable(withTimers(readFileSync(binary)), program, { optimize: false }, { text, entries: { names: ENTRIES } });
writeFileSync(output, JSON.stringify(runTests(program, `${binary}.lines`)));
