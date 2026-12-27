// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #5194 slice A — the exact ES2015 TypedArray.prototype.set residuals.
 *
 * The official rows run in CI's test262 job for ES2015. These controls keep the
 * constructor carrier that all of them pass through, and each step of `.set`.
 */
import { wrapCompiledExports } from "../src/runtime.js";
import { describe, expect, it } from "vitest";
import { buildImports, compile } from "../src/index.js";

type Lane = "host" | "standalone";

const TIMEOUT = 180_000;

async function runControl(source: string, lane: Lane): Promise<{ value: number; imports: string[] }> {
  const result = await compile(source, {
    allowJs: true,
    fileName: "issue-5194-es2015-typedarray-set-r2.ts",
    skipSemanticDiagnostics: true,
    ...(lane === "standalone" ? { target: "standalone" as const } : {}),
  });
  expect(
    result.success,
    `${lane} control compile failed:\n${result.errors?.map((error) => `L${error.line}: ${error.message}`).join("\n") ?? ""}`,
  ).toBe(true);
  if (!result.success) return { value: -1, imports: [] };

  const module = await WebAssembly.compile(result.binary);
  const imports = WebAssembly.Module.imports(module).map((entry) => `${entry.module}::${entry.name}`);
  if (lane === "standalone") {
    expect(imports, "standalone TypedArray set controls must emit zero imports").toEqual([]);
    const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
    return { value: (wrapCompiledExports(result, instance) as { test: () => number }).test(), imports };
  }

  const built = buildImports(result.imports, undefined, result.stringPool);
  const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
  built.setInstance?.(instance);
  return { value: (wrapCompiledExports(result, instance) as { test: () => number }).test(), imports };
}

/** The callback-shaped constructor source that the corpus rows use. */
const CONSTRUCTOR_CONTROL_SOURCE = `
  function identity(value: any): any { return value; }

  function exercise(TA: any, makeCtorArg: any): number {
    const sample: any = new TA(makeCtorArg([1, 2, 3, 4]));
    if (sample.length !== 4 || sample[0] !== 1 || sample[1] !== 2 || sample[2] !== 3 || sample[3] !== 4) return 1;

    const result: any = sample.set([42, 43], 1);
    if (sample[0] !== 1 || sample[1] !== 42 || sample[2] !== 43 || sample[3] !== 4) return 2;
    if (result !== undefined || result === null) return 3;
    return 0;
  }

  export function test(): number {
    const first = exercise(Float64Array, identity);
    if (first !== 0) return first;
    return exercise(Int8Array, identity);
  }
`;

/** AnyValue elements must retain their payload before constructor ToNumber. */
const MIXED_CARRIER_CONTROL_SOURCE = `
  function identity(value: any): any { return value; }

  function exercise(TA: any, source: any): number {
    const sample: any = new TA(source);
    if (sample.length !== 6) return 1;
    if (sample[0] !== 1 || sample[1] !== 2 || sample[2] !== 1 || sample[3] !== 0) return 2;
    if (sample[4] === sample[4] || sample[5] !== 7) return 3;
    return 0;
  }

  export function test(): number {
    let valueOfCalls = 0;
    const objectValue: any = {
      valueOf: function(): number {
        valueOfCalls += 1;
        return 7;
      }
    };
    const source: any = identity([1, "2", true, null, undefined, objectValue]);
    const result = exercise(Float64Array, source);
    if (result !== 0) return result;
    if (valueOfCalls !== 1) return 4;
    return 0;
  }
`;

/** An array-like source is read by index. A string as the source is a named error so far. */
const ARRAYLIKE_CONTROL_SOURCE = `
  function identity(value: any): any { return value; }

  export function test(): number {
    const sample: any = new Float64Array(identity([1, 2, 3, 4, 5]));
    const source: any = { length: 2, "0": 7, "1": 17 };
    const objectResult: any = sample.set(source, 1);
    if (sample[0] !== 1 || sample[1] !== 7 || sample[2] !== 17 || sample[3] !== 4 || sample[4] !== 5) return 1;
    if (objectResult !== undefined || objectResult === null) return 2;

    return 0;
  }
`;

