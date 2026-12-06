// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7855: liveness is keyed by state id, so over duplicated ids with different edges its fixpoint never settled and
// verifyIrAsyncPlan hung on unverified input. The verifier now skips the liveness checks once it reports
// duplicate-state; every other check still runs.

import { describe, expect, it } from "vitest";

import { asAsyncStateId, canonicalPromiseAbi, verifyIrAsyncPlan } from "../src/ir/analysis/async-plan.js";
import type { IrAsyncPlan, IrAsyncState } from "../src/ir/core/async-plan.js";
import { asValueId } from "../src/ir/core/nodes.js";
import { irVal } from "../src/ir/core/types.js";

const EXTERN = irVal({ kind: "externref" });
const param = asValueId(0);
const resumed = asValueId(1);
const SETTLE = ["promise.capability.create", "value.undefined", "promise.settle.reject"] as const;
const AWAIT = ["promise.resolve", "promise.react", "scheduler.enqueue", "scheduler.drain"] as const;

function plan(states: readonly IrAsyncState[], awaits = false): IrAsyncPlan {
  return {
    schemaVersion: 1,
    ownerUnitId: "ir-unit:v1:issue-7855" as IrAsyncPlan["ownerUnitId"],
    kind: "async-function",
    abi: canonicalPromiseAbi(null),
    entry: asAsyncStateId(0),
    params: [{ value: param, type: EXTERN }],
    values: [param, ...(awaits ? [resumed] : [])].map((value) => ({ value, type: EXTERN })),
    spills: [],
    states,
    handlers: [],
    runtimeIntents: [...SETTLE, ...(awaits ? AWAIT : [])],
  };
}

const codes = (target: IrAsyncPlan) => verifyIrAsyncPlan(target).map((error) => error.code);

// State 0 suspends on the parameter and declares it live, though nothing reads it after the resume.
const suspendWithWrongLiveSet: IrAsyncState = {
  id: asAsyncStateId(0),
  body: [],
  terminator: {
    kind: "suspend",
    awaited: param,
    resume: { state: asAsyncStateId(1), value: resumed },
    rejected: { kind: "reject" },
    live: [param],
  },
};
const resumeState: IrAsyncState = {
  id: asAsyncStateId(1),
  resume: { value: resumed, type: EXTERN, source: "fulfilled" },
  body: [],
  terminator: { kind: "complete" },
};
const duplicateResumeState: IrAsyncState = {
  id: asAsyncStateId(1),
  body: [],
  terminator: { kind: "reject", reason: param },
};

describe("#7855 async plan verification with duplicate state ids", () => {
  it("reports duplicate-state for duplicates with different successors instead of hanging", () => {
    const states: IrAsyncState[] = [
      { id: asAsyncStateId(0), body: [], terminator: { kind: "goto", target: asAsyncStateId(1) } },
      { id: asAsyncStateId(1), body: [], terminator: { kind: "goto", target: asAsyncStateId(2) } },
      { id: asAsyncStateId(1), body: [], terminator: { kind: "complete" } },
      { id: asAsyncStateId(2), body: [], terminator: { kind: "reject", reason: param } },
    ];
    expect(codes(plan(states))).toEqual(["duplicate-state"]);
  });

  it("still checks liveness when the state ids are unique", () => {
    expect(codes(plan([suspendWithWrongLiveSet, resumeState], true))).toEqual(["liveness-mismatch"]);
  });

  it("skips only the liveness checks once a state id is duplicated", () => {
    expect(codes(plan([suspendWithWrongLiveSet, resumeState, duplicateResumeState], true))).toEqual([
      "duplicate-state",
    ]);
  });

  it("keeps reporting the checks after liveness beside a duplicate id", () => {
    const orphan: IrAsyncState = { id: asAsyncStateId(3), body: [], terminator: { kind: "complete" } };
    expect(codes(plan([suspendWithWrongLiveSet, resumeState, duplicateResumeState, orphan], true))).toEqual([
      "duplicate-state",
      "unreachable-state",
    ]);
  });
});
