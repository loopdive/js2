// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #7849 — the async plan's single liveness (analysis/async-plan-graph.ts) is shared by
// the verifier and the linear producer.
import { describe, expect, it } from "vitest";

import { asAsyncStateId, canonicalPromiseAbi, verifyIrAsyncPlan } from "../src/ir/analysis/async-plan.js";
import type { IrAsyncPlan } from "../src/ir/core/async-plan.js";
import { asValueId } from "../src/ir/core/nodes.js";
import { irVal } from "../src/ir/core/types.js";

const EXTERN = irVal({ kind: "externref" });

describe("#7849 async plan liveness", () => {
  // The draft of #7849 keyed local liveness by array index; its fixpoint never settled on these
  // two id-1 states (no successors, different uses).
  // Duplicates that differ in their edges still loop on main as well; that is a separate issue.
  it("keys local liveness by state id, so duplicates with the same successor edges report duplicate-state", () => {
    const reason = asValueId(0);
    const plan: IrAsyncPlan = {
      schemaVersion: 1,
      ownerUnitId: "ir-unit:v1:issue-7849" as IrAsyncPlan["ownerUnitId"],
      kind: "async-function",
      abi: canonicalPromiseAbi(null),
      entry: asAsyncStateId(0),
      params: [{ value: reason, type: EXTERN }],
      values: [{ value: reason, type: EXTERN }],
      spills: [],
      states: [
        { id: asAsyncStateId(0), body: [], terminator: { kind: "goto", target: asAsyncStateId(1) } },
        { id: asAsyncStateId(1), body: [], terminator: { kind: "complete" } },
        { id: asAsyncStateId(1), body: [], terminator: { kind: "reject", reason } },
      ],
      handlers: [],
      runtimeIntents: ["promise.capability.create", "value.undefined", "promise.settle.reject"],
    };
    expect(verifyIrAsyncPlan(plan).map((error) => error.code)).toEqual(["duplicate-state"]);
  });
});
