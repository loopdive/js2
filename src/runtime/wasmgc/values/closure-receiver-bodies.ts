// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";

/** Whether the local holds `undefined`, the only record of its type. */
export function buildClosureUndefinedTest(localIdx: number, anyValueTypeIdx: number): NeutralInstr[] {
  return [{ op: "local.get", index: localIdx }, { op: "value.to_object" }, { op: "object.is", type: anyValueTypeIdx }];
}

/** #4555 receiver semantics with fresh instruction ownership at every occurrence. */
export function buildInstallableClosureReceiver(localIdx: number, anyValueTypeIdx?: number): NeutralInstr[] {
  if (anyValueTypeIdx === undefined) return [{ op: "local.get", index: localIdx }];
  return [
    ...buildClosureUndefinedTest(localIdx, anyValueTypeIdx),
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "externref" } },
      then: [{ op: "value.null" }],
      else: [{ op: "local.get", index: localIdx }],
    },
  ];
}
