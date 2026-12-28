// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #6742 / #6732 — the npm-compat standalone lanes pick a wasm-opt level the
// module's size and the lane budget can afford, step down on failure, and
// record the level that produced the measured artifact. The optimizer names a
// timeout and keeps the #4586 retry's own failure readable.

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { withFakeWasmOpt } from "./helpers/fake-wasm-opt.js";
import { compile, wrapCompiledExports } from "../src/index.ts";
import { readBranchHints } from "../src/emit/branch-hint-section.js";
import { optimizeBinaryAsync } from "../src/optimize.ts";
import {
  laneBudgetOverrun,
  lanePhasePath,
  optimizationReceiptHolds,
  optimizeStandaloneLaneBinary,
  planStandaloneOptimization,
  STANDALONE_OPT_SIZE_CEILINGS,
  takeLanePhase,
  writeLanePhase,
} from "../scripts/lib/npm-compat-opt-budget.mjs";
import { O4_BR_ON_FLATTEN_OMISSION, O4_TRY_TABLE_FLATTEN_OMISSION } from "../scripts/lib/npm-compat-perf.mjs";

const TRY_TABLE_SOURCE = `
/** @param {*} value */
export function guarded(value) {
  try {
    if (value) throw value;
    return 1;
  } catch (error) {
    return error ? 2 : 3;
  }
}
`;

describe("complete optimizer rounds", () => {
  // A custom section with one payload byte. Changing just that byte must
  // schedule the next round even though the byte length is unchanged.
  const input = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 0, 3, 1, 120, 0]);
  const step = `const data = fs.readFileSync(args[0]);
if (!args.includes("-O4") || !args.includes("-g")) process.exit(2);
const index = data.length - 1;
data[index]++;
fs.writeFileSync(args[args.indexOf("-o") + 1], data);`;
  it("uses one round by default and passes each full result to the next round", async () => {
    await withFakeWasmOpt(step, async () => {
      const options = { level: 4, preserveNames: true } as const;
      const one = await optimizeBinaryAsync(input, options);
      const two = await optimizeBinaryAsync(input, { ...options, passes: 2 });
      expect([input.at(-1), one.binary.at(-1), two.binary.at(-1)]).toEqual([0, 1, 2]);
      expect(two.warning).toBeUndefined();
    });
  });
  it("stops on identical bytes, even in a fresh output buffer", async () => {
    const result = await withFakeWasmOpt(
      `
const marker = __filename + ".used";
if (fs.existsSync(marker)) process.exit(2);
fs.writeFileSync(marker, "");
fs.copyFileSync(args[0], args[args.indexOf("-o") + 1]);`,
      () => optimizeBinaryAsync(input, { level: 4, passes: 4 }),
    );
    expect(result.optimized).toBe(true);
    expect(result.binary).toEqual(input);
    expect(result.warning).toBeUndefined();
  });
  it("keeps validated output and the warning when the next round declines", async () => {
    const result = await withFakeWasmOpt(
      `
if (fs.readFileSync(args[0]).at(-1) === 1) {
  process.stderr.write("declined second round");
  process.exit(1);
}
${step}`,
      () => optimizeBinaryAsync(input, { level: 4, passes: 4, preserveNames: true }),
    );
    expect(result.optimized).toBe(true);
    expect(result.binary.at(-1)).toBe(1);
    expect(result.warning).toContain("declined second round");
  });
  it.each([0, -1, 1.5, Infinity, NaN])("rejects an invalid round count %s", async (passes) => {
    await expect(optimizeBinaryAsync(input, { passes })).rejects.toThrow(RangeError);
  });
});

