// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7886 — the native generator frame's program and backend layers: the planner and the resource over source and
// synthetic generator plans, run on the source kernel. Every executed module has zero imports.
import { describe, expect, it } from "vitest";
import { generatorFrameAbi, generatorFrameInput, sourceGeneratorPlan } from "./helpers/native-generator-frame-input.js";
import { planPreparedNativeGeneratorFrame } from "../src/ir/program/prepared-native-generator-frame-plan.js";
import { planPreparedHostAsyncFrame } from "../src/ir/program/prepared-async-frame-plan.js";
import { asAsyncStateId, createIrAsyncPlan } from "../src/ir/async-plan.js";
import { generatorAbi, generatorRuntimeIntents } from "../src/ir/analysis/generator-plan-abi.js";
import type { IrAsyncPlan, IrAsyncState } from "../src/ir/core/async-plan.js";
import { irDynamic, irVal, type IrType } from "../src/ir/core/types.js";
import { asValueId } from "../src/ir/nodes.js";
const F64 = irVal({ kind: "f64" });
const DYNAMIC = irDynamic();
const SOURCE = "function* g(a: number) { yield a; return a; }";

const abi = generatorFrameAbi();
const value = asValueId;
const state = asAsyncStateId;

/** A synthetic generator plan owned by `run(seed: number)`; `types[id]` is value `id`'s type, value 0 the seed. */
function generatorPlan(
  types: readonly IrType[],
  spills: readonly number[],
  states: readonly IrAsyncState[],
  returnType: IrType,
): IrAsyncPlan {
  const values = types.map((type, id) => ({ value: value(id), type }));
  return createIrAsyncPlan({
    schemaVersion: 1,
    ownerUnitId: abi.run.unitId,
    kind: "generator",
    abi: generatorAbi(returnType),
    entry: state(0),
    params: [values[0]!],
    values,
    spills: spills.map((id) => ({ value: value(id), type: types[id]!, storage: "ssa" as const })),
    states,
    handlers: [],
    runtimeIntents: generatorRuntimeIntents({ values, states }),
  });
}

/** The start suspend; the seed stands in for the generator's function object, which it hands out (#8038). */
const START = { cause: "start", functionObject: 0 } as const;

/** A suspend from the state that ends in it to `next`, which binds `resumed`. */
function suspend(
  cause: { cause: "start"; functionObject: number } | { cause: "yield"; yielded: number },
  next: number,
  resumed: number,
  live: readonly number[],
): IrAsyncState["terminator"] {
  return {
    kind: "suspend",
    ...(cause.cause === "start"
      ? { cause: "start", functionObject: value(cause.functionObject) }
      : { cause: "yield", yielded: value(cause.yielded) }),
    resume: { state: state(next), value: value(resumed) },
    rejected: { kind: "reject" },
    live: live.map(value),
  };
}

function sourcePlan() {
  const source = sourceGeneratorPlan(abi, SOURCE);
  if (!source) throw new Error("the producer refused the source generator");
  return source;
}

/**
 * `yield seed; return <sent>` over `dynamic`, as the producer would plan it for a lane that keeps `dynamic`: (#8125) a
 * source body is no longer such a plan, as its completion is a tagged dynamic value only the legalization unifies.
 */
function unlegalizedPlan(): IrAsyncPlan {
  const sent = (id: number) => ({ value: value(id), type: DYNAMIC, source: "fulfilled" as const });
  return generatorPlan(
    [F64, DYNAMIC, DYNAMIC],
    [0],
    [
      { id: state(0), body: [], terminator: suspend(START, 1, 1, [0]) },
      { id: state(1), resume: sent(1), body: [], terminator: suspend({ cause: "yield", yielded: 0 }, 2, 2, []) },
      { id: state(2), resume: sent(2), body: [], terminator: { kind: "resolve", value: value(2) } },
    ],
    DYNAMIC,
  );
}

const kinds = (plan: IrAsyncPlan) => plan.values.map(({ type }) => (type.kind === "val" ? type.val.kind : type.kind));

describe("#7886 native generator frame", () => {
  // (#8125) The body unit completes with the dynamic carrier, so its plan calls a helper that boxes the f64 it
  // returns, which the kernel's one synthetic call row cannot stand in for: the end-to-end runs are
  // tests/issue-8038-ir-generator-objects.test.ts'.
  it("plans a source plan with a synthetic ABI through the native planner", () => {
    const { main, plan } = sourcePlan();
    expect(kinds(plan)).toEqual(["externref", "f64", "externref", "externref", "externref"]);
    const planned = planPreparedNativeGeneratorFrame(generatorFrameInput(abi, plan, main));
    if (planned.kind !== "planned") throw new Error(planned.detail);
    expect(planned.plan.frame.fields.map(({ name, type }) => [name, type.kind])).toEqual([
      ["state", "i32"],
      ["sent", "externref"],
      ["mode", "i32"],
      ["abrupt", "externref"],
      ["error", "externref"],
      ["param_0", "f64"],
    ]);
  });

  // The owner's funcKind matches the planner in both cases; only the plan kind check refuses them.
  const kindRefusal = { kind: "unsupported", detail: "unsupported async state graph or handlers" };
  it("refuses a generator owner that carries an async plan", () => {
    const generatorOwner = { ...abi.base, fn: { ...abi.run, funcKind: "generator" as const } };
    expect(abi.run.asyncPlan!.kind).toBe("async-function");
    expect(planPreparedNativeGeneratorFrame(generatorOwner)).toMatchObject(kindRefusal);
  });

  it("refuses an unlegalized plan, the shape every other target keeps, at the frame planners", () => {
    expect(planPreparedNativeGeneratorFrame(generatorFrameInput(abi, unlegalizedPlan()))).toMatchObject({
      kind: "unsupported",
      detail: "value 1 requires an unsupported scalar/domain mapping",
    });
    // Each attachment is the plan's own: the host planner gets a second plan.
    const host = generatorFrameInput(abi, unlegalizedPlan(), undefined, "host");
    const callbacks = { fulfill: 1, reject: 2, occupiedIds: [], occupiedNames: [] };
    expect(planPreparedHostAsyncFrame({ ...host, callbacks })).toMatchObject({
      kind: "unsupported",
      detail: "unsupported async state graph or handlers",
    });
  });
});
