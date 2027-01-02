// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#11080) Octane's zlib and CodeLoad give texts to `eval` at run time: the benchmark's build brings QuickJS for them. */
import { describe, expect, it } from "vitest";

import { buildOptions, sharingGlobals, SLOPPY_DIRECTIVE } from "../benchmarks/octane/driver.mjs";
import { measureRun, SAMPLES } from "../benchmarks/octane/common.mjs";
import { MANIFEST } from "../benchmarks/octane/fetch.mjs";
import { SLOPPY_DIRECTIVE as OF_THE_COMPILER } from "../src/shared/contracts/cjs-loader-abi.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { withRunTimeCode } from "../src/test262/runtime-eval.js";
import { ts } from "../src/ts-api.js";

// The text reads a name of the program, and the program one that the text declares. Only sloppy code may delete it.
const SOURCE = sharingGlobals(
  `var run = eval;
function Mock() { this.size = 40; }
export function octane_run(reps: number): number {
  run("function made(n) { return new Mock().size + " + reps + " + n; }");
  const sum = made(1);
  delete made;
  return sum;
}`,
  { runTimeCodeGlobals: ["Mock"] },
);

describe("#11080 Octane programs with run-time code", () => {
  it("are the two that eval a text, and only they get another build", () => {
    expect(SLOPPY_DIRECTIVE).toBe(OF_THE_COMPILER);
    const names = Object.keys(MANIFEST.benchmarks);
    expect(names.filter((name) => buildOptions(name).runsTexts)).toEqual(["zlib", "code-load"]);
    expect(buildOptions("richards").options).toHaveProperty("inferModuleStrictArguments", false);
    expect(buildOptions("zlib").options).not.toHaveProperty("inferModuleStrictArguments");
  });

  it.each(["standalone", "linear"] as const)(
    "run in %s without an import",
    async (target) => {
      const request = { fileName: "octane.ts", ...buildOptions("zlib").options };
      const file = ts.createSourceFile("octane.ts", SOURCE, ts.ScriptTarget.Latest, true);
      const result = await compile(SOURCE, await withRunTimeCode(file, request));
      expect(result.errors).toEqual([]);
      const module = new WebAssembly.Module(result.binary as BufferSource);
      expect(WebAssembly.Module.imports(module)).toEqual([]);
      const { octane_run } = new WebAssembly.Instance(module).exports as { octane_run: (reps: number) => number };
      expect(octane_run(1)).toBe(42);
    },
    180_000,
  );

  it("get fewer samples when a run takes half a minute", () => {
    const samplesOf = (ms: number) => {
      let time = 0;
      const run = () => {
        time += ms;
        return 1;
      };
      return measureRun(run, 1, () => time).samplesMs.length;
    };
    expect(samplesOf(25_000)).toBe(3);
    expect(samplesOf(100)).toBe(SAMPLES);
  });
});
