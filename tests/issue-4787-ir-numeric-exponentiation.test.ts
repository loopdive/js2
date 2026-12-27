// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #4787 — bounded IR retirement checkpoint for exact numeric exponentiation.
// The positive denominator is deliberately explicit: every listed function
// must be emitted by IR, with the semantic math.pow provider attached, while
// unsupported shapes remain typed pre-claim controls.

import { afterEach, describe, expect, it, vi } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { compile, compileMulti, type CompileResult } from "../src/index.js";
import { lowerFunctionAstToIr } from "../src/ir/from-ast.js";
import { prepareIrRuntimeManifest } from "../src/ir/intrinsic-support.js";
import { forEachInstrDeep, type IrFunction, type IrInstrIntrinsic } from "../src/ir/nodes.js";
import { IR_MATH_METHOD_TABLE } from "../src/ir/realm/math-method-table.js";
import { ts } from "../src/ts-api.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";
const identities = createTestIrFunctionIdentityFactory("issue-4787-ir-numeric-exponentiation");

function expectSuccess(result: CompileResult, label: string): void {
  expect(
    result.success,
    `${label} failed:\n${result.errors.map((error) => `${error.severity}: ${error.message}`).join("\n")}`,
  ).toBe(true);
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

async function compileTracked(source: string, fileName: string, options: Parameters<typeof compile>[1] = {}) {
  return compile(source, { fileName, ...options });
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("#4787 exact numeric exponentiation IR checkpoint", () => {
  it("lowers the exact BinaryExpression through semantic math.pow and freezes its callable provider", () => {
    const analysis = analyzeSource(`
      export function pow(a: number, b: number): number { return (a + 1) ** (b - 1); }
    `);
    const declaration = analysis.sourceFile.statements.find(ts.isFunctionDeclaration);
    if (!declaration) throw new Error("missing pow declaration");

    const lowered = lowerFunctionAstToIr(declaration, {
      ownerUnitId: identities.next("pow").unitId,
      exported: true,
      checker: analysis.checker,
    }).main;
    const semantic = intrinsicInstructions(lowered);

    expect(semantic).toHaveLength(1);
    expect(semantic[0]).toMatchObject({
      id: "math.pow",
      version: 1,
      resultType: { kind: "val", val: { kind: "f64" } },
    });
    expect(lowered.blocks.flatMap((block) => block.instrs).filter((instr) => instr.kind === "call")).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ target: { name: expect.stringMatching(/^Math_/) } })]),
    );
    const instructions = lowered.blocks.flatMap((block) => block.instrs);
    const leftIndex = instructions.findIndex((instr) => instr.kind === "binary" && instr.op === "f64.add");
    const rightIndex = instructions.findIndex((instr) => instr.kind === "binary" && instr.op === "f64.sub");
    const powIndex = instructions.findIndex((instr) => instr.kind === "intrinsic" && instr.id === "math.pow");
    expect(leftIndex).toBeGreaterThanOrEqual(0);
    expect(rightIndex).toBeGreaterThan(leftIndex);
    expect(powIndex).toBeGreaterThan(rightIndex);

    const prepared = prepareIrRuntimeManifest({
      functions: [lowered],
      sourceFile: analysis.sourceFile.fileName,
      policy: { target: "host", backend: "wasmgc" },
    });
    if (!prepared) throw new Error("expected math.pow runtime manifest");
    expect(prepared.manifest.intrinsicUses).toEqual([
      expect.objectContaining({
        id: "math.pow",
        argumentTypes: [
          { kind: "val", val: { kind: "f64" } },
          { kind: "val", val: { kind: "f64" } },
        ],
      }),
    ]);
    expect(intrinsicInstructions(prepared.functions[0]!)[0]).toMatchObject({
      id: "math.pow",
      provider: {
        kind: "callable",
        target: { binding: { kind: "intrinsic", symbol: "math.pow" }, name: "Math_pow" },
      },
    });
    expect(IR_MATH_METHOD_TABLE.pow.intrinsic).toBe("math.pow");
  });

  it("excludes module-init, class-member, and multi-source units before the exact claim", async () => {
    const moduleResult = await compileTracked(
      `const initial: number = 2 ** 3; export function p(): number { return initial; }`,
      "issue-4787-module-init.ts",
    );
    expectSuccess(moduleResult, "module-init exclusion");

    const classResult = await compileTracked(
      `export class Box { power(a: number, b: number): number { return a ** b; } }`,
      "issue-4787-class.ts",
    );
    expectSuccess(classResult, "class-member exclusion");

    const multiResult = await compileMulti(
      {
        "main.ts": `import { helper } from "./helper"; export function p(a: number, b: number): number { return a ** b + helper(); }`,
        "helper.ts": `export function helper(): number { return 0; }`,
      },
      "main.ts",
      {},
    );
    expectSuccess(multiResult, "multi-source exclusion");
  });
});

describe("#4787 exact numeric exponentiation IR checkpoint", () => {
  itAnswersAsNode([
    [
      "eligible",
      `export function pow(a: number, b: number): number { return a ** b; }
export function nestedPow(a: number, b: number): number { return (a + 1) ** (b - 1); }`,
      { pow: [3, 3], nestedPow: [3, 3] },
    ],
    [
      "lowers the exact BinaryExpression through semantic math.pow and freezes its callable provider",
      "export function pow(a: number, b: number): number { return (a + 1) ** (b - 1); }",
      { pow: [3, 3] },
    ],
    [
      "matches direct JavaScript Math.pow edge behavior",
      "export function pow(a: number, b: number): number { return a ** b; }",
      { pow: [3, 3] },
    ],
    [
      "type-alias return",
      `type N = number;
       function helper(): N { return 2; }
       export function p(a: number, b: number): number { return helper() ** b; }`,
      { p: [3, 3] },
    ],
    [
      "overload implementation returning any",
      `function helper(x: number): number;
       function helper(x: number): any { return x; }
       export function p(a: number, b: number): number { return helper(a) ** b; }`,
      { p: [3, 3] },
    ],
    ["any", "export function p(a: any, b: number): number { return a ** b; }", { p: [3, 3] }],
    ["unknown", "export function p(a: unknown, b: number): number { return (a as number) ** b; }", { p: [3, 3] }],
    [
      "nested closure",
      "export function p(a: number, b: number): number { const f = () => a ** b; return f(); }",
      { p: [3, 3] },
    ],
    [
      "excludes module-init, class-member, and multi-source units before the exact claim",
      "const initial: number = 2 ** 3; export function p(): number { return initial; }",
      { p: [] },
    ],
  ]);
});
