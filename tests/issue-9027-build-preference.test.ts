// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9027: `prefer` trades size for speed and never changes what a program computes. */
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { type CompileOptions, compile } from "../src/index.js";
import { optimizeBinaryAsync, optimizerArgs, requestedOptimization } from "../src/optimize.js";
import { yieldToRpc } from "./helpers/prepared-compile-after-rpc.js";

/** A product whose outer iterations can run four at once, and a helper that is too long for a copy by default. */
const PROGRAM = `
function mix(a, b, c) {
  return ((a * 31 + b) % 1009) * 3 + ((b * 17 + c) % 757) * 5 + ((c * 13 + a) % 499) * 7 - a * b;
}
export function run() {
  const N = 12, a = [], b = [], c = [];
  for (let i = 0; i < 144; i++) { a.push(i % 7 + 0.5); b.push(i % 11 - 3); c.push(0); }
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    let s = 0;
    for (let k = 0; k < N; k++) s += a[i * N + k] * b[k * N + j];
    c[i * N + j] = s;
  }
  return c[3] + c[17] + mix(3, 4, 2) + mix(8, 3, 5) + mix(1, 9, 7);
}`;

const run = (binary: Uint8Array): number =>
  (new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource)).exports.run as (n?: number) => number)(50);
const expected = (new Function(`${PROGRAM.replace("export ", "")} return run;`)() as () => number)();

describe("#9027 the Prepared path", () => {
  describe.each(["standalone", "linear"] as const)("%s", (target) => {
    const build = async (prefer: CompileOptions["prefer"], optimizeLevel?: 3): Promise<Uint8Array> => {
      await yieldToRpc();
      const program = typedEntryProgram(PROGRAM, [{ name: "run", arity: 0 }]);
      const result = await compilePreparedBenchmark(program, { target, prefer, optimizeLevel });
      if (!result.ok) throw new Error(result.error);
      expect(run(result.binary)).toBe(expected);
      return result.binary;
    };

    it("keeps one version of a loop in a compact build only", async () => {
      const [compact, balanced, fast] = [await build("compact"), await build(undefined), await build("fast")];
      expect(compact.length).toBeLessThan(balanced.length);
      expect(fast).toEqual(balanced);
    });

    it("(#9354) leaves the passes over the IR out of a quick build", async () => {
      expect(await build("quick-build")).not.toEqual(await build(undefined));
    });

    it("hands the preference to Binaryen", async () => {
      const [compact, balanced, fast] = [await build("compact", 3), await build(undefined, 3), await build("fast", 3)];
      const { binary: singleLoops } = await optimizeBinaryAsync(await build("compact"), { level: 3 });
      expect(compact.length).toBeLessThan(singleLoops.length);
      expect(fast).not.toEqual(balanced);
    });
  });
});

describe("#9027 the options", () => {
  const source = `
    function mix(a: number, b: number): number { return ((a * 31 + b) % 1009) * 3 + ((b * 17 + a) % 757) * 5; }
    export function run(n: number): number { let h = 1; for (let i = 0; i < n; i++) h = mix(h, i) + mix(i, h); return h; }`;
  const build = async (options: CompileOptions): Promise<Uint8Array> => {
    const { binary, success, errors } = await compile(source, options);
    if (!success) throw new Error(errors[0]?.message);
    return binary;
  };

  it("compile() optimizes for a preference, unless it must not", async () => {
    const raw = await build({});
    const compact = await build({ prefer: "compact" });
    expect(compact.length).toBeLessThan((await build({ optimize: 3 })).length);
    expect(run(compact)).toBe(run(raw));
    expect(await build({ prefer: "compact", optimize: false })).toEqual(raw);
    expect(await build({ optimize: 3 })).toEqual(await build({ optimize: true }));
  });

  it("(#9354) a quick build runs no optimizer, whatever the level", async () => {
    expect(await build({ prefer: "quick-build" })).toEqual(await build({ prefer: "quick-build", optimize: 3 }));
    expect(run(await build({ prefer: "quick-build" }))).toBe(run(await build({})));
    expect(requestedOptimization({ optimize: 3, prefer: "quick-build" })).toBeUndefined();
  });

  const ENLARGED_CALLER = "--inline-max-combined-binary-size=200000";

  it("without a preference the command line stays as it was", () => {
    expect(requestedOptimization({})).toBeUndefined();
    expect(requestedOptimization({ optimize: false, prefer: "fast" })).toBeUndefined();
    expect(optimizerArgs({})).toEqual(["-O3", ENLARGED_CALLER]);
    expect(optimizerArgs({ level: 2 })).toEqual(["-O2", ENLARGED_CALLER]);
  });

  it("a compact build replaces the level, a fast one keeps it", () => {
    expect(optimizerArgs({ level: 4, prefer: "compact" })).toEqual(["-Oz", ENLARGED_CALLER]);
    expect(optimizerArgs({ level: 2, prefer: "fast" })).toEqual([
      "-O2",
      "--flexible-inline-max-function-size=50",
      ENLARGED_CALLER,
    ]);
  });

  it("gives Binaryen no option twice", () => {
    const hints = ["--flexible-inline-max-function-size=64"];
    expect(optimizerArgs({ prefer: "fast" }, hints)).toEqual(["-O3", ENLARGED_CALLER]);
    expect(optimizerArgs({}, ["--inline-max-combined-binary-size=400000"])).toEqual(["-O3"]);
  });

  it("names a preference it does not know", async () => {
    await expect(compile(source, { prefer: "small" as "fast" })).rejects.toThrow(/'small' is not "fast" or "compact"/);
  });
});
