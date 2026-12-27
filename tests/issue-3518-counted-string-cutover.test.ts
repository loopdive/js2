// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, describe, expect, it, vi } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { TsCheckerOracle } from "../src/checker/oracle.js";
import { planCountedStringAppend } from "../src/ir/analysis/counted-string-append.js";
import type { IrCountedStringAppendLoweringPlan } from "../src/ir/ast-lowering-plans.js";
import { irIntrinsicFuncRef } from "../src/ir/callable-bindings.js";
import { createIrCountedStringAppendSiteId } from "../src/ir/strings/counted-string-append-provenance.js";
import { lowerFunctionAstToIr } from "../src/ir/from-ast.js";
import { buildIrUnitInventory, type IrSourceId, type IrUnitId } from "../src/ir/identity.js";
import { buildIrPlanningIdentityContext, requireIrPlanningSourceId } from "../src/ir/planning-identity.js";
import { IR_STRING_REPEAT_FN } from "../src/ir/string-runtime.js";
import { ts } from "../src/ts-api.js";

function exactFunction(sourceFile: ts.SourceFile): ts.FunctionDeclaration {
  const declaration = sourceFile.statements.find(ts.isFunctionDeclaration);
  if (!declaration?.body) throw new Error("counted-string fixture lost its bodyful function");
  return declaration;
}

