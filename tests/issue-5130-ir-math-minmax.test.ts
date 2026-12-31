// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { compile, type CompileResult } from "../src/index.js";
import { lowerFunctionAstToIr } from "../src/ir/from-ast.js";
import { lowerIrFunctionToWasm, type IrLowerResolver } from "../src/ir/lower.js";
import { type IrFunction } from "../src/ir/nodes.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { buildImports } from "../src/runtime.js";
import { ts } from "../src/ts-api.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("issue-5130-ir-math-minmax");
const SOURCE = `
  export function min2(left: number, right: number): number { return Math.min(left, right); }
  export function max2(left: number, right: number): number { return Math.max(left, right); }
`;

const EDGE_PAIRS = [
  [3, 7],
  [-5, -2],
  [Number.NEGATIVE_INFINITY, 1],
  [Number.POSITIVE_INFINITY, -1],
  [Number.NaN, 1],
  [1, Number.NaN],
  [0, -0],
  [-0, 0],
  [-0, -0],
  [0, 0],
  [Number.MAX_VALUE, -Number.MAX_VALUE],
] as const;

function expectSuccess(result: CompileResult): void {
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
}

async function instantiate(result: CompileResult): Promise<Record<string, unknown>> {
  const imports = result.importObject ?? buildImports(result.imports, undefined, result.stringPool);
  const { instance } = await WebAssembly.instantiate(result.binary, imports);
  const exports = instance.exports as Record<string, unknown>;
  (imports as { setExports?: (value: Record<string, unknown>) => void }).setExports?.(exports);
  return exports;
}

function lowerSource(method: "max" | "min"): IrFunction {
  const analysis = analyzeSource(
    `export function ${method}(left: number, right: number): number { return Math.${method}(left, right); }`,
  );
  const declaration = analysis.sourceFile.statements.find(ts.isFunctionDeclaration);
  if (!declaration) throw new Error(`missing ${method} declaration`);
  return lowerFunctionAstToIr(declaration, {
    ownerUnitId: identities.next(method).unitId,
    exported: true,
  }).main;
}

function minimalResolver(): IrLowerResolver {
  let nextType = 0;
  return {
    resolveFunc: () => 0,
    resolveGlobal: () => {
      throw new Error("resolveGlobal not used in this test");
    },
    resolveType: () => {
      throw new Error("resolveType not used in this test");
    },
    internFuncType: () => nextType++,
  };
}

function expectSameNumber(actual: number, expected: number): void {
  expect(Object.is(actual, expected), `expected ${String(expected)}, received ${String(actual)}`).toBe(true);
}

const exclusionCases = [
  ["zero arguments", "return Math.min();"],
  ["one argument", "return Math.min(x);"],
  ["three arguments", "return Math.min(x, y, x);"],
  ["aliased method", "const min = Math.min; return min(x, y);"],
  ["optional invocation", "return Math.min?.(x, y);"],
  ["spread arguments", "return Math.min(...([x, y] as [number, number]));"],
  ["non-number argument", 'const text: string = "2"; return Math.min(text as never, y);'],
] as const;

