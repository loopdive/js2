// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { lowerFunctionAstToIr } from "../src/ir/from-ast.js";
import { lowerIrFunctionToWasm, type IrLowerResolver } from "../src/ir/lower.js";
import { type IrFunction } from "../src/ir/nodes.js";
import { ts } from "../src/ts-api.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

const identities = createTestIrFunctionIdentityFactory("issue-5126-ir-math-imul");
const SOURCE = `export function imul(left: number, right: number): number { return Math.imul(left, right); }`;

function lowerSource(): IrFunction {
  const analysis = analyzeSource(SOURCE);
  const declaration = analysis.sourceFile.statements.find(ts.isFunctionDeclaration);
  if (!declaration) throw new Error("missing imul declaration");
  return lowerFunctionAstToIr(declaration, {
    ownerUnitId: identities.next("imul").unitId,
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

describe("#5126 exact ambient Math.imul IR ownership", () => {
  it("fails loudly on a malformed backend composite", () => {
    const lowered = lowerSource();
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
});

describe("#5126 exact ambient Math.imul IR ownership", () => {
  itAnswersAsNode([
    [
      "source",
      "export function imul(left: number, right: number): number { return Math.imul(left, right); }",
      { imul: [3, 3] },
    ],
    [
      "composition",
      `export function add(left: number, right: number): number { return Math.imul(left, right) + 1; }
export function nested(left: number, right: number): number { return Math.imul(Math.imul(left, right), 3); }
export function clz(left: number, right: number): number { return Math.clz32(Math.imul(left, right)); }
export function unsigned(left: number, right: number): number { return Math.imul(left, right) >>> 0; }`,
      { add: [3, 3], nested: [3, 3], clz: [3, 3], unsigned: [3, 3] },
    ],
    [
      "aliased imul",
      "const imul = Math.imul; export function f(x: number, y: number): number { return imul(x, y); }",
      { f: [3, 3] },
    ],
    [
      "optional invocation",
      "export function f(x: number, y: number): number { return Math.imul?.(x, y); }",
      { f: [3, 3] },
    ],
    [
      "non-number argument",
      `export function f(y: number): number {
      const text: string = "2";
      return Math.imul(text as never, y);
    }`,
      { f: [3] },
    ],
    [
      "refuses spread arguments before claim, and the call does not compile natively (#7890)",
      "export function f(x: number, y: number): number { return Math.imul(...([x, y] as [number, number])); }",
      { f: [3, 3] },
    ],
  ]);
});
