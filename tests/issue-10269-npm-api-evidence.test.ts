// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import wabt from "wabt";
import { failedPerfLane, npmPerfRows, packagePerfRecord } from "../scripts/lib/npm-compat-perf.mjs";
import { NPM_COMPAT_PERF_BENCHMARK_EXPORT as entry } from "./dogfood/npm-compat-perf-specs.mjs";
import { compareModuleSamples, sampleEvidence } from "./dogfood/popular/evidence.mjs";

const lane = { sampleCount: 3, nodeOperation: (seed: number) => seed + 1 };

// A dirty instance returns the wrong answer. __module_init clears it and a
// trapped call dirties it before throwing, as a real workload may do.
async function fixture(trapSeed: number) {
  const wat = (await wabt()).parseWat(
    "probe.wat",
    `(module
    (global $dirty (mut i32) (i32.const 1))
    (func (export "__module_init") (global.set $dirty (i32.const 0)))
    (func (export "${entry}") (param $count i32) (param $seed i32) (result i32)
      (if (global.get $dirty) (then (return (i32.const -1))))
      (if (i32.eq (local.get $seed) (i32.const ${trapSeed}))
        (then (global.set $dirty (i32.const 1)) unreachable))
      (i32.add (local.get $count) (local.get $seed))))`,
  );
  try {
    return new WebAssembly.Module(wat.toBinary({}).buffer);
  } finally {
    wat.destroy();
  }
}

describe("npm dynamic API evidence after a trap", () => {
  it("reports all three independent inputs without converting a checksum trap to a speed", async () => {
    const module = await fixture(4381);
    const { exports } = new WebAssembly.Instance(module);
    (exports.__module_init as () => void)();
    expect(() => (exports[entry] as CallableFunction)(1, 4381)).toThrow(WebAssembly.RuntimeError);
    const apiTests = compareModuleSamples(lane, module);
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

  it("discards a poisoned instance after a sample trap and keeps both actual matches", async () => {
    const module = await fixture(1);
    const { exports } = new WebAssembly.Instance(module);
    (exports.__module_init as () => void)();
    const result = compareModuleSamples(lane, module, exports[entry]);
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
    const { exports } = new WebAssembly.Instance(module);
    (exports.__module_init as () => void)();
    const noRestart = {
      ...lane,
      prepareRuntimeInput() {
        throw Error("unexpected restart");
      },
    };
    expect(compareModuleSamples(noRestart, module, exports[entry])).toMatchObject({ passed: 3, total: 3 });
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
    const result = compareModuleSamples(broken, module);
    expect(result).toMatchObject({ status: "blocked", reason: expect.stringContaining("setup"), cases: [{ seed: 0 }] });
    expect(result).not.toHaveProperty("passed");
    expect(compareModuleSamples({ ...lane, nodeOperation: () => NaN }, module)).toMatchObject({
      status: "blocked",
      reason: expect.stringContaining("Node reference failed"),
      cases: [],
    });
  });
});
