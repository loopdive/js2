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
