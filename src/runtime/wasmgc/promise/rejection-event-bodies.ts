// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle, TypeHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";

/** Optional same-graph Deno event dispatcher: (number, any, any) -> void.
 * The adapter must retain event order and identity without reentering a
 * borrowed runtime. No dispatcher means byte-inert ordinary compilation.
 */
export function buildPromiseRejectionEvent(
  dispatch: FuncHandle | undefined,
  event: 0 | 1 | 2 | 3,
  promise: readonly NeutralInstr[],
  value: readonly NeutralInstr[],
): NeutralInstr[] {
  if (dispatch === undefined) return [];
  return [
    { op: "f64.const", value: event },
    ...promise,
    { op: "value.from_object" },
    ...value,
    { op: "call", funcIdx: dispatch },
  ];
}

/** Attach a real reaction. Mark before dispatch to prevent reentrant duplicate
 * handle events. Explicit Promise::MarkAsHandled must not use this helper.
 */
export function buildPromiseReactionHandled(
  dispatch: FuncHandle | undefined,
  typeIdx: TypeHandle,
  local: number,
  carrier: "gc" | "extern" = "gc",
): NeutralInstr[] {
  const promise = (): NeutralInstr[] => [
    { op: "local.get", index: local },
    ...(carrier === "extern"
      ? [{ op: "value.to_object" } as NeutralInstr, { op: "object.as", type: typeIdx } as NeutralInstr]
      : []),
  ];
  const mark = (): NeutralInstr[] => [
    ...promise(),
    { op: "i32.const", value: 1 },
    { op: "record.set", type: typeIdx, field: 4 },
  ];
  if (dispatch === undefined) return mark();
  return [
    ...promise(),
    { op: "record.get", type: typeIdx, field: 4 },
    { op: "i32.eqz" },
    ...promise(),
    { op: "record.get", type: typeIdx, field: 0 },
    { op: "i32.const", value: 2 },
    { op: "i32.eq" },
    { op: "i32.and" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [...mark(), ...buildPromiseRejectionEvent(dispatch, 1, promise(), [{ op: "value.null" }])],
      else: mark(),
    },
  ];
}
