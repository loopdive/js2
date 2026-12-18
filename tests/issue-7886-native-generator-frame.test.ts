// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7886 — the native generator frame's program and backend layers: the planner and the resource over source and
// synthetic generator plans, run on the source kernel. Every executed module has zero imports.
import { describe, expect, it } from "vitest";
import { generatorFrameAbi, generatorFrameInput, sourceGeneratorPlan } from "./helpers/native-generator-frame-input.js";
import { nativeGeneratorSourceKernel, type GeneratorLaneFunctions } from "./helpers/native-generator-frame-kernel.js";
import { planPreparedNativeGeneratorFrame } from "../src/ir/program/prepared-native-generator-frame-plan.js";
import { planPreparedNativeAsyncFrame } from "../src/ir/program/prepared-native-async-frame-plan.js";
import { planPreparedHostAsyncFrame } from "../src/ir/program/prepared-async-frame-plan.js";
import { asAsyncStateId, createIrAsyncPlan } from "../src/ir/async-plan.js";
import { generatorAbi, generatorRuntimeIntents } from "../src/ir/analysis/generator-plan-abi.js";
import type { IrAsyncPlan, IrAsyncState } from "../src/ir/core/async-plan.js";
import { irDynamic, irVal, type IrType } from "../src/ir/core/types.js";
import { asValueId, type IrInstr } from "../src/ir/nodes.js";
import type { Instr } from "../src/wasm/model/instructions.js";

const NEXT = 0;
const F64 = irVal({ kind: "f64" });
const DYNAMIC = irDynamic();
const I32 = irVal({ kind: "i32" });
const EXTERNREF = irVal({ kind: "externref" });
const SOURCE = "function* g(a: number) { yield a; return a; }";

interface Kernel {
  run(seed: number): unknown;
  step(generator: unknown, mode: number, sent: unknown): [unknown, number];
  box(value: number): unknown;
  unbox(value: unknown): number;
  isNumber(value: unknown): number;
  undefined(): unknown;
}

async function instantiate(bytes: Uint8Array): Promise<Kernel> {
  const compiled = await WebAssembly.compile(Uint8Array.from(bytes));
  expect(WebAssembly.Module.imports(compiled)).toEqual([]);
  return (await WebAssembly.instantiate(compiled, {})).exports as unknown as Kernel;
}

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
const resumed = (id: number) => ({ value: value(id), type: EXTERNREF, source: "fulfilled" as const });

/** `const x = yield a; return typeof x === "number" ? x + 1 : 0`, as the producer would plan it. */
function outboundPlan(): IrAsyncPlan {
  const call: IrInstr = {
    kind: "call",
    target: abi.helper,
    args: [value(2)],
    result: value(3),
    resultType: F64,
  };
  return generatorPlan(
    [F64, EXTERNREF, EXTERNREF, F64],
    [0],
    [
      { id: state(0), body: [], terminator: suspend(START, 1, 1, [0]) },
      { id: state(1), resume: resumed(1), body: [], terminator: suspend({ cause: "yield", yielded: 0 }, 2, 2, []) },
      { id: state(2), resume: resumed(2), body: [call], terminator: { kind: "resolve", value: value(3) } },
    ],
    F64,
  );
}

/** The outbound callee: `typeof x === "number" ? x + 1 : 0` from the lane's typeof-number and unbox bodies. */
const outboundCallee = (lane: GeneratorLaneFunctions): Instr[] => [
  { op: "local.get", index: 0 },
  { op: "call", funcIdx: lane.isNumber },
  {
    op: "if",
    blockType: { kind: "val", type: { kind: "f64" } },
    then: [
      { op: "local.get", index: 0 },
      { op: "call", funcIdx: lane.unbox },
      { op: "f64.const", value: 1 },
      { op: "f64.add" },
    ],
    else: [{ op: "f64.const", value: 0 }],
  },
];

/**
 * A `branch` and a live spill of an f64, an i32 and an externref: `flag` (i32) and `half` (f64) cross the first
 * yield, the sent `x` (externref) and `flag` cross the second, then `flag` picks the return of `x`.
 */
