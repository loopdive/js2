// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { BUILTIN_REALM_INITIALIZED } from "./builtin-function-bodies.js";
import { i32Const as n, localGet as get, localSet as set, localTee as tee } from "./emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import {
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
} from "./ordinary-object-descriptor-common.js";
import type { FuncHandle, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import {
  COMPARABLE_OBJECT,
  SMALL_INTEGER,
  type NeutralInstr,
  type PlainInstr,
} from "../../../wasm/model/neutral-instructions.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";

const miss: NeutralInstr = { op: "br_if", depth: 0 };
const test = (typeIdx: number): NeutralInstr => ({ op: "object.is", type: typeIdx });
const cast = (typeIdx: number): NeutralInstr => ({ op: "object.as", type: typeIdx });
const field = (typeIdx: number, fieldIdx: number): NeutralInstr => ({
  op: "record.get",
  type: typeIdx,
  field: fieldIdx,
});
const call = (funcIdx: FuncHandle): PlainInstr => ({ op: "call", funcIdx });

/** The substring allocates before the position write. Only failed pure guards
 * return the null miss marker. The caller evaluates the suffix after commit. */
export function buildCursorSliceAdvance(
  d: Pick<BuiltinFunctionPrototypeOperands, "state" | "objectTypeIdx" | "entryTypeIdx" | "findOrdinary">,
  string: number,
  sliceKey: readonly NeutralInstr[],
  slice: FuncHandle,
  probe: FuncHandle,
  substring: FuncHandle,
): { locals: LocalDef[]; body: NeutralInstr[] } {
  const { objectTypeIdx: obj, entryTypeIdx: entry } = d;
  const [raw, receiver, cell, input, start, end, result] = [4, 5, 6, 7, 8, 9, 10];
  const any: ValType = { kind: "anyref" };
  const i32: ValType = { kind: "i32" };
  const ref = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });
  const from = { op: "value.to_object" } as const;
  const to = { op: "value.from_object" } as const;
  const eqz = { op: "i32.eqz" } as const;
  const checkedCast = (typeIdx: number): NeutralInstr[] => [
    tee(raw),
    test(typeIdx),
    eqz,
    miss,
    get(raw),
    cast(typeIdx),
  ];
  const ownData = (key: number, writable: boolean): NeutralInstr[] => [
    get(receiver),
    { op: "object.non_null" },
    get(key),
    call(d.findOrdinary),
    tee(cell),
    { op: "object.is_null" },
    miss,
    ...maskOwnDataEntryFlags(entry, cell, writable),
    ...(writable ? [n(flags.writable), { op: "i32.ne" } as const] : []),
    miss,
    get(cell),
    field(entry, PROP_ENTRY_FIELD.value),
  ];
  const i31: NeutralInstr = { op: "integer.unbox" };
  return {
    locals: [
      { name: "value", type: any },
      { name: "ordinaryReceiver", type: ref(obj) },
      { name: "ownCell", type: ref(entry) },
      { name: "primitiveString", type: ref(string) },
      { name: "cursorStart", type: i32 },
      { name: "cursorEnd", type: i32 },
      { name: "slice", type: { kind: "externref" } },
    ],
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          { op: "global.get", index: d.state },
          n(BUILTIN_REALM_INITIALIZED),
          { op: "i32.ne" },
          miss,
          get(0),
          from,
          ...checkedCast(obj),
          tee(receiver),
          field(obj, OBJECT_FIELD.flags),
          miss,
          ...ownData(1, false),
          ...checkedCast(string),
          set(input),
          // A live own data member is safe to inspect. The original builtin
          // carrier proves identity even after a replacement or prototype change.
          get(input),
          to,
          ...sliceKey,
          call(probe),
          from,
          ...checkedCast(COMPARABLE_OBJECT),
          call(slice),
          from,
          cast(COMPARABLE_OBJECT),
          { op: "object.same" },
          eqz,
          miss,
          ...ownData(2, true),
          ...checkedCast(SMALL_INTEGER),
          i31,
          tee(start),
          n(0),
          { op: "i32.lt_s" },
          miss,
          get(3),
          from,
          ...checkedCast(SMALL_INTEGER),
          i31,
          tee(end),
          n(0),
          { op: "i32.lt_s" },
          miss,
          // Both inputs are nonnegative i31, so their sum cannot wrap i32.
          get(start),
          get(end),
          { op: "i32.add" },
          tee(end),
          n(0x3fffffff),
          { op: "i32.gt_u" },
          miss,
          get(end),
          get(input),
          field(string, 0),
          { op: "i32.gt_u" },
          miss,
          get(input),
          to,
          get(start),
          get(end),
          call(substring),
          set(result),
          get(cell),
          get(end),
          { op: "integer.box" },
          { op: "record.set", type: entry, field: PROP_ENTRY_FIELD.value },
          get(result),
          { op: "return" },
        ],
      },
      { op: "value.null" },
    ],
  };
}
