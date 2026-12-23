// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localTee as tee,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { guardOrdinaryObject, type OrdinaryLookup } from "../../../runtime/wasmgc/values/fresh-ordinary-record-body.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { RecordLayout } from "./compact-record-storage.js";

export const ordinaryLookup = (d: RecordLayout): OrdinaryLookup => ({
  objectType: d.object,
  findOwn: d.findOwn,
  stringWrapperType: d.stringWrapper,
});

/**
 * Whether the prototype in local `holder` has the key itself. Its live property is then in `cell`. The function answers
 * 0 where the chain ends or its next object is no ordinary one.
 */
export function ownOnPrototype(d: RecordLayout, holder: number, key: number, cell: number): NeutralInstr[] {
  return [
    get(holder),
    { op: "object.is_null" },
    ifEmpty([n(0), { op: "return" }]),
    ...guardOrdinaryObject(ordinaryLookup(d), holder),
    get(holder),
    { op: "object.non_null" },
    get(key),
    { op: "call", funcIdx: d.findOwn },
    tee(cell),
    { op: "object.is_null" },
    { op: "i32.eqz" },
  ];
}
