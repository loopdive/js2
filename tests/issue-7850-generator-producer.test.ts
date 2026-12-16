// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #7850 B2a — a sync generator lowered from source (with the lowering option) becomes a generator plan through
// the shared linear producer's generator profile.
import { describe, expect, it } from "vitest";
import ts from "typescript";

import { analyzeSource } from "../src/checker/index.js";
import { lowerFunctionAstToIr } from "../src/ir/from-ast.js";
import { generatorLoweringOption } from "../src/ir/generator-selection.js";
import {
  ASYNC_SUSPENSION,
  GENERATOR_SUSPENSION,
  prepareLinearSuspendingIrFunction,
} from "../src/ir/async-linear-prepare.js";
import { legalizeDynamicValues } from "../src/ir/program/dynamic-value-legalization.js";
import { AllocSiteRegistry } from "../src/ir/analysis/alloc-registry.js";
import { verifyIrAsyncPlan } from "../src/ir/analysis/async-plan.js";
import { suspendOperand, type IrAsyncPlan } from "../src/ir/core/async-plan.js";
import { irVal, type IrType } from "../src/ir/core/types.js";
import { IrUnsupportedError } from "../src/shared/contracts/ir-preparation-errors.js";
import { TEST_GENERATOR_HOME } from "./helpers/generator-home.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("issue-7850-generator-producer");
const F64: IrType = irVal({ kind: "f64" });
const EXTERNREF: IrType = irVal({ kind: "externref" });

interface Source {
  readonly code: string;
  readonly params: readonly IrType[];
  /** The return completion's type; null for `return;`; absent to read it from the source annotation. */
  readonly returns?: IrType | null;
}

function lower(source: Source, lowersGenerators: boolean) {
  const ast = analyzeSource(source.code);
  const fn = ast.sourceFile.statements.find(ts.isFunctionDeclaration)!;
  return lowerFunctionAstToIr(fn, {
    ownerUnitId: identities.next(fn.name!.text).unitId,
    paramTypeOverrides: source.params,
    ...(source.returns === undefined ? {} : { returnTypeOverride: source.returns }),
    ...generatorLoweringOption(lowersGenerators, TEST_GENERATOR_HOME),
  });
}

/** The plan, or the refusal the caller reports: a from-ast demotion's code, or `body-shape-rejected` for a producer null. */
function produce(source: Source): IrAsyncPlan | string {
  let main;
  try {
    main = lower(source, true).main;
  } catch (error) {
    if (error instanceof IrUnsupportedError) return error.code;
    throw error;
  }
  return prepareLinearSuspendingIrFunction(main, GENERATOR_SUSPENSION)?.main.asyncPlan ?? "body-shape-rejected";
}

function plan(source: Source): IrAsyncPlan {
  const result = produce(source);
  if (typeof result === "string") throw new Error(`refused: ${result}`);
  expect(verifyIrAsyncPlan(result)).toEqual([]);
  return result;
}

function suspends(result: IrAsyncPlan) {
  return result.states.flatMap(({ terminator }) =>
    terminator.kind === "suspend" ? [{ cause: terminator.cause ?? "await", live: terminator.live }] : [],
  );
}

