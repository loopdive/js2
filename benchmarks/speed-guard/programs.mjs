// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9322) The programs the speed guard measures: how a compiler builds each one, and how one run of it is called.
import { readFileSync } from "node:fs";

import { acornPreparedOptions, parseSelfExport } from "../../tests/dogfood/acorn-prepared-options.mjs";
import { loadRuntimeInput, runtimeInputDriver } from "../../tests/dogfood/acorn-runtime-input.mjs";
import { setupAcorn } from "../../tests/dogfood/setup-acorn.mjs";
import { buildDriver, COMMON_OPTIONS, PREPARED_OPTIONS } from "../octane/driver.mjs";
import { MANIFEST } from "../octane/fetch.mjs";

/** The rest of Octane is left out for its compile time, or because it does not run on this path yet. */
const OCTANE = ["crypto", "richards", "deltablue", "raytrace", "navier-stokes", "splay"];

const octaneProgram = (bench) => ({
  name: bench,
  octane: true,
  compile: (compiler) =>
    compiler.compile(buildDriver(bench, { typed: true }), {
      fileName: "octane.ts",
      ...COMMON_OPTIONS,
      ...PREPARED_OPTIONS,
    }),
  // Octane checks its own results and throws on a wrong one.
  prepare: (exports) => (runs) => void exports.octane_run(runs),
  minRuns: MANIFEST.benchmarks[bench].minReps,
});

const acornText = () => readFileSync(setupAcorn().entryModulePath, "utf8");

const acornProgram = (backend) => ({
  name: `acorn-${backend}`,
  octane: false,
  compile(compiler) {
    const parseSelf = parseSelfExport({ ecmaVersion: 2025, sourceType: "module" });
    const driver = `import { parse } from "./acorn.mjs";${runtimeInputDriver}${parseSelf}`;
    const files = { "acorn.mjs": acornText(), "driver.ts": driver };
    return compiler.compileMulti(files, "driver.ts", acornPreparedOptions(backend));
  },
  prepare(exports) {
    exports.__module_init();
    loadRuntimeInput(exports, acornText());
    return (runs) => {
      for (let run = 0; run < runs; run++)
        if (!(exports.parseSelf() > 0)) throw new Error("Acorn misread its own text");
    };
  },
  minRuns: 1,
});

/** Slowest compile first, so that the last one to finish is a short one. */
export const PROGRAMS = [acornProgram("wasmgc"), acornProgram("linear"), ...OCTANE.map(octaneProgram)];

export const programNamed = (name) => PROGRAMS.find((program) => program.name === name);

/** (#10777) A program of the guard, or any benchmark of Octane, also one that the guard leaves out; undefined for another name. */
export const benchmarkNamed = (name) =>
  programNamed(name) ?? (Object.hasOwn(MANIFEST.benchmarks, name) ? octaneProgram(name) : undefined);

/** Reject a typo even if another name in the list would have matched. */
export function selectPrograms(only) {
  if (only === undefined) return PROGRAMS;
  const names = new Set(only.split(",").map((name) => name.trim()));
  for (const name of names)
    if (!programNamed(name))
      throw new Error(
        `Invalid --only program: ${name || "(empty)"}. Choose from ${PROGRAMS.map((p) => p.name).join(", ")}.`,
      );
  return PROGRAMS.filter((program) => names.has(program.name));
}

/** The Octane driver reads base.js and the files of its own benchmark, not those of any other benchmark. */
export function missingSources(programs, { cached, fetched }) {
  const verified = new Set([...cached, ...fetched]);
  const missing = new Map();
  for (const { name, octane } of programs) {
    if (!octane) continue;
    const files = ["base.js", ...MANIFEST.benchmarks[name].files].filter((file) => !verified.has(file));
    if (files.length) missing.set(name, files.join(", "));
  }
  return missing;
}
