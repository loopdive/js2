// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { compile, type CompileResult } from "../src/index.js";
import { lowerFunctionAstToIr } from "../src/ir/from-ast.js";
import { prepareIrRuntimeManifest } from "../src/ir/intrinsic-support.js";
import { forEachInstrDeep, type IrFunction, type IrInstrIntrinsic } from "../src/ir/nodes.js";
import { buildImports } from "../src/runtime.js";
import { ts } from "../src/ts-api.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("issue-5114-ir-math-expm1");

function adjacent(value: number, direction: 1n | -1n): number {
  if (Number.isNaN(value) || value === Number.POSITIVE_INFINITY || value === Number.NEGATIVE_INFINITY) return value;
  if (value === 0) return direction === 1n ? Number.MIN_VALUE : -Number.MIN_VALUE;
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  view.setFloat64(0, value);
  const step = value > 0 ? direction : -direction;
  view.setBigUint64(0, view.getBigUint64(0) + step);
  return view.getFloat64(0);
}

function nextUp(value: number): number {
  return adjacent(value, 1n);
}

function nextDown(value: number): number {
  return adjacent(value, -1n);
}

function ulpDistance(left: number, right: number): bigint {
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  view.setFloat64(0, left);
  const leftBits = view.getBigUint64(0);
  view.setFloat64(0, right);
  const rightBits = view.getBigUint64(0);
  return leftBits >= rightBits ? leftBits - rightBits : rightBits - leftBits;
}

function intrinsicInstructions(fn: IrFunction): IrInstrIntrinsic[] {
  const instructions: IrInstrIntrinsic[] = [];
  for (const block of fn.blocks) {
    for (const root of block.instrs) {
      forEachInstrDeep(root, (instr) => {
        if (instr.kind === "intrinsic") instructions.push(instr);
      });
    }
  }
  return instructions;
}

function expectSuccess(result: CompileResult): void {
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
}

async function instantiate(result: CompileResult): Promise<Record<string, unknown>> {
  const imports = buildImports(result.imports, undefined, result.stringPool);
  const { instance } = await WebAssembly.instantiate(result.binary, imports);
  const exports = instance.exports as Record<string, unknown>;
  (imports as { setExports?: (value: Record<string, unknown>) => void }).setExports?.(exports);
  return exports;
}

const exclusionCases = [
  [
    "shadowed Math",
    `export function f(x: number): number {
      const Math: number = x;
      // @ts-expect-error #5114 shadowed Math is intentionally not ambient.
      return Math.expm1(x);
    }`,
  ],
  ["aliased expm1", `const minusOne = Math.expm1; export function f(x: number): number { return minusOne(x); }`],
  ["optional invocation", `export function f(x: number): number { return Math.expm1?.(x); }`],
  ["optional receiver", `export function f(x: number): number { return Math?.expm1(x); }`],
  ["spread argument", `export function f(x: number): number { return Math.expm1(...([x] as [number])); }`],
  [
    "non-number argument",
    `export function f(): number {
      const text: string = "1";
      return Math.expm1(text as never);
    }`,
  ],
] as const;

