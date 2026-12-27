// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #7850 B2a — the generator plan kind: its ABI, the suspend causes each plan kind admits, and an unchanged async
// plan contract.
import { describe, expect, it } from "vitest";
import { asAsyncStateId, canonicalPromiseAbi, verifyIrAsyncPlan } from "../src/ir/analysis/async-plan.js";
import { generatorAbi } from "../src/ir/analysis/generator-plan-abi.js";
import type {
  IrAsyncFunctionPlan,
  IrAsyncState,
  IrAsyncSuspendTerminator,
  IrGeneratorPlan,
} from "../src/ir/core/async-plan.js";
import { asValueId } from "../src/ir/core/nodes.js";
import { irDynamic, irVal } from "../src/ir/core/types.js";

const F64 = irVal({ kind: "f64" });
const EXTERN = irVal({ kind: "externref" });
const DYN = irDynamic();
const OWNER = "ir-unit:v1:issue-7850-plan" as IrGeneratorPlan["ownerUnitId"];
const n = asValueId(0);
const startSent = asValueId(1);
const yieldSent = asValueId(2);
/** The generator's function object, which the start suspend hands out (#8038). */
const fnObject = asValueId(3);
const start = { cause: "start", functionObject: fnObject } as const;

function suspend(
  cause:
    | { readonly cause: "start"; readonly functionObject: typeof n }
    | { readonly cause: "yield"; readonly yielded: typeof n }
    | { readonly awaited: typeof n },
  next: number,
  sent: typeof n,
  live: readonly (typeof n)[],
): IrAsyncSuspendTerminator {
  return {
    kind: "suspend",
    ...cause,
    resume: { state: asAsyncStateId(next), value: sent },
    rejected: { kind: "reject" },
    live,
  };
}

/** `function* g(n: number) { yield n; return; }`: start, one yield, an `undefined` return. */
function generatorPlan(overrides: Partial<IrGeneratorPlan> = {}): IrGeneratorPlan {
  return {
    schemaVersion: 1,
    ownerUnitId: OWNER,
    kind: "generator",
    abi: generatorAbi(null),
    entry: asAsyncStateId(0),
    params: [
      { value: n, type: F64 },
      { value: fnObject, type: DYN },
    ],
    values: [
      { value: n, type: F64 },
      { value: startSent, type: DYN },
      { value: yieldSent, type: DYN },
      { value: fnObject, type: DYN },
    ],
    spills: [{ value: n, type: F64, storage: "ssa" }],
    states: [
      { id: asAsyncStateId(0), body: [], terminator: suspend(start, 1, startSent, [n]) },
      {
        id: asAsyncStateId(1),
        resume: { value: startSent, type: DYN, source: "fulfilled" },
        body: [],
        terminator: suspend({ cause: "yield", yielded: n }, 2, yieldSent, []),
      },
      {
        id: asAsyncStateId(2),
        resume: { value: yieldSent, type: DYN, source: "fulfilled" },
        body: [],
        terminator: { kind: "resolve" },
      },
    ],
    handlers: [],
    runtimeIntents: ["promise.number.bridge", "value.undefined"],
    ...overrides,
  };
}

function withTerminator(plan: IrGeneratorPlan, state: number, terminator: IrAsyncState["terminator"]): IrGeneratorPlan {
  return {
    ...plan,
    states: plan.states.map((candidate) => (candidate.id === state ? { ...candidate, terminator } : candidate)),
  };
}

function errors(plan: IrGeneratorPlan | IrAsyncFunctionPlan): readonly (readonly [string, string])[] {
  return verifyIrAsyncPlan(plan).map((error) => [error.code, error.message] as const);
}

describe("#7850 generator plan verifier", () => {
  it("accepts a generator plan whose entry state ends in its only start suspend", () => {
    expect(errors(generatorPlan())).toEqual([]);
  });

  it("requires exactly one start suspend, at the end of the entry state", () => {
    const missing = withTerminator(generatorPlan(), 0, suspend({ cause: "yield", yielded: n }, 1, startSent, [n]));
    expect(errors(missing)).toEqual([["invalid-suspend", "a generator plan needs exactly one start suspend, found 0"]]);
    // n is no longer read once state 1 starts instead of yielding it, so nothing is live.
    const duplicate = withTerminator(
      withTerminator(generatorPlan({ spills: [] }), 0, suspend(start, 1, startSent, [])),
      1,
      // State 1's own resume value stands in for the function object, so nothing new is live.
      suspend({ cause: "start", functionObject: startSent }, 2, yieldSent, []),
    );
    expect(errors(duplicate)).toEqual([
      ["invalid-suspend", "state 1 has a start suspend outside the entry state"],
      ["invalid-suspend", "a generator plan needs exactly one start suspend, found 2"],
    ]);
  });

  it("refuses an await in a generator plan and a yield in an async plan", () => {
    const awaiting = withTerminator(generatorPlan(), 1, suspend({ awaited: n }, 2, yieldSent, []));
    expect(errors(awaiting)).toEqual([["invalid-suspend", "state 1 awaits in a generator plan"]]);

    const yielding: IrAsyncFunctionPlan = {
      schemaVersion: 1,
      ownerUnitId: OWNER,
      kind: "async-function",
      abi: canonicalPromiseAbi(null),
      entry: asAsyncStateId(0),
      handlers: [],
      params: [{ value: n, type: F64 }],
      values: [
        { value: n, type: F64 },
        { value: yieldSent, type: DYN },
      ],
      spills: [],
      states: [
        { id: asAsyncStateId(0), body: [], terminator: suspend({ cause: "yield", yielded: n }, 1, yieldSent, []) },
        {
          id: asAsyncStateId(1),
          resume: { value: yieldSent, type: DYN, source: "fulfilled" },
          body: [],
          terminator: { kind: "resolve" },
        },
      ],
      runtimeIntents: [
        "promise.capability.create",
        "promise.react",
        "promise.resolve",
        "promise.settle.fulfill",
        "promise.settle.reject",
        "scheduler.drain",
        "scheduler.enqueue",
        "value.undefined",
      ],
    };
    expect(errors(yielding)).toEqual([["invalid-suspend", "state 0 has a yield suspend in an async plan"]]);
  });

  it("matches the return completion against abi.returnType", () => {
    const valued = withTerminator(generatorPlan({ abi: generatorAbi(F64) }), 2, { kind: "resolve", value: yieldSent });
    expect(errors(valued)).toEqual([["value-type-mismatch", "state 2 resolve type does not match its generator ABI"]]);
    expect(errors(generatorPlan({ abi: generatorAbi(EXTERN) }))).toEqual([
      ["value-type-mismatch", "state 2 resolve arity does not match its generator ABI"],
    ]);
  });

  it("admits only generator runtime intents and requires the ones the plan needs", () => {
    expect(errors(generatorPlan({ runtimeIntents: ["promise.react", "value.undefined"] }))).toEqual([
      ["unknown-runtime-intent", "runtime intent promise.react is not generator vocabulary"],
      ["missing-runtime-intent", "runtime intent promise.number.bridge is required"],
    ]);
  });
});