describe("#6732 — optimizer failure text", () => {
  it("names a timeout at the caller's timeoutMs instead of an opaque failure", async () => {
    const raw = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
    const result = await withFakeWasmOpt(
      `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 8000);
fs.copyFileSync(args[0], args[args.indexOf("-o") + 1]);`,
      () => optimizeBinaryAsync(raw, { level: 2, timeoutMs: 1500 }),
    );
    expect(result.optimized).toBe(false);
    expect(result.timedOut).toBe(true);
    expect(result.warning).toBe("wasm-opt -O2 failed: wasm-opt timed out after 1500 ms");
    expect(result.binary).toEqual(raw);
  }, 30_000);

  it("retries the exact BrOn flatten rejection at O4 and preserves unrelated diagnostics", async () => {
    const raw = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
    const diagnostic = "Fatal: Unsupported instruction for Flatten: BrOn";
    const fake = (text: string) => `if (args.includes("--skip-pass=flatten")) {
  fs.copyFileSync(args[0], args[args.indexOf("-o") + 1]);
  process.exit(0);
}
process.stderr.write(${JSON.stringify(text)});
process.exit(1);`;
    const accepted = await withFakeWasmOpt(fake(diagnostic), () => optimizeBinaryAsync(raw, { level: 4 }));
    expect(accepted.optimized).toBe(true);
    expect(accepted.warning).toBe(O4_BR_ON_FLATTEN_OMISSION);
    for (const [level, message] of [
      [3, diagnostic],
      [4, diagnostic + "Cast"],
      [4, diagnostic + "\n[wasm-validator error] unrelated failure"],
    ] as const) {
      const rejected = await withFakeWasmOpt(fake(message), () => optimizeBinaryAsync(raw, { level }));
      expect(rejected.optimized).toBe(false);
      expect(rejected.warning).toContain(message);
    }
  });

  it("keeps the #4586 retry's own failure ahead of Binaryen.js's source dump", async () => {
    const raw = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
    const result = await withFakeWasmOpt(
      `if (args.includes("--skip-pass=flatten")) {
  process.stderr.write("[wasm-validator error in function 7] retry-specific failure\\n");
  process.exit(1);
}
process.stderr.write("unexpected expr type\\nUNREACHABLE executed at /x/binaryen/src/passes/Flatten.cpp:231!\\nAborted()\\n");
process.stderr.write("/opt/binaryen/bin/wasm-opt:2\\n" + "var Module=" + "x".repeat(3000) + "\\n" + " ".repeat(1000) + "^\\n");
process.stderr.write("RuntimeError: Aborted()\\n    at abort (/opt/binaryen/bin/wasm-opt:2:3328)\\n");
process.exit(1);`,
      () => optimizeBinaryAsync(raw, { level: 4 }),
    );
    expect(result.optimized).toBe(false);
    expect(result.warning).toMatch(/^wasm-opt -O4 failed: retry without flatten failed: .*retry-specific failure/);
    expect(result.warning).toContain("Flatten.cpp:231");
    expect(result.warning).not.toContain("var Module=");
    expect(result.warning).not.toContain("    at abort");
  });
});

// First run aborts in Flatten after 1.5 s; the --skip-pass=flatten retry needs 1.8 s.
const SLOW_FLATTEN_ABORT = `if (args.includes("--skip-pass=flatten")) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1800);
  fs.copyFileSync(args[0], args[args.indexOf("-o") + 1]);
  process.exit(0);
}
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
process.stderr.write("unexpected expr type\\nUNREACHABLE executed at /x/binaryen/src/passes/Flatten.cpp:231!\\n");
process.exit(1);`;

describe("#6742 — a caller's wasm-opt limit bounds the #4586 retry too", () => {
  const raw = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);

  it("gives the Flatten retry only what the first run left of timeoutMs", async () => {
    // 3 s limit: the first run spends at least 1.5 s, so the retry gets at
    // most 1.5 s and cannot finish its 1.8 s. Before, the retry got a fresh
    // 3 s, and the attempt overran the caller's limit by the whole first run.
    const result = await withFakeWasmOpt(SLOW_FLATTEN_ABORT, () =>
      optimizeBinaryAsync(raw, { level: 4, timeoutMs: 3000 }),
    );
    expect(result.optimized).toBe(false);
    expect(result.timedOut).toBe(true);
    expect(result.warning).toMatch(/^wasm-opt -O4 failed: retry without flatten failed: wasm-opt timed out/);
  }, 30_000);

  it("control: without a caller limit each run keeps the default limit, so the retry succeeds", async () => {
    const result = await withFakeWasmOpt(SLOW_FLATTEN_ABORT, () => optimizeBinaryAsync(raw, { level: 4 }));
    expect(result.optimized).toBe(true);
    expect(result.timedOut).toBeUndefined();
    expect(result.warning).toBe(O4_TRY_TABLE_FLATTEN_OMISSION);
  }, 30_000);
});