/** A same-buffer source must be snapshotted; a different-kind source converts. */
const BUFFER_COPY_CONTROL_SOURCE = `
  function identity(value: any): any { return value; }

  export function test(): number {
    const same: any = new Float64Array(identity([1, 2, 3, 4]));
    const sameSource: any = new Float64Array(same.buffer, 0, 2);
    const sameResult: any = same.set(sameSource, 1);
    if (same[0] !== 1 || same[1] !== 1 || same[2] !== 2 || same[3] !== 4) return 1;
    if (sameResult !== undefined || sameResult === null) return 2;

    const wide: any = new Float64Array(identity(4));
    const packed: any = new Int8Array(identity([7, 8]));
    const differentResult: any = wide.set(packed, 1);
    if (wide[0] !== 0 || wide[1] !== 7 || wide[2] !== 8 || wide[3] !== 0) return 3;
    if (differentResult !== undefined || differentResult === null) return 4;
    return 0;
  }
`;

/** A getter abrupt completes after the earlier indexed writes, as specified. */
const ABRUPT_ORDER_CONTROL_SOURCE = `
  function identity(value: any): any { return value; }

  export function test(): number {
    const sample: any = new Float64Array(identity([1, 2, 3, 4]));
    const sentinel: any = {};
    const source: any = { length: 3, "0": 42 };
    Object.defineProperty(source, "1", {
      get: function(): number { throw sentinel; }
    });
    try {
      sample.set(source);
      return 1;
    } catch (error) {
      if (error !== sentinel) return 2;
    }
    if (sample[0] !== 42 || sample[1] !== 2 || sample[2] !== 3 || sample[3] !== 4) return 3;

    const symbolSample: any = new Float64Array(identity([1, 2]));
    try {
      symbolSample.set([9], Symbol("offset"));
      return 4;
    } catch (error) {
      if (!(error instanceof TypeError)) return 5;
    }
    if (symbolSample[0] !== 1 || symbolSample[1] !== 2) return 6;
    return 0;
  }
`;

const CONTROL_CASES = [
  {
    name: "dynamic constructor carriers preserve initial values, set writes, and undefined",
    source: CONSTRUCTOR_CONTROL_SOURCE,
    lanes: ["host", "standalone"],
  },
  {
    name: "mixed AnyValue constructor elements retain numeric/string/object conversions",
    source: MIXED_CARRIER_CONTROL_SOURCE,
    lanes: ["standalone"],
  },
  {
    name: "an array-like source is read by index",
    source: ARRAYLIKE_CONTROL_SOURCE,
    lanes: ["host", "standalone"],
  },
  {
    name: "same-buffer and different-kind copies preserve set semantics",
    source: BUFFER_COPY_CONTROL_SOURCE,
    lanes: ["host", "standalone"],
  },
  {
    name: "abrupt indexed access is catchable after partial writes and Symbol offset rejects",
    source: ABRUPT_ORDER_CONTROL_SOURCE,
    lanes: ["host", "standalone"],
  },
] as const;

describe("#5194 ES2015 standalone TypedArray.prototype.set slice A", () => {
  for (const { name, source, lanes } of CONTROL_CASES) {
    if (lanes.some((lane) => lane === "host")) {
      it(`host control: ${name}`, { timeout: TIMEOUT }, async () => {
        expect((await runControl(source, "host")).value).toBe(0);
      });
    }

    if (lanes.some((lane) => lane === "standalone")) {
      it(`standalone control: ${name}`, { timeout: TIMEOUT }, async () => {
        const outcome = await runControl(source, "standalone");
        expect(outcome.value).toBe(0);
        expect(outcome.imports).toEqual([]);
      });
    }
  }

  it("a string as the source is refused with a name", { timeout: TIMEOUT }, async () => {
    const source = `export function test(): number { const a: any = new Float64Array(3); a.set("678"); return a[0]; }`;
    await expect(runControl(source, "standalone")).rejects.toThrow("Not supported by js2: %TypedArray%.prototype.set");
  });
});