describe("#5114 exact ambient Math.expm1 IR ownership", () => {
  it.each([
    ["host", undefined],
    ["standalone", "standalone" as const],
  ])("runs the exact one-number call on the %s target", async (_label, target) => {
    const result = await compile(`export function expm1(value: number): number { return Math.expm1(value); }`, {
      fileName: `issue-5114-${_label}.ts`,
      ...(target === undefined ? {} : { target }),
      emitWat: true,
    });
    expectSuccess(result);
    expect(result.wat).toContain("$Math_expm1");
    expect(result.wat).toContain("$Math_exp");

    const expm1 = (await instantiate(result)).expm1 as (value: number) => number;
    expect(Object.is(expm1(-0), -0)).toBe(true);
    expect(expm1(0)).toBe(0);
    expect(expm1(Number.NEGATIVE_INFINITY)).toBe(-1);
    expect(expm1(Number.POSITIVE_INFINITY)).toBe(Number.POSITIVE_INFINITY);
    expect(Math.abs(expm1(1e-7) - Math.expm1(1e-7))).toBeLessThanOrEqual(1e-22);
    if (target === "standalone") {
      expect(WebAssembly.Module.imports(new WebAssembly.Module(result.binary))).toEqual([]);
      expect(result.imports).toEqual([]);
    } else {
      expect(result.imports.filter((descriptor) => descriptor.name.startsWith("Math_"))).toEqual([]);
    }
  });

  it("attaches Math_expm1", () => {
    const analysis = analyzeSource(`export function expm1(value: number): number { return Math.expm1(value); }`);
    const declaration = analysis.sourceFile.statements.find(ts.isFunctionDeclaration);
    if (!declaration) throw new Error("missing expm1 declaration");

    const lowered = lowerFunctionAstToIr(declaration, {
      ownerUnitId: identities.next("expm1").unitId,
      exported: true,
    }).main;
    const semantic = intrinsicInstructions(lowered);
    expect(semantic.map((instr) => instr.id)).toEqual(["math.expm1"]);
    expect(semantic[0]?.provider).toBeUndefined();

    const prepared = prepareIrRuntimeManifest({
      functions: [lowered],
      sourceFile: analysis.sourceFile.fileName,
      policy: { target: "standalone", backend: "wasmgc" },
    });
    if (!prepared) throw new Error("expected a non-empty runtime manifest");

    expect(prepared.manifest.intrinsicUses.map((use) => use.id)).toEqual(["math.expm1"]);
    expect(prepared.manifest.features).toEqual(["math.expm1"]);
    expect(prepared.manifest.hostCapabilities).toEqual([]);
    expect(prepared.manifest.providers).toEqual([
      expect.objectContaining({
        id: "selfhost.math.expm1",
        feature: "math.expm1",
        dependencies: [],
        implementation: { kind: "self-hosted", symbol: "Math_expm1" },
      }),
    ]);
    expect(intrinsicInstructions(prepared.functions[0]!)[0]?.provider).toMatchObject({
      kind: "callable",
      target: { name: "Math_expm1", binding: { kind: "intrinsic", symbol: "math.expm1" } },
    });
  });

  it("answers what Node answers where the answer is exact", async () => {
    const result = await compile(`export function expm1(value: number): number { return Math.expm1(value); }`, {
      fileName: "issue-5114-exact.ts",
    });
    expectSuccess(result);
    const expm1 = (await instantiate(result)).expm1 as (value: number) => number;
    const exact = [Number.NaN, Number.NEGATIVE_INFINITY, -Number.MAX_VALUE, -0, 0, 709.8, Number.MAX_VALUE, Infinity];
    for (const value of exact) expect(expm1(value), String(value)).toBe(Math.expm1(value));
  });

  it("stays close to what Node answers for every other value", async () => {
    const result = await compile(`export function expm1(value: number): number { return Math.expm1(value); }`, {
      fileName: "issue-5114-native-oracle.ts",
    });
    expectSuccess(result);
    const expm1 = (await instantiate(result)).expm1 as (value: number) => number;

    const threshold = 1e-5;
    for (const value of [-nextDown(threshold), -1e-7, -Number.MIN_VALUE, Number.MIN_VALUE, 1e-7, nextDown(threshold)]) {
      const actual = expm1(value);
      const expected = Math.expm1(value);
      const absoluteError = Math.abs(actual - expected);
      const relativeError = absoluteError / Math.max(Math.abs(expected), Number.MIN_VALUE);
      expect(absoluteError, `Taylor absolute error for ${value}`).toBeLessThanOrEqual(3e-21);
      expect(relativeError, `Taylor relative error for ${value}`).toBeLessThanOrEqual(3e-16);
      expect(ulpDistance(actual, expected), `Taylor ULP distance for ${value}`).toBeLessThanOrEqual(2n);
    }

    for (const value of [-nextUp(threshold), -threshold, threshold, nextUp(threshold)]) {
      const actual = expm1(value);
      const expected = Math.expm1(value);
      const absoluteError = Math.abs(actual - expected);
      const relativeError = absoluteError / Math.max(Math.abs(expected), Number.MIN_VALUE);
      expect(absoluteError, `threshold absolute error for ${value}`).toBeLessThanOrEqual(2e-16);
      expect(relativeError, `threshold relative error for ${value}`).toBeLessThanOrEqual(2e-11);
      expect(ulpDistance(actual, expected), `threshold ULP distance for ${value}`).toBeLessThanOrEqual(100_000n);
    }

    for (const value of [-709, -20, -2.5, -1, -0.1, 0.1, 0.346574, 1, 2.5, 20, 709]) {
      const actual = expm1(value);
      const expected = Math.expm1(value);
      const absoluteError = Math.abs(actual - expected);
      const scale = Math.max(Math.abs(expected), Number.MIN_VALUE);
      expect(absoluteError / scale, `general relative error for ${value}`).toBeLessThanOrEqual(3e-8);
      expect(absoluteError, `general scaled absolute error for ${value}`).toBeLessThanOrEqual(3e-8 * scale);
      expect(ulpDistance(actual, expected), `general ULP distance for ${value}`).toBeLessThanOrEqual(200_000_000n);
    }
  });

  it.each(exclusionCases)("compiles a program with %s", async (_label, source) => {
    const result = await compile(source, { fileName: `issue-5114-${_label.replaceAll(" ", "-")}.ts` });
    expectSuccess(result);
  });
});