describe("#5130 exact ambient binary Math.min/max IR ownership", () => {
  it.each([
    ["host", undefined],
    ["standalone", "standalone" as const],
  ])("runs both calls on the %s target", async (label, target) => {
    const result = await compile(SOURCE, {
      fileName: `issue-5130-${label}.ts`,
      ...(target === undefined ? {} : { target }),
      emitWat: true,
    });
    expectSuccess(result);
    expect(result.wat).toContain("f64.min");
    expect(result.wat).toContain("f64.max");
    expect(result.wat).not.toContain("$Math_min");
    expect(result.wat).not.toContain("$Math_max");

    const exports = await instantiate(result);
    const min2 = exports.min2 as (left: number, right: number) => number;
    const max2 = exports.max2 as (left: number, right: number) => number;
    for (const [left, right] of EDGE_PAIRS) {
      expectSameNumber(min2(left, right), Math.min(left, right));
      expectSameNumber(max2(left, right), Math.max(left, right));
    }
    if (target === "standalone") {
      expect(WebAssembly.Module.imports(new WebAssembly.Module(result.binary))).toEqual([]);
      expect(result.imports).toEqual([]);
    } else {
      expect(result.imports.filter((descriptor) => descriptor.name.startsWith("Math_"))).toEqual([]);
    }
  });

  it("evaluates both arguments once in source order before observing a left NaN", async () => {
    const source = `
      let trace: number = 0;
      function left(): number {
        trace = trace * 10 + 1;
        return 0 / 0;
      }
      function right(): number {
        trace = trace * 10 + 2;
        return 7;
      }
      export function order(): number {
        trace = 0;
        const result: number = Math.min(left(), right());
        return result !== result ? trace : -1;
      }
    `;
    const result = await compile(source, { fileName: "issue-5130-order.ts" });
    expectSuccess(result);
    const exports = await instantiate(result);
    expect((exports.order as () => number)()).toBe(12);
  });

  it("composes min and max", async () => {
    const source = `
      export function clamp(value: number, low: number, high: number): number {
        return Math.max(low, Math.min(value, high));
      }
      export function zeroSign(left: number, right: number): number {
        return 1 / Math.min(left, right) + 1 / Math.max(left, right);
      }
    `;
    const result = await compile(source, { fileName: "issue-5130-composition.ts" });
    expectSuccess(result);
    const exports = await instantiate(result);
    expect((exports.clamp as (value: number, low: number, high: number) => number)(9, 1, 5)).toBe(5);
    expect((exports.zeroSign as (left: number, right: number) => number)(0, -0)).toBeNaN();
  });

  it.each(["min", "max"] as const)(
    "%s answers what Node answers for NaN, infinities and signed zeros",
    async (name) => {
      const result = await compile(SOURCE, { fileName: "issue-5130-values.ts" });
      expectSuccess(result);
      const answer = (await instantiate(result))[`${name}2`] as (left: number, right: number) => number;
      for (const [left, right] of EDGE_PAIRS) expectSameNumber(answer(left, right), Math[name](left, right));
    },
  );

  it("fails loudly on a malformed backend composite", () => {
    const lowered = lowerSource("min");
    const malformed = {
      ...lowered,
      blocks: lowered.blocks.map((block) => ({
        ...block,
        instrs: block.instrs.map((instr) =>
          instr.kind === "intrinsic"
            ? { ...instr, provider: { kind: "backend-composite", operation: "math.unknown" } }
            : instr,
        ),
      })),
    } as unknown as IrFunction;
    expect(() => lowerIrFunctionToWasm(malformed, minimalResolver())).toThrowError(/unsupported backend composite/);
  });

  it.each([
    ["min", "max"],
    ["max", "min"],
  ] as const)("rejects a math.%s intrinsic carrying the math.%s composite", (intrinsic, operation) => {
    const lowered = lowerSource(intrinsic);
    const malformed = {
      ...lowered,
      blocks: lowered.blocks.map((block) => ({
        ...block,
        instrs: block.instrs.map((instr) =>
          instr.kind === "intrinsic"
            ? { ...instr, provider: { kind: "backend-composite", operation: `math.${operation}` } }
            : instr,
        ),
      })),
    } as unknown as IrFunction;
    expect(verifyIrFunction(malformed).map((error) => error.message)).toContain(
      `math.${intrinsic} backend composite provider must use math.${intrinsic}, got math.${operation}`,
    );
  });

  it.each(exclusionCases)("compiles a program with %s", async (label, body) => {
    const source = `export function f(x: number, y: number): number { ${body} }`;
    const result = await compile(source, {
      fileName: `issue-5130-${label.replaceAll(" ", "-")}.ts`,
      target: "standalone",
    });
    expectSuccess(result);
  });
});
