// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  block,
  unlessSame,
  globalGet,
  i32Const as n,
  localGet as get,
  localTee as tee,
  miss,
  objectAs,
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { entryField, refuseUnlessEnumerable } from "../../../runtime/wasmgc/values/plain-own-entries.js";
import { OBJECT_FIELD as O, PROP_ENTRY_FIELD as P } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { LiteralTableSlots } from "./literal-tables.js";
export interface Layout {
  texts: string[];
  size: number;
  keys: number[];
  places: number[];
}

export interface TextAnswer {
  select(entry: number, index: number): NeutralInstr[];
  read: NeutralInstr[];
}

/** The table can have changed since construction. Every expected name must be live and at its original
 * position in the enumeration. The count excludes additional own properties. */
export function literalLayoutProbe(
  d: LiteralTableSlots,
  owner: number,
  { keys, places, size }: Layout,
  index: number,
  map: number,
  text?: TextAnswer,
): NeutralInstr {
  const type = { entryTypeIdx: d.propEntry };
  const at = { entry: map + 1 };
  return block([
    // A replacement may leave the count intact but advances the creation number.
    // Reject such tables before inspecting any buckets.
    get(owner),
    recordGet(d.object, O.nextSeq),
    n(keys.length),
    { op: "i32.ne" },
    miss,
    get(owner),
    recordGet(d.object, O.count),
    n(keys.length),
    { op: "i32.ne" },
    miss,
    get(owner),
    recordGet(d.object, O.props),
    tee(map),
    // A compact record has no table yet. The ordinary walk below can materialize it.
    { op: "object.is_null" },
    miss,
    get(map),
    { op: "sequence.length" },
    n(size),
    { op: "i32.ne" },
    miss,
    ...keys.flatMap((key, i): NeutralInstr[] => [
      get(map),
      n(places[i]!),
      { op: "sequence.get", type: d.propMap },
      tee(at.entry),
      { op: "object.is_null" },
      miss,
      ...entryField(type, at, P.key),
      globalGet(key),
      objectAs(COMPARABLE_OBJECT),
      ...unlessSame,
      ...refuseUnlessEnumerable(type, at, 0, flags.tombstone | (text ? flags.accessor : 0)),
      ...entryField(type, at, P.seq),
      n(i),
      { op: "i32.ne" },
      miss,
      ...(text?.select(at.entry, i) ?? []),
    ]),
    globalGet(index),
    ...(text?.read ?? []),
    { op: "return" },
  ]);
}
