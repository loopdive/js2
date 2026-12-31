// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { lowerFunctionAstToIr } from "../src/ir/from-ast.js";
import { prepareIrRuntimeManifest } from "../src/ir/intrinsic-support.js";
import { forEachInstrDeep, type IrFunction, type IrInstrIntrinsic } from "../src/ir/nodes.js";
import { ts } from "../src/ts-api.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { expectAnswerAsNode, itAnswersAsNode } from "./helpers/answers-as-node.js";

const identities = createTestIrFunctionIdentityFactory("issue-5133-ir-math-sign");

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

describe("#5133 exact ambient Math.sign IR ownership", () => {
  it("attaches one dependency-free host-free Math_sign provider", () => {
    const analysis = analyzeSource(`export function sign(value: number): number { return Math.sign(value); }`);
    const declaration = analysis.sourceFile.statements.find(ts.isFunctionDeclaration);
    if (!declaration) throw new Error("missing sign declaration");

    const lowered = lowerFunctionAstToIr(declaration, {
      ownerUnitId: identities.next("sign").unitId,
      exported: true,
    }).main;
    const semantic = intrinsicInstructions(lowered);
    expect(semantic.map((instr) => instr.id)).toEqual(["math.sign"]);
    expect(semantic[0]?.args).toHaveLength(1);
    expect(semantic[0]?.provider).toBeUndefined();

    const prepared = prepareIrRuntimeManifest({
      functions: [lowered],
      sourceFile: analysis.sourceFile.fileName,
      policy: { target: "standalone", backend: "wasmgc" },
    });
    if (!prepared) throw new Error("expected a non-empty runtime manifest");

    expect(prepared.manifest.intrinsicUses.map((use) => use.id)).toEqual(["math.sign"]);
    expect(prepared.manifest.features).toEqual(["math.sign"]);
    expect(prepared.manifest.hostCapabilities).toEqual([]);
    expect(prepared.manifest.providers).toEqual([
      expect.objectContaining({
        id: "selfhost.math.sign",
        feature: "math.sign",
        dependencies: [],
        implementation: { kind: "self-hosted", symbol: "Math_sign" },
      }),
    ]);
    expect(intrinsicInstructions(prepared.functions[0]!)[0]?.provider).toMatchObject({
      kind: "callable",
      target: { name: "Math_sign", binding: { kind: "intrinsic", symbol: "math.sign" } },
    });
  });
});

describe("#5133 exact ambient Math.sign IR ownership", () => {
  itAnswersAsNode([
    [
      "claims the exact one-number call on the host target",
      "export function sign(value: number): number { return Math.sign(value); }",
      [
        ["sign", -2.5],
        ["sign", NaN],
        ["sign", -Infinity],
        ["sign", -1.7976931348623157e308],
        ["sign", -1],
        ["sign", -5e-324],
        ["sign", -0],
        ["sign", 0],
        ["sign", 5e-324],
        ["sign", 1],
        ["sign", 1.7976931348623157e308],
        ["sign", Infinity],
      ],
    ],
    [
      "rejects aliased sign before claim",
      "const sign = Math.sign; export function f(x: number): number { return sign(x); }",
      { f: [-2.5] },
    ],
    [
      "rejects optional invocation before claim",
      "export function f(x: number): number { return Math.sign?.(x); }",
      { f: [-2.5] },
    ],
    [
      "rejects optional receiver before claim",
      "export function f(x: number): number { return Math?.sign(x); }",
      { f: [-2.5] },
    ],
    [
      "rejects spread argument before claim",
      "export function f(x: number): number { return Math.sign(...([x] as [number])); }",
      { f: [-2.5] },
    ],
    [
      "rejects non-number argument before claim",
      `export function f(): number {
      const text: string = "1";
      return Math.sign(text as never);
    }`,
      { f: [] },
    ],
  ]);

  it("a local number named Math has no sign", () =>
    expectAnswerAsNode(
      "export function f(x: number): number { const Math: number = x; return Math.sign(x); }",
      "f",
      [-2.5],
      {
        skipSemanticDiagnostics: true,
      },
    ));
});