function synthPlan(): IrAsyncPlan {
  const constant = (id: number, type: IrType, literal: Extract<IrInstr, { kind: "const" }>["value"]): IrInstr => ({
    kind: "const",
    result: value(id),
    resultType: type,
    value: literal,
  });
  return generatorPlan(
    [F64, EXTERNREF, I32, F64, EXTERNREF, EXTERNREF],
    [2, 3, 4],
    [
      { id: state(0), body: [], terminator: suspend(START, 1, 1, []) },
      {
        id: state(1),
        resume: resumed(1),
        body: [constant(2, I32, { kind: "i32", value: 1 }), constant(3, F64, { kind: "f64", value: 2.5 })],
        terminator: { kind: "branch", condition: value(2), ifTrue: state(2), ifFalse: state(7) },
      },
      { id: state(2), body: [], terminator: suspend({ cause: "yield", yielded: 3 }, 3, 4, [2, 3]) },
      { id: state(3), resume: resumed(4), body: [], terminator: suspend({ cause: "yield", yielded: 3 }, 4, 5, [2, 4]) },
      {
        id: state(4),
        resume: resumed(5),
        body: [],
        terminator: { kind: "branch", condition: value(2), ifTrue: state(5), ifFalse: state(6) },
      },
      { id: state(5), body: [], terminator: { kind: "resolve", value: value(4) } },
      { id: state(6), body: [], terminator: { kind: "resolve", value: value(5) } },
      { id: state(7), body: [], terminator: { kind: "resolve", value: value(1) } },
    ],
    EXTERNREF,
  );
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

  it("checks the outbound engine path: the frame's box and the lane's typeof-number share one struct", async () => {
    const input = generatorFrameInput(abi, outboundPlan());
    const k = await instantiate(nativeGeneratorSourceKernel(input, outboundCallee));
    const g = k.run(7);
    const [yielded, done] = k.step(g, NEXT, k.undefined());
    expect([k.isNumber(yielded), k.unbox(yielded), done]).toEqual([1, 7, 0]);
    const [returned, returnDone] = k.step(g, NEXT, k.box(5));
    expect([k.unbox(returned), returnDone]).toEqual([6, 1]);
    const h = k.run(7);
    k.step(h, NEXT, k.undefined());
    const [zero] = k.step(h, NEXT, k.undefined());
    expect(k.unbox(zero)).toBe(0);
  });

  it("runs a synthetic plan with a branch and live f64, i32 and externref spills", async () => {
    const k = await instantiate(nativeGeneratorSourceKernel(generatorFrameInput(abi, synthPlan())));
    const g = k.run(7);
    const [half, halfDone] = k.step(g, NEXT, k.undefined());
    expect([k.unbox(half), halfDone]).toEqual([2.5, 0]);
    const [again, againDone] = k.step(g, NEXT, k.box(9));
    expect([k.unbox(again), againDone]).toEqual([2.5, 0]);
    const [sent, sentDone] = k.step(g, NEXT, k.box(4));
    expect([k.unbox(sent), sentDone]).toEqual([9, 1]);
  });

  it("refuses a plan of the other kind and a generator entry that carries a Promise or another generator ABI", () => {
    const generator = generatorFrameInput(abi, synthPlan());
    expect(planPreparedNativeAsyncFrame(generator)).toMatchObject({
      kind: "unsupported",
      detail: "unsupported async state graph or handlers",
    });
    expect(planPreparedNativeGeneratorFrame({ ...abi.base, fn: abi.run })).toMatchObject({
      kind: "unsupported",
      feature: "prepared-native-generator-frame",
      detail: "unsupported async state graph or handlers",
    });
    const withPromise = {
      ...generator,
      abiEntries: generator.abiEntries.map((row) =>
        row.plan.displayName === "run" && row.contract.kind === "callable"
          ? { ...row, contract: { ...row.contract, promise: abi.run.asyncPlan!.abi } }
          : row,
      ),
    };
    const withoutGeneratorAbi = {
      ...generator,
      abiEntries: abi.base.abiEntries,
    };
    for (const input of [withPromise, withoutGeneratorAbi])
      expect(planPreparedNativeGeneratorFrame(input)).toMatchObject({
        kind: "unsupported",
        detail: "primary callable ABI is not the exact generator signature",
      });
  });

  // The owner's funcKind matches the planner in both cases; only the plan kind check refuses them.
  const kindRefusal = { kind: "unsupported", detail: "unsupported async state graph or handlers" };
  it("refuses a generator owner that carries an async plan", () => {
    const generatorOwner = { ...abi.base, fn: { ...abi.run, funcKind: "generator" as const } };
    expect(abi.run.asyncPlan!.kind).toBe("async-function");
    expect(planPreparedNativeGeneratorFrame(generatorOwner)).toMatchObject(kindRefusal);
  });

  it("refuses an async owner that carries a generator plan", () => {
    const asyncOwner = generatorFrameInput(abi, synthPlan(), {
      ...abi.run,
      funcKind: "async",
      params: [{ value: value(0), type: F64, name: "seed" }],
    });
    expect(planPreparedNativeAsyncFrame(asyncOwner)).toMatchObject(kindRefusal);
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