describe("#6742 — a budget overrun names the phase that was running", () => {
  it("reports each wasm-opt rung before it starts, and never a skipped one", async () => {
    const started: { level: number; timeoutMs: number }[] = [];
    await optimizeStandaloneLaneBinary(new Uint8Array(5_822_763), {
      requestedLevel: 4,
      deadline: 90_000,
      now: () => 50_000,
      onAttempt: (attempt: { level: number; timeoutMs: number }) => started.push(attempt),
      optimize: async () => ({ binary: new Uint8Array(1), optimized: true }),
    });
    expect(started).toEqual([{ level: 1, timeoutMs: 40_000 }]);
  });

  it("round-trips the child's phase marker into the overrun diagnostic", () => {
    const dir = mkdtempSync(join(tmpdir(), "js2-lane-phase-6742-"));
    const partial = join(dir, "fresh", "npm-compat-lane", "axios-standalone-dynamic.json");
    try {
      expect(takeLanePhase(partial)).toBeNull();
      expect(laneBudgetOverrun("standalone-dynamic", 120_000, null)).toEqual({
        diagnostic:
          "standalone-dynamic lane exceeded the 120000ms harness budget before it recorded a phase (compile-budget)",
        phase: "startup",
      });

      writeLanePhase(partial, "codegen", 812.4);
      expect(takeLanePhase(partial)).toEqual({ phase: "codegen", atMs: 812 });
      expect(existsSync(partial)).toBe(false);

      writeLanePhase(partial, "codegen", 812.4);
      writeLanePhase(partial, "wasm-opt -O2 (limit 31000 ms)", 61_234.6);
      const marker = takeLanePhase(partial);
      expect(marker).toEqual({ phase: "wasm-opt -O2 (limit 31000 ms)", atMs: 61_235 });
      expect(existsSync(lanePhasePath(partial))).toBe(false);
      expect(laneBudgetOverrun("standalone-dynamic", 120_000, marker)).toEqual({
        diagnostic:
          "standalone-dynamic lane exceeded the 120000ms harness budget during wasm-opt -O2 (limit 31000 ms) (started at 61235 ms) (compile-budget)",
        phase: "wasm-opt -O2 (limit 31000 ms)",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("#6742 — budget-aware standalone optimization level", () => {
  it("plans from the raw size: O4, then O2, then O1", () => {
    expect(planStandaloneOptimization(1_198_739, 4)).toEqual({ level: 4, reason: "requested" });
    expect(planStandaloneOptimization(5_822_763, 4).level).toBe(4);
    const axios = planStandaloneOptimization(9_260_766, 4);
    expect(axios.level).toBe(2);
    expect(axios.reason).toBe(
      `raw module 9260766 B exceeds the -O4 size ceiling (${STANDALONE_OPT_SIZE_CEILINGS[0].maxRawBytes} B)`,
    );
    expect(planStandaloneOptimization(40_000_000, 4).level).toBe(1);
  });

  const raw = new Uint8Array(1000);
  const out = new Uint8Array(10);

  it.each(["standalone", "linear"] as const)("keeps %s settings on a timeout and retry at O2", async (target) => {
    const calls: { target: string; level: number; timeoutMs: number; preserveNames: boolean }[] = [];
    const { binary, metadata } = await optimizeStandaloneLaneBinary(raw, {
      target,
      requestedLevel: 4,
      preserveNames: true,
      optimize: async (_binary: Uint8Array, options: (typeof calls)[number]) => {
        calls.push(options);
        return options.level === 4
          ? { binary: raw, optimized: false, timedOut: true, warning: "wasm-opt -O4 failed: wasm-opt timed out" }
          : { binary: out, optimized: true };
      },
    });
    expect(calls.map((call) => call.level)).toEqual([4, 2]);
    for (const call of calls) {
      expect(call.target).toBe(target);
      expect(call.preserveNames).toBe(true);
      expect(call.timeoutMs).toBeGreaterThan(0);
    }
    expect(binary).toBe(out);
    expect(metadata).toMatchObject({
      optimizationRequested: true,
      optimizationVerified: true,
      optimizationLevel: 2,
      optimizationLevelRequested: 4,
      optimizationLevelReason: "-O4 timed out",
      rawBinaryBytes: 1000,
    });
    expect(metadata.optimizationAttempts.map((a: { outcome: string }) => a.outcome)).toEqual(["timeout", "optimized"]);
  });

  it("accepts both recognized Flatten omissions only at O4", async () => {
    const { metadata } = await optimizeStandaloneLaneBinary(raw, {
      requestedLevel: 4,
      optimize: async () => ({ binary: out, optimized: true, warning: O4_TRY_TABLE_FLATTEN_OMISSION }),
    });
    expect(metadata.optimizationLevel).toBe(4);
    expect(metadata.optimizationOmittedPasses).toEqual(["flatten"]);
    expect(metadata).not.toHaveProperty("optimizationLevelReason");

    const brOn = await optimizeStandaloneLaneBinary(raw, {
      requestedLevel: 4,
      optimize: async () => ({ binary: out, optimized: true, warning: O4_BR_ON_FLATTEN_OMISSION }),
    });
    expect(brOn.metadata).toMatchObject({ optimizationLevel: 4, optimizationOmittedPasses: ["flatten"] });

    // (#8054, ported from the #3781 receipt test) The omission is an O4 receipt only: below O4 the same warning, and
    // at O4 any other warning, did not produce the measured artifact.
    const belowO4 = await optimizeStandaloneLaneBinary(raw, {
      requestedLevel: 3,
      optimize: async () => ({ binary: out, optimized: true, warning: O4_TRY_TABLE_FLATTEN_OMISSION }),
    });
    expect(belowO4.metadata.optimizationLevel).toBe(0);
    expect(belowO4.metadata).not.toHaveProperty("optimizationOmittedPasses");
    const otherWarning = await optimizeStandaloneLaneBinary(raw, {
      requestedLevel: 4,
      optimize: async (_binary: Uint8Array, options: { level: number }) => ({
        binary: out,
        optimized: true,
        warning: options.level === 4 ? "wasm-opt -O4 omitted another pass" : undefined,
      }),
    });
    expect(otherWarning.metadata.optimizationLevel).toBeLessThan(4);
    expect(otherWarning.metadata).not.toHaveProperty("optimizationOmittedPasses");
  });

  it("measures the raw module as level 0, unverified, when every rung fails", async () => {
    const { binary, metadata } = await optimizeStandaloneLaneBinary(raw, {
      requestedLevel: 4,
      optimize: async (_binary: Uint8Array, options: { level: number }) => ({
        binary: raw,
        optimized: false,
        warning: `wasm-opt -O${options.level} failed: boom`,
      }),
    });
    expect(binary).toBe(raw);
    expect(metadata).toMatchObject({
      optimizationVerified: false,
      optimizationLevel: 0,
      optimizationLevelReason: "-O1 failed",
    });
    expect(metadata.optimizationAttempts.map((a: { level: number }) => a.level)).toEqual([4, 2, 1]);
  });

  it("splits a lane deadline so the last rung keeps time, and skips when none is left", async () => {
    let clock = 0;
    const timeouts: number[] = [];
    const { metadata } = await optimizeStandaloneLaneBinary(raw, {
      requestedLevel: 4,
      deadline: 100_000,
      now: () => clock,
      optimize: async (_binary: Uint8Array, options: { level: number; timeoutMs: number }) => {
        timeouts.push(options.timeoutMs);
        clock += options.timeoutMs;
        return { binary: raw, optimized: false, timedOut: true, warning: "timed out" };
      },
    });
    // 60 % of 100 s, 60 % of the 40 s left, then all of the final 16 s.
    expect(timeouts).toEqual([60_000, 24_000, 16_000]);
    expect(metadata.optimizationLevel).toBe(0);

    const exhausted = await optimizeStandaloneLaneBinary(raw, {
      requestedLevel: 4,
      deadline: 1_000,
      now: () => 0,
      optimize: async () => {
        throw new Error("must not run");
      },
    });
    expect(exhausted.metadata.optimizationLevel).toBe(0);
    expect(exhausted.metadata.optimizationAttempts.map((a: { outcome: string }) => a.outcome)).toEqual([
      "skipped",
      "skipped",
      "skipped",
    ]);
  });

  it("skips a rung whose measured cost floor cannot fit the time left (lodash-es in a 120 s child)", async () => {
    const lodashRaw = new Uint8Array(5_822_763);
    const levels: number[] = [];
    const { metadata } = await optimizeStandaloneLaneBinary(lodashRaw, {
      requestedLevel: 4,
      deadline: 90_000,
      now: () => 50_000,
      optimize: async (_binary: Uint8Array, options: { level: number }) => {
        levels.push(options.level);
        return { binary: out, optimized: true };
      },
    });
    // 40 s left: O4 (≥145 s) and O2 (≥87 s) cannot fit; O1 (≥35 s) gets all 40 s.
    expect(levels).toEqual([1]);
    expect(metadata.optimizationLevel).toBe(1);
    expect(metadata.optimizationAttempts[0]).toEqual({
      level: 4,
      outcome: "skipped",
      detail: "needs at least 145569 ms, 24000 ms available",
    });
  });

  it("accepts a lowered level in the report receipt only when its last attempt produced it", () => {
    const base = { optimizationRequested: true, optimizationLevelRequested: 4 };
    const o2 = { level: 2, outcome: "optimized", durationMs: 1 };
    expect(
      optimizationReceiptHolds({ optimizationRequested: true, optimizationVerified: true, optimizationLevel: 4 }, 4),
    ).toBe(true);
    expect(
      optimizationReceiptHolds({ optimizationRequested: true, optimizationVerified: true, optimizationLevel: 2 }, 4),
    ).toBe(false);
    expect(
      optimizationReceiptHolds(
        { ...base, optimizationVerified: true, optimizationLevel: 2, optimizationAttempts: [o2] },
        4,
      ),
    ).toBe(true);
    expect(
      optimizationReceiptHolds(
        { ...base, optimizationVerified: true, optimizationLevel: 4, optimizationAttempts: [o2] },
        4,
      ),
    ).toBe(false);
    expect(
      optimizationReceiptHolds(
        { ...base, optimizationVerified: false, optimizationLevel: 0, optimizationAttempts: [] },
        4,
      ),
    ).toBe(true);
    expect(
      optimizationReceiptHolds(
        { ...base, optimizationVerified: true, optimizationLevel: 0, optimizationAttempts: [] },
        4,
      ),
    ).toBe(false);
  });

  it("optimizes a real try_table module at O4 (Flatten omitted) and at a budget-lowered O2", async () => {
    const compiled = await compile(TRY_TABLE_SOURCE, {
      allowJs: true,
      fileName: "issue-6742.mjs",
      target: "standalone",
    });
    expect(compiled.success).toBe(true);
    const run = async (binary: Uint8Array) => {
      const { instance, module } = await WebAssembly.instantiate(binary, {});
      expect(readBranchHints(module).size).toBeGreaterThan(0);
      const { guarded } = wrapCompiledExports(compiled, instance) as { guarded(value: unknown): number };
      return [guarded(null), guarded(42)];
    };

    const o4 = await optimizeStandaloneLaneBinary(compiled.binary, { requestedLevel: 4 });
    expect(o4.metadata.optimizationLevel).toBe(4);
    expect(o4.metadata.optimizationOmittedPasses).toEqual(["flatten"]);
    expect(o4.binary.length).toBeLessThan(compiled.binary.length);
    expect(await run(o4.binary)).toEqual([1, 2]);

    const o2 = await optimizeStandaloneLaneBinary(compiled.binary, {
      requestedLevel: 4,
      ceilings: [
        { level: 4, maxRawBytes: 1_000 },
        { level: 2, maxRawBytes: Number.POSITIVE_INFINITY },
      ],
    });
    expect(o2.metadata.optimizationLevel).toBe(2);
    expect(o2.metadata.optimizationLevelReason).toBe(
      `raw module ${compiled.binary.length} B exceeds the -O4 size ceiling (1000 B)`,
    );
    expect(o2.metadata.optimizationAttempts).toHaveLength(1);
    expect(await run(o2.binary)).toEqual([1, 2]);
  }, 300_000);
});
