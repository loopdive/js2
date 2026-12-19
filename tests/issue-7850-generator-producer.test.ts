// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #7850 B2a — a sync generator lowered from source (with the lowering option) becomes a generator plan through
// the shared linear producer's generator profile.
import { describe, expect, it } from "vitest";
import ts from "typescript";

import { analyzeSource } from "../src/checker/index.js";
import { lowerFunctionAstToIr } from "../src/ir/from-ast.js";
import { generatorLoweringOption } from "../src/ir/async/generator-selection.js";
import {
  ASYNC_SUSPENSION,
  GENERATOR_SUSPENSION,
  prepareLinearSuspendingIrFunction,
} from "../src/ir/async/async-linear-prepare.js";
import { legalizeDynamicValues } from "../src/ir/program/dynamic-value-legalization.js";
import { AllocSiteRegistry } from "../src/ir/analysis/alloc-registry.js";
import { verifyIrAsyncPlan } from "../src/ir/analysis/async-plan.js";
import { suspendOperand, type IrAsyncPlan } from "../src/ir/core/async-plan.js";
import { irDynamic, irVal, type IrType } from "../src/ir/core/types.js";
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
    ...generatorLoweringOption(lowersGenerators),
    ownFunctionObject: TEST_GENERATOR_HOME,
  });
}

/**
 * (#8125) The declaration's body unit, the generator its ordinary entry calls, legalized as the native standalone lane
 * legalizes it before the producer runs.
 */
const bodyUnit = (source: Source) =>
  legalizeDynamicValues(lower(source, true).lifted.find((fn) => fn.funcKind === "generator")!, new AllocSiteRegistry());

/** The plan, or the refusal the caller reports: a from-ast demotion's code, or `body-shape-rejected` for a producer null. */
function produce(source: Source): IrAsyncPlan | string {
  let main;
  try {
    main = bodyUnit(source);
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
  // (#8125) The body unit's parameters are the function object, which the start suspend hands out, and the entry's
  // values; its completion is the dynamic carrier, whatever the declaration's annotation says.
  it("plans a generator with no yield: the entry state ends in the start suspend, then it returns", () => {
    const result = plan({ code: "function* zero(n: number) { return; }", params: [F64], returns: null });
    expect(result.kind).toBe("generator");
    expect(result.abi).toEqual({ kind: "generator-object", version: 1, returnType: EXTERNREF });
    expect(result.params.map(({ type }) => type)).toEqual([EXTERNREF, F64]);
    expect(suspends(result)).toEqual([{ cause: "start", live: [] }]);
    expect(result.states.at(-1)!.terminator.kind).toBe("resolve");
    expect(result.runtimeIntents).toEqual(["value.undefined"]);
  });

  it("plans one yield after the start and boxes its f64 through the number bridge", () => {
    const result = plan({ code: "function* one(n: number) { yield n; return; }", params: [F64], returns: null });
    const n = result.params[1]!.value;
    expect(suspends(result)).toEqual([
      { cause: "start", live: [n] },
      { cause: "yield", live: [] },
    ]);
    const yieldSuspend = result.states[1]!.terminator;
    expect(yieldSuspend.kind === "suspend" && suspendOperand(yieldSuspend)).toBe(n);
    expect(result.runtimeIntents).toEqual(["promise.number.bridge", "value.undefined"]);
  });

  it("spills an f64 live across two yields", () => {
    const result = plan({
      code: "function* two(n: number) { const a = n + 1; yield a; yield n; return a; }",
      params: [F64],
      returns: F64,
    });
    const n = result.params[1]!.value;
    const first = result.states[1]!.terminator;
    if (first.kind !== "suspend") throw new Error("expected the first yield");
    const a = suspendOperand(first);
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

  it("runs a destructured parameter's prologue in the declaration's entry, which hands the body its value", () => {
    const point: IrType = { kind: "object", shape: { fields: [{ name: "x", type: F64 }] } };
    const source: Source = { code: "function* pick({ x }: { x: number }) { yield x; return; }", params: [point] };
    const entry = lower(source, true).main;
    expect(entry.funcKind ?? "regular").toBe("regular");
    expect(entry.blocks[0]!.instrs.map(({ kind }) => kind)).toEqual(["object.get", "global.get", "call"]);
    const result = plan(source);
    const x = result.params[1]!.value;
    expect(result.params.map(({ type }) => type)).toEqual([EXTERNREF, F64]);
    expect(result.states[0]!.body).toEqual([]);
    expect(suspends(result)[0]).toEqual({ cause: "start", live: [x] });
  });

  // (#8128) A yield operand and a yield inside control flow plan: the state graph splits them into states.
  it("plans a yield operand: the state after the yield binds the value next(v) sends", () => {
    const result = plan({ code: "function* operand(n: number) { const sent = yield n; return; }", params: [F64] });
    expect(suspends(result).map(({ cause }) => cause)).toEqual(["start", "yield"]);
    const yieldSuspend = result.states[1]!.terminator;
    if (yieldSuspend.kind !== "suspend") throw new Error("expected the yield");
    expect(result.states[yieldSuspend.resume.state]!.resume?.value).toBe(yieldSuspend.resume.value);
  });

  it("plans a yield inside if: the condition branches to the yield or past it", () => {
    const result = plan({ code: "function* branch(n: number) { if (n > 0) { yield n; } return; }", params: [F64] });
    expect(suspends(result).map(({ cause }) => cause)).toEqual(["start", "yield"]);
    expect(result.states.filter(({ terminator }) => terminator.kind === "branch")).toHaveLength(1);
  });

  it("(#8137) plans a yield inside try: the yield's states are protected by the catch's handler", () => {
    const result = plan({
      code: "function* guarded(n: number) { try { yield n; } catch (e) {} return; }",
      params: [F64],
    });
    const [handler] = result.handlers;
    expect(result.handlers).toHaveLength(1);
    const yields = result.states.filter(
      ({ terminator }) => terminator.kind === "suspend" && terminator.cause === "yield",
    );
    expect(yields.map(({ terminator }) => terminator.kind === "suspend" && terminator.rejected)).toEqual([
      { kind: "handler", handler: handler!.id },
    ]);
  });

  it("refuses a yield* outside the Prepared lane's iteration protocol as body-shape-rejected (#8139)", () => {
    const code = "function* star(inner: any) { yield* inner; return; }";
    expect(produce({ code, params: [EXTERNREF], returns: null })).toBe("body-shape-rejected");
  });

  it("resumes with the lane's externref carrier once legalized; the profile also admits an unlegalized dynamic", () => {
    const source: Source = { code: "function* g(a: number) { yield a; return a; }", params: [F64], returns: F64 };
    const resumeKinds = prepareLinearSuspendingIrFunction(
      bodyUnit(source),
      GENERATOR_SUSPENSION,
    )!.main.asyncPlan!.values.map(({ type }) => (type.kind === "val" ? type.val.kind : type.kind));
    expect(resumeKinds).toEqual(["externref", "f64", "externref", "externref", "externref"]);
    expect(GENERATOR_SUSPENSION.resumeCarrier(EXTERNREF)).toBe(true);
    expect(GENERATOR_SUSPENSION.resumeCarrier(irDynamic())).toBe(true);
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
