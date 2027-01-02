// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import wabt from "wabt";
import { failedPerfLane, npmPerfRows, packagePerfRecord } from "../scripts/lib/npm-compat-perf.mjs";
import { NPM_COMPAT_PERF_BENCHMARK_EXPORT as entry } from "./dogfood/npm-compat-perf-specs.mjs";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { compareModuleSamples, replaySampleErrors, sampleEvidence } from "./dogfood/popular/evidence.mjs";

const lane = { sampleCount: 3, nodeOperation: (seed: number) => seed + 1 };

async function compileFixture(source: string) {
  const wat = (await wabt()).parseWat("probe.wat", source, { exceptions: true });
  try {
    return new WebAssembly.Module(wat.toBinary({}).buffer);
  } finally {
    wat.destroy();
  }
}

// A dirty instance returns the wrong answer. __module_init clears it and a
// trapped call dirties it before throwing, as a real workload may do.
function fixture(trapSeed: number) {
  return compileFixture(
    `(module
    (global $dirty (mut i32) (i32.const 1))
    (func (export "__module_init") (global.set $dirty (i32.const 0)))
    (func (export "${entry}") (param $count i32) (param $seed i32) (result i32)
      (if (global.get $dirty) (then (return (i32.const -1))))
      (if (i32.eq (local.get $seed) (i32.const ${trapSeed}))
        (then (global.set $dirty (i32.const 1)) unreachable))
      (i32.add (local.get $count) (local.get $seed))))`,
  );
}

function throwingFixture(tag: "public" | "private" | "setup") {
  return compileFixture(`(module
      (tag $problem (param i32))
      ${tag === "private" ? "" : '(export "__exn_tag" (tag $problem))'}
      ${tag === "setup" ? '(func (export "__module_init") (throw $problem (i32.const 91)))' : ""}
      (func (export "${entry}") (param i32) (param $seed i32) (result i32)
        (if (i32.lt_s (local.get $seed) (i32.const 2))
          (then (throw $problem (i32.add (local.get $seed) (i32.const 42)))))
        (i32.add (local.get $seed) (i32.const 1))))`);
}

describe("npm dynamic API evidence after a trap", () => {
  it("reports all three independent inputs without converting a checksum trap to a speed", async () => {
    const module = await fixture(4381);
    const instance = new WebAssembly.Instance(module);
    (instance.exports.__module_init as () => void)();
    expect(() => (instance.exports[entry] as CallableFunction)(1, 4381)).toThrow(WebAssembly.RuntimeError);
    const apiTests = await compareModuleSamples(lane, module);
    const standaloneDynamic = failedPerfLane("standalone", "runtime-error", "unreachable", {
      inputMode: "runtime-dynamic",
      phase: "checksum",
      apiTests,
    });
    const perf = packagePerfRecord("probe(input)", { standaloneDynamic }, "probe-v1");
    expect(sampleEvidence(perf)).toMatchObject({ status: "measured", passed: 3, total: 3 });
    expect(perf).toMatchObject({
      sampleOp: "probe(input)",
      workloadId: "probe-v1",
      lanes: {
        standaloneDynamic: { status: "runtime-error", phase: "checksum", diagnostic: "unreachable" },
      },
    });
    expect(npmPerfRows([{ name: "probe", perf }])).toEqual([]);
  });

  it("reads each guest throw with the tag of the instance that produced it", async () => {
    const module = await throwingFixture("public");
    expect(await compareModuleSamples(lane, module, new WebAssembly.Instance(module))).toMatchObject({
      status: "measured",
      passed: 1,
      total: 3,
      cases: [
        { seed: 0, expected: 1, match: false, error: "42" },
        { seed: 1, expected: 2, match: false, error: "43" },
        { seed: 2, expected: 3, match: true, actual: 3 },
      ],
    });
  });

  it("reports unavailable payloads and distinguishes an exception at setup", async () => {
    const inaccessible = await compareModuleSamples(lane, await throwingFixture("private"));
    expect(inaccessible.cases[0]).toMatchObject({
      match: false,
      error: expect.stringContaining("payload unavailable"),
    });
    const blocked = await compareModuleSamples(lane, await throwingFixture("setup"));
    expect(blocked).toMatchObject({ status: "blocked", phase: "setup", reason: "Wasm setup failed: 91", cases: [] });
    expect(blocked).not.toHaveProperty("passed");
  });

  it("reads a failure on a diagnostic build without changing the original measurement", async () => {
    const source = `export function ${entry}(n: number, seed: number): number {
      if (seed === 0) throw new TypeError("bad input");
      return n + seed;
    }`;
    const program = { files: { "entry.ts": source }, entry: "entry.ts" };
    const build = await compilePreparedBenchmark(program, { target: "standalone", unsupportedCode: "throw" });
    if (!build.ok) throw new Error(build.error);
    const module = new WebAssembly.Module(build.binary as BufferSource);
    expect(WebAssembly.Module.exports(module).some((item) => item.name === "__exn_tag")).toBe(false);
    const measurement = await compareModuleSamples(lane, module);
    expect(measurement).toMatchObject({ passed: 2, total: 3 });
    const original = structuredClone(measurement);
    const diagnostic = await replaySampleErrors({ ...lane, program }, measurement, compilePreparedBenchmark);
    expect(diagnostic).toEqual([{ seed: 0, reason: "TypeError: bad input" }]);
    expect(measurement).toEqual(original);
    const known = await compareModuleSamples(lane, await throwingFixture("public"));
    expect(
      await replaySampleErrors(lane, known, () => {
        throw Error("unnecessary build");
      }),
    ).toEqual([]);
  });

  it("discards a poisoned instance after a sample trap and keeps both actual matches", async () => {
    const module = await fixture(1);
    const instance = new WebAssembly.Instance(module);
    (instance.exports.__module_init as () => void)();
    const result = await compareModuleSamples(lane, module, instance);
    expect(result).toMatchObject({
      status: "measured",
      passed: 2,
      total: 3,
      cases: [
        { seed: 0, expected: 1, actual: 1, match: true },
        { seed: 1, expected: 2, match: false, error: expect.stringContaining("unreachable") },
        { seed: 2, expected: 3, actual: 3, match: true },
      ],
    });
  });

  it("keeps successful comparisons on the original instance", async () => {
    const module = await fixture(4381);
    const instance = new WebAssembly.Instance(module);
    (instance.exports.__module_init as () => void)();
    const noRestart = {
      ...lane,
      prepareRuntimeInput() {
        throw Error("unexpected restart");
      },
    };
    expect(await compareModuleSamples(noRestart, module, instance)).toMatchObject({ passed: 3, total: 3 });
  });

  it("blocks a failed restart or unavailable oracle without assigning a partial score", async () => {
    const module = await fixture(4381);
    let starts = 0;
    const broken = {
      ...lane,
      prepareRuntimeInput() {
        if (++starts === 2) throw Error("setup");
      },
    };
    const result = await compareModuleSamples(broken, module);
    expect(result).toMatchObject({ status: "blocked", reason: expect.stringContaining("setup"), cases: [{ seed: 0 }] });
    expect(result).not.toHaveProperty("passed");
    expect(await compareModuleSamples({ ...lane, nodeOperation: () => NaN }, module)).toMatchObject({
      status: "blocked",
      reason: expect.stringContaining("Node reference failed"),
      cases: [],
    });
  });
});