function exactLoop(declaration: ts.FunctionDeclaration): ts.ForStatement {
  let loop: ts.ForStatement | undefined;
  const visit = (node: ts.Node): void => {
    if (loop || (node !== declaration && ts.isFunctionLike(node))) return;
    if (ts.isForStatement(node)) {
      loop = node;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(declaration);
  if (!loop) throw new Error("counted-string fixture lost its loop");
  return loop;
}

function fixture(
  tripCount: number,
  fragmentExpression = '"xy"',
  declarations = "",
): {
  readonly checker: ts.TypeChecker;
  readonly oracle: TsCheckerOracle;
  readonly declaration: ts.FunctionDeclaration;
  readonly ownerUnitId: IrUnitId;
  readonly identityContext: ReturnType<typeof buildIrPlanningIdentityContext>;
  readonly loweringPlan: IrCountedStringAppendLoweringPlan;
} {
  const { sourceFile, checker } = analyzeSource(
    `
      export function test(): string {
        let value = "seed";
        ${declarations}
        for (let index = 0; index < ${tripCount}; index++) value = value + ${fragmentExpression};
        return value;
      }
    `,
    `issue-3518-counted-string-${tripCount}.ts`,
  );
  const oracle = new TsCheckerOracle(checker);
  const declaration = exactFunction(sourceFile);
  const loop = exactLoop(declaration);
  const syntaxPlan = planCountedStringAppend({ checker, oracle }, loop);
  if (!syntaxPlan || syntaxPlan.tripCount !== tripCount) throw new Error("fixture lost its exact counted proof");
  const identityContext = buildIrPlanningIdentityContext(
    buildIrUnitInventory([sourceFile], { entrySource: sourceFile }),
  );
  const ownerUnitId = identityContext.unitIdByDeclaration.get(declaration);
  if (!ownerUnitId) throw new Error("fixture lost its exact owner UnitId");
  const sourceId = requireIrPlanningSourceId(identityContext, sourceFile);
  const loweringPlan = Object.freeze({
    ownerUnitId,
    sourceId,
    siteId: createIrCountedStringAppendSiteId({
      sourceId,
      ownerUnitId,
      loopStart: loop.getStart(sourceFile),
      loopEnd: loop.getEnd(),
    }),
    sourceFile,
    syntaxPlan,
    provider: irIntrinsicFuncRef(IR_STRING_REPEAT_FN),
  });
  return { checker, oracle, declaration, ownerUnitId, identityContext, loweringPlan };
}

function lowerCounted(tripCount: number, fragmentExpression?: string, declarations?: string) {
  const exact = fixture(tripCount, fragmentExpression, declarations);
  const lowered = lowerFunctionAstToIr(exact.declaration, {
    ownerUnitId: exact.ownerUnitId,
    exported: true,
    checker: exact.checker,
    oracle: exact.oracle,
    identityContext: exact.identityContext,
    resolver: { resolveString: () => ({ kind: "externref" }) },
    returnTypeOverride: { kind: "string" },
    countedStringAppends: new Map([[exact.loweringPlan.syntaxPlan.loop, exact.loweringPlan]]),
  });
  return {
    exact,
    lowered,
    instructions: lowered.main.blocks.flatMap((block) => block.instrs),
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("#3518 Transaction B2 counted-string Prepared cutover", () => {
  it("emits the exact zero, one, and aggregate instruction shapes", () => {
    const zero = lowerCounted(0);
    expect(zero.instructions.filter((instruction) => instruction.kind === "string.repeat")).toHaveLength(0);
    expect(zero.instructions.filter((instruction) => instruction.kind === "string.concat")).toHaveLength(0);
    expect(zero.lowered.countedStringAppendPlans).toEqual([zero.exact.loweringPlan]);
    expect(zero.exact.loweringPlan.siteId).toMatch(/^ir-counted-string-append-site:v1:/);

    const one = lowerCounted(1);
    expect(one.instructions.filter((instruction) => instruction.kind === "string.repeat")).toHaveLength(0);
    expect(one.instructions.filter((instruction) => instruction.kind === "string.concat")).toHaveLength(1);
    expect(one.lowered.countedStringAppendPlans).toEqual([one.exact.loweringPlan]);
    expect(one.exact.loweringPlan.siteId).toMatch(/^ir-counted-string-append-site:v1:/);

    const aggregate = lowerCounted(3);
    expect(aggregate.instructions.filter((instruction) => instruction.kind === "string.repeat")).toHaveLength(1);
    expect(aggregate.instructions.filter((instruction) => instruction.kind === "string.concat")).toHaveLength(1);
    expect(
      aggregate.instructions.find((instruction) => instruction.kind === "string.repeat")?.countedStringAppendSite,
    ).toBe(aggregate.exact.loweringPlan.siteId);
    expect(
      aggregate.instructions.find((instruction) => instruction.kind === "string.repeat")?.countedStringAppendTripCount,
    ).toBe(3);
    expect(aggregate.lowered.main.blocks).toHaveLength(1);
    expect(aggregate.lowered.countedStringAppendPlans).toEqual([aggregate.exact.loweringPlan]);
  });

  it("canonicalizes const aliases to a bounded literal proof and keeps oversized results generic", () => {
    const alias = lowerCounted(3, "fragment", 'const fragment = "xy";');
    const repeat = alias.instructions.find((instruction) => instruction.kind === "string.repeat");
    expect(repeat?.countedStringAppendTripCount).toBe(3);
    const fragment = alias.instructions.find((instruction) => instruction.result === repeat?.value);
    expect(fragment).toMatchObject({ kind: "string.const", value: "xy" });
    expect(alias.exact.loweringPlan.syntaxPlan.fragmentValue).toBe("xy");

    const oversized = lowerCounted(0x2000_0001);
    expect(
      oversized.instructions.find((instruction) => instruction.kind === "string.repeat")?.countedStringAppendTripCount,
    ).toBeUndefined();
  });

  it("fails closed on provider, owner, and consumption drift", () => {
    const exact = fixture(3);
    const lower = (plan: IrCountedStringAppendLoweringPlan, extra = false) => {
      const countedStringAppends = new Map<ts.ForStatement, IrCountedStringAppendLoweringPlan>([
        [exact.loweringPlan.syntaxPlan.loop, plan],
      ]);
      if (extra) {
        countedStringAppends.set(
          ts.factory.createForStatement(undefined, undefined, undefined, ts.factory.createEmptyStatement()),
          plan,
        );
      }
      return lowerFunctionAstToIr(exact.declaration, {
        ownerUnitId: exact.ownerUnitId,
        exported: true,
        checker: exact.checker,
        oracle: exact.oracle,
        identityContext: exact.identityContext,
        resolver: { resolveString: () => ({ kind: "externref" }) },
        returnTypeOverride: { kind: "string" },
        countedStringAppends,
      });
    };

    expect(() => lower({ ...exact.loweringPlan, provider: irIntrinsicFuncRef("__tampered_repeat_provider") })).toThrow(
      /counted-string plan identity drift/,
    );
    expect(() => lower({ ...exact.loweringPlan, ownerUnitId: "ir-unit:v1:stale" as IrUnitId })).toThrow(
      /stale counted string append plan owner/,
    );
    expect(() => lower({ ...exact.loweringPlan, sourceId: "ir-source:v1:stale" as IrSourceId })).toThrow(
      /counted-string plan identity drift/,
    );
    expect(() =>
      lower({
        ...exact.loweringPlan,
        siteId: `${exact.loweringPlan.siteId}:stale` as typeof exact.loweringPlan.siteId,
      }),
    ).toThrow(/counted-string plan identity drift/);
    expect(() => lower(exact.loweringPlan, true)).toThrow(/counted-string plan census drift/);
  });
});