describe("#7850 generator producer", () => {
  it("plans a generator with no yield: the entry state ends in the start suspend, then it returns", () => {
    const result = plan({ code: "function* zero(n: number) { return; }", params: [F64], returns: null });
    expect(result.kind).toBe("generator");
    expect(result.abi).toEqual({ kind: "generator-object", version: 1, returnType: null });
    expect(suspends(result)).toEqual([{ cause: "start", live: [] }]);
    expect(result.states.at(-1)!.terminator).toEqual({ kind: "resolve" });
    expect(result.runtimeIntents).toEqual(["value.undefined"]);
  });

  it("plans one yield after the start and boxes its f64 through the number bridge", () => {
    const result = plan({ code: "function* one(n: number) { yield n; return; }", params: [F64], returns: null });
    const n = result.params[0]!.value;
    expect(suspends(result)).toEqual([
      { cause: "start", live: [n] },
      { cause: "yield", live: [] },
    ]);
    const yieldSuspend = result.states[1]!.terminator;
    expect(yieldSuspend.kind === "suspend" && suspendOperand(yieldSuspend)).toBe(n);
    expect(result.runtimeIntents).toEqual(["promise.number.bridge", "value.undefined"]);
  });

  it("spills an f64 live across two yields and returns it", () => {
    const result = plan({
      code: "function* two(n: number) { const a = n + 1; yield a; yield n; return a; }",
      params: [F64],
      returns: F64,
    });
    const n = result.params[0]!.value;
    const final = result.states.at(-1)!.terminator;
    if (final.kind !== "resolve" || final.value === undefined) throw new Error("expected a valued return");
    const a = final.value;
    expect(result.abi).toEqual({ kind: "generator-object", version: 1, returnType: F64 });
    expect(suspends(result)).toEqual([
      { cause: "start", live: [n] },
      { cause: "yield", live: [n, a] },
      { cause: "yield", live: [a] },
    ]);
    expect(result.spills).toEqual([
      { value: n, type: F64, storage: "ssa" },
      { value: a, type: F64, storage: "ssa" },
    ]);
  });

  it("runs a destructured parameter's prologue in the entry state, before the start suspend", () => {
    const point: IrType = { kind: "object", shape: { fields: [{ name: "x", type: F64 }] } };
    const result = plan({
      code: "function* pick({ x }: { x: number }) { yield x; return; }",
      params: [point],
      returns: null,
    });
    // The prologue, then the read of the generator's function object that the start suspend hands out (#8038).
    expect(result.states[0]!.body).toHaveLength(2);
    expect(suspends(result)[0]).toEqual({ cause: "start", live: [result.states[0]!.body[0]!.result] });
    expect(result.states[1]!.body).toEqual([]);
  });

  it.each([
    ["yield*", "function* star(inner: any) { yield* inner; return; }", EXTERNREF],
    ["a yield operand", "function* operand(n: number) { const sent = yield n; return; }", F64],
    ["a yield inside if", "function* branch(n: number) { if (n > 0) { yield n; } return; }", F64],
  ])("refuses %s as body-shape-rejected", (_shape, code, param) => {
    expect(produce({ code, params: [param], returns: null })).toBe("body-shape-rejected");
  });

  // The completion type must come from the caller's override: a `Generator<…>` annotation is not one.
  it("refuses a generator whose result type would come from its Generator<…> annotation", () => {
    const code = "function* annotated(n: number): Generator<number> { yield n; return; }";
    expect(produce({ code, params: [F64] })).toBe("type-resolution-unsupported");
  });

  // #7886: the native standalone lane legalizes `dynamic` to its `externref` carrier before the producer runs; the
  // generator profile resumes with that carrier, every other target keeps `dynamic`. #7874 turns the first case into
  // a `prepareWholeIrProgram` test once the Prepared path sets the lowering option.
  it("plans a legalized generator with externref resume values, an unlegalized one with dynamic", () => {
    const source: Source = { code: "function* g(a: number) { yield a; return a; }", params: [F64], returns: F64 };
    const main = lower(source, true).main;
    const resumeKinds = (fn: typeof main) =>
      prepareLinearSuspendingIrFunction(fn, GENERATOR_SUSPENSION)!.main.asyncPlan!.values.map(({ type }) =>
        type.kind === "val" ? type.val.kind : type.kind,
      );
    expect(resumeKinds(legalizeDynamicValues(main, new AllocSiteRegistry()))).toEqual([
      "f64",
      "externref",
      "externref",
      "externref",
    ]);
    expect(resumeKinds(main)).toEqual(["f64", "dynamic", "dynamic", "dynamic"]);
    expect(GENERATOR_SUSPENSION.resumeCarrier(EXTERNREF)).toBe(true);
    expect(ASYNC_SUSPENSION.resumeCarrier(EXTERNREF)).toBe(false);
  });

  it("without the option still refuses the generator at build (the JS-host lane's behaviour)", () => {
    const source: Source = { code: "function* gen(n: number) { yield n; return; }", params: [F64], returns: null };
    expect(() => lower(source, false)).toThrow(/needs host-only env\.__gen_create_buffer/);
    try {
      lower(source, false);
    } catch (error) {
      expect(error).toBeInstanceOf(IrUnsupportedError);
      expect((error as IrUnsupportedError).code).toBe("imported-call-planning-unsupported");
    }
  });
});
