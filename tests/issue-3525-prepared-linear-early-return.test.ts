// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { verifyIrFunction } from "../src/ir/verify.js";
import { verifyIrBackendLegality } from "../src/ir/analysis/backend-legality.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irVal, type IrFunction, type IrInstr, type IrValueId } from "../src/ir/nodes.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const APPLICATION: Record<string, string> = {
  "./model.ts": "export function polynomial(x: number, target: number): number {\n  return x * x - target;\n}\n",
  "./metrics.ts": "export function absolute(value: number): number {\n  return value < 0 ? -value : value;\n}\n",
  "./solver.ts":
    'import { polynomial } from "./model";\nimport { absolute } from "./metrics";\nexport function bisect(target: number, lo: number, hi: number, tolerance: number, maxIterations: number): number {\n  if (tolerance <= 0 || maxIterations <= 0 || lo >= hi) return -1;\n  let left = polynomial(lo, target);\n  const right = polynomial(hi, target);\n  if (left === 0) return lo;\n  if (right === 0) return hi;\n  if (left * right > 0) return -1;\n  let count = 0;\n  while (count < maxIterations) {\n    const mid = (lo + hi) / 2;\n    const value = polynomial(mid, target);\n    if (absolute(value) <= tolerance || (hi - lo) / 2 <= tolerance) return mid;\n    if (left * value > 0) {\n      lo = mid;\n      left = value;\n    } else {\n      hi = mid;\n    }\n    count = count + 1;\n  }\n  return (lo + hi) / 2;\n}\n',
  "./entry.ts":
    'import { bisect } from "./solver";\nimport { polynomial } from "./model";\nexport function estimate(target: number, lo: number, hi: number, tolerance: number, maxIterations: number): number {\n  return bisect(target, lo, hi, tolerance, maxIterations);\n}\nexport function residual(x: number, target: number): number {\n  return polynomial(x, target);\n}\n',
};
const APPLICATION_CALLS = [
  {
    id: "sqrt2",
    name: "estimate",
    args: [2, 0, 2, 1e-10, 80],
  },
  {
    id: "sqrt49",
    name: "estimate",
    args: [49, 0, 10, 1e-10, 80],
  },
  {
    id: "sqrtQuarter",
    name: "estimate",
    args: [0.25, 0, 1, 1e-10, 80],
  },
  {
    id: "sqrtMillion",
    name: "estimate",
    args: [1000000, 0, 2000, 1e-10, 80],
  },
  {
    id: "invalidBracket",
    name: "estimate",
    args: [4, 3, 5, 1e-10, 80],
  },
  {
    id: "limitedTwo",
    name: "estimate",
    args: [2, 0, 2, 1e-10, 2],
  },
  {
    id: "exactResidual",
    name: "residual",
    args: [3, 9],
  },
  {
    id: "dynamicResidual",
    name: "residual",
    args: [2, 2],
  },
];
// Independently frozen native/math oracle, before any compiler application results.
const APPLICATION_VALUES = [1.4142135623842478, 7.000000000043656, 0.5, 1000, -1, 1.25, 0, 2];
type Call = { name: string; args: number[] };
function native(files: Record<string, string>, calls: readonly Call[]): number[] {
  const dir = mkdtempSync(join(tmpdir(), "ir-return-native-"));
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    writeFileSync(
      join(dir, "run.mjs"),
      `import * as entry from './entry.ts';console.log(JSON.stringify(${JSON.stringify(calls)}.map(c=>entry[c.name](...c.args))));`,
    );
    return childValues(dir, join(dir, "run.mjs"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
function childValues(dir: string, script: string): number[] {
  const child = spawnSync(process.execPath, ["--import", "tsx", script], {
    cwd: join(import.meta.dirname, ".."),
    encoding: "utf8",
  });
  expect(child.error).toBeUndefined();
  expect(child.signal).toBeNull();
  expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(0);
  expect(child.stderr).toBe("");
  const values: unknown = JSON.parse(child.stdout);
  expect(Array.isArray(values)).toBe(true);
  if (!Array.isArray(values)) throw new Error(`non-array child output in ${dir}`);
  return values;
}
function valuesEqual(actual: readonly unknown[], expected: readonly unknown[]) {
  expect(actual).toHaveLength(expected.length);
  for (let i = 0; i < expected.length; i++) expect(Object.is(actual[i], expected[i]), `call ${i}`).toBe(true);
}
const identities = createTestIrFunctionIdentityFactory("prepared-linear-early-return");
const i32 = irVal({ kind: "i32" });
const f64 = irVal({ kind: "f64" });
function nestedReturn(result: "value" | "void", operand: "i32" | "f64" | "null"): IrFunction {
  const builder = new IrFunctionBuilder(
    identities.next(`nested-${result}-${operand}`),
    result === "value" ? [i32] : [],
  );
  builder.openBlock();
  const cond = builder.emitConst({ kind: "i32", value: 1 }, i32);
  let value: IrValueId | null = null;
  if (operand !== "null")
    value = builder.emitConst(
      operand === "i32" ? { kind: "i32", value: 7 } : { kind: "f64", value: 7 },
      operand === "i32" ? i32 : f64,
    );
  const early: IrInstr = { kind: "early.return", value, result: null, resultType: null };
  builder.emitIfStmt({ cond, then: [early], else: [] });
  builder.terminate({ kind: "return", values: result === "value" ? [cond] : [] });
  return builder.finish();
}
afterEach(async () => {
  await setImmediate();
});
describe("#3525 genuine prepared Linear early returns", () => {
  it("matches the independent native eight-call oracle", () => {
    const values = native(APPLICATION, APPLICATION_CALLS);
    valuesEqual(values, APPLICATION_VALUES);
    for (const [index, root] of [Math.sqrt(2), 7, 0.5, 1000].entries())
      expect(Math.abs(values[index]! - root)).toBeLessThanOrEqual(1e-10);
    expect(values[4]).toBe(-1);
    expect(values[5]).toBe(1.25);
    expect(Object.is(values[6], 0)).toBe(true);
  });
  it("accepts healthy deeply nested value and void return controls independently of legality", () => {
    for (const fn of [nestedReturn("value", "i32"), nestedReturn("void", "null")]) {
      expect(verifyIrFunction(fn)).toEqual([]);
      expect(verifyIrBackendLegality(fn, "linear")).toEqual([]);
      expect(verifyIrBackendLegality(fn, "wasmgc")).toEqual([]);
    }
  });
  for (const control of [
    { result: "value", operand: "null", message: "early.return arity 0 != declared result arity 1" },
    { result: "void", operand: "i32", message: "early.return arity 1 != declared result arity 0" },
    { result: "value", operand: "f64", message: "early.return value type f64 not assignable to declared result i32" },
  ] as const) {
    it(`deep verifier rejects ${control.operand} operand in ${control.result} return despite legality admission`, () => {
      const fn = nestedReturn(control.result, control.operand);
      expect(verifyIrBackendLegality(fn, "linear")).toEqual([]);
      expect(verifyIrFunction(fn)).toContainEqual(
        expect.objectContaining({ message: control.message, func: fn.name, block: 0, demote: true }),
      );
    });
  }
  it("retains unrelated Linear type refusal and non-Linear early-return refusal", () => {
    const builder = new IrFunctionBuilder(identities.next("externref-refusal"), []);
    builder.addParam("input", irVal({ kind: "externref" }));
    builder.openBlock();
    builder.terminate({ kind: "return", values: [] });
    expect(verifyIrBackendLegality(builder.finish(), "linear").some((error) => error.message.includes("extern"))).toBe(
      true,
    );
    const fn = nestedReturn("value", "i32");
    expect(verifyIrBackendLegality(fn, "bytecode").some((error) => error.message.includes("early.return"))).toBe(true);
  });
});
