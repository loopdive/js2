// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PromiseSettleClosureResources } from "./resolution-bodies.js";
import { buildPromiseRejectionEvent } from "./rejection-event-bodies.js";

/** Lock before resolution reads user properties or enqueues pending adoption. */
export function buildPromiseResolvingPairGuard(resources: PromiseSettleClosureResources): NeutralInstr[] {
  const { capTypeIdx, capPromiseFieldIdx, guardTypeIdx } = resources;
  if (guardTypeIdx === undefined) throw new Error("Resolving pair guard requires its shared cell type");
  return [
    { op: "local.get", index: 0 },
    { op: "object.as", type: capTypeIdx },
    { op: "record.get", type: capTypeIdx, field: capPromiseFieldIdx + 1 },
    { op: "record.get", type: guardTypeIdx, field: 0 },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        ...buildPromiseRejectionEvent(
          resources.rejectionDispatchFuncIdx,
          resources.duplicateEvent ?? 2,
          [
            { op: "local.get", index: 0 },
            { op: "object.as", type: capTypeIdx },
            { op: "record.get", type: capTypeIdx, field: capPromiseFieldIdx },
          ],
          [{ op: "local.get", index: 1 }],
        ),
        { op: "return" },
      ],
    },
    { op: "local.get", index: 0 },
    { op: "object.as", type: capTypeIdx },
    { op: "record.get", type: capTypeIdx, field: capPromiseFieldIdx + 1 },
    { op: "i32.const", value: 1 },
    { op: "record.set", type: guardTypeIdx, field: 0 },
  ];
}
