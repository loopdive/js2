// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8552) The property operations that take an integer index as an f64 (`js.object.get-index` and its siblings): the
 * index becomes its key, then the function of the general operation answers, so every kind of object keeps the one
 * implementation it has.
 */
import { FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";
import type { IndexOperation } from "../../../shared/contracts/index-operations.js";
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { f64Const as f64, localGet as get } from "./emit-idioms.js";

const [OBJECT, INDEX, VALUE] = [0, 1, 2];

/** What each general operation takes after the object and the key. */
const OPERANDS_AFTER_KEY = {
  get: [get(OBJECT)],
  has: [],
  set: [get(VALUE), get(OBJECT)],
  create: [get(VALUE), f64(FULL_DATA_DESCRIPTOR)],
  delete: [],
} satisfies Record<IndexOperation, PlainInstr[]>;

/** `numberKey` answers the key of an f64 index, `general` is the operation on a key. */
export function buildIndexOperationDefinition(
  operation: IndexOperation,
  { numberKey, general }: { readonly numberKey: FuncHandle; readonly general: FuncHandle },
): { locals: LocalDef[]; body: NeutralInstr[] } {
  return {
    locals: [],
    body: [
      get(OBJECT),
      get(INDEX),
      { op: "call", funcIdx: numberKey },
      ...OPERANDS_AFTER_KEY[operation],
      { op: "call", funcIdx: general },
    ],
  };
}
