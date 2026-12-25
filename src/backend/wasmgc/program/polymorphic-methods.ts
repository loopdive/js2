// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8878) The call of a method name with several implementations: one function per set of candidates reads the private
 * tag of the closure once and calls the candidate that has it. Every other callee takes the ordinary dispatcher.
 */
import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";

/** A closure type with a private tag, and the field that holds it. */
export interface TagCarrier {
  readonly type: number;
  readonly field: number;
}

export interface Candidate {
  readonly tag: number;
  /** Calls the candidate with the parameters of the wrapper and returns its answer. */
  readonly enter: NeutralInstr[];
}

/** Parameters: the receiver, the callee and `arity` arguments, as for the dispatcher. */
export function polymorphicMethod(
  name: string,
  typeIdx: number,
  arity: number,
  dispatcher: number,
  carrier: TagCarrier,
  candidates: readonly Candidate[],
): WasmFunction<NeutralInstr> {
  const callee = 1,
    tag = arity + 2;
  return {
    name,
    typeIdx,
    exported: false,
    locals: [{ name: "tag", type: { kind: "i32" } }],
    body: [
      get(callee),
      { op: "object.is", type: carrier.type },
      ifEmpty([
        get(callee),
        { op: "object.as", type: carrier.type },
        { op: "record.get", type: carrier.type, field: carrier.field },
        set(tag),
        ...candidates.flatMap((row): NeutralInstr[] => [get(tag), n(row.tag), { op: "i32.eq" }, ifEmpty(row.enter)]),
      ]),
      ...Array.from({ length: arity + 2 }, (_, i) => get(i)),
      { op: "call", funcIdx: dispatcher },
    ],
  };
}
