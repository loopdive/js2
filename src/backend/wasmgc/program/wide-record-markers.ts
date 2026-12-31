// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10523) A change of representation belongs to one (record, slot). The shape still answers key and
// descriptor questions. No getter, coercion or user-visible write runs while changing storage.
import {
  block,
  i32Const as n,
  i64Const,
  ifEmpty,
  localGet as get,
  localTee as tee,
  miss,
  nullableRef,
  objectAs,
  objectIs,
  objectNull,
  recordGet,
  recordSet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { HOLE_F64_BITS, MOVED_F64_BITS } from "../../../shared/contracts/f64-value-markers.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import { ANY_OBJECT, type NeutralInstr, SMALL_INTEGER } from "../../../wasm/model/neutral-instructions.js";
import type { NativeNumberSlots } from "./number-projection.js";
import { type ExpectedField, FIXED, type WideLayout } from "./wide-record-layout.js";

type Kind = ExpectedField["kind"];
type Fn = WasmFunction<NeutralInstr>;

// An i31 payload cannot be either sentinel. All incoming NaNs stay boxed, including crafted payloads.
const HOLE = -2147483648;
const MOVED = HOLE + 1;
const side = (d: WideLayout) => d.fixedField + FIXED;
const bits = (kind: Kind, moved: boolean): NeutralInstr[] =>
  kind === "i32"
    ? [n(moved ? MOVED : HOLE)]
    : [i64Const(moved ? MOVED_F64_BITS : HOLE_F64_BITS), { op: "f64.reinterpret_i64" }];

const markerTest = (kind: Kind, moved: boolean): NeutralInstr[] =>
  kind === "i32"
    ? [n(moved ? MOVED : HOLE), { op: "i32.eq" }]
    : [{ op: "i64.reinterpret_f64" }, i64Const(moved ? MOVED_F64_BITS : HOLE_F64_BITS), { op: "i64.eq" }];

export function emptyFixed(d: WideLayout, slot: number): NeutralInstr[] {
  const field = d.expected?.get(slot);
  return field ? bits(field.kind, false) : [objectNull(ANY_OBJECT)];
}

/** A moved cell is an own data field even if the value in its side table is null. */
export function vacantFixed(d: WideLayout, slot: number): NeutralInstr[] {
  const field = d.expected?.get(slot);
  return [
    recordGet(d.record, d.fixedField + slot),
    ...(field ? markerTest(field.kind, false) : [{ op: "object.is_null" } as const]),
  ];
}

/** (record, index in dense side table, value). Allocate on the first mismatch only. */
export function writeMoved(d: WideLayout, typeIdx: number): Fn {
  return {
    name: "__write_moved_field",
    typeIdx,
    exported: false,
    locals: [{ name: "values", type: nullableRef(d.values) }],
    body: [
      get(0),
      recordGet(d.record, side(d)),
      tee(3),
      { op: "object.is_null" },
      ifEmpty<NeutralInstr>([
        get(0),
        n(d.expected!.size),
        { op: "sequence.new_default", type: d.values },
        tee(3),
        recordSet(d.record, side(d)),
      ]),
      get(3),
      get(1),
      get(2),
      { op: "sequence.set", type: d.values },
    ],
  };
}

/** Load once. Only the exceptional arm distinguishes a hole from a moved value. */
export function readExpected(
  d: WideLayout,
  typeIdx: number,
  slot: number,
  index: number,
  kind: Kind,
  box: number | undefined,
): Fn {
  const fast: NeutralInstr[] = kind === "i32" ? [n(-1073741824), { op: "i32.ge_s" }] : [get(1), { op: "f64.eq" }];
  return {
    name: "__read_expected_" + kind + "_" + slot,
    typeIdx,
    exported: false,
    locals: [{ name: "payload", type: { kind } }],
    body: [
      get(0),
      recordGet(d.record, d.fixedField + slot),
      tee(1),
      ...fast,
      ifEmpty<NeutralInstr>([
        get(1),
        kind === "i32" ? { op: "integer.box" } : { op: "call", funcIdx: box! },
        { op: "return" },
      ]),
      get(1),
      ...markerTest(kind, false),
      ifEmpty<NeutralInstr>([objectNull(ANY_OBJECT), { op: "return" }]),
      get(0),
      recordGet(d.record, side(d)),
      n(index),
      { op: "sequence.get", type: d.values },
    ],
  };
}

/** Once moved, stores update the same side cell, even when a later value would fit again. */
export function writeExpected(
  d: WideLayout,
  typeIdx: number,
  slot: number,
  index: number,
  kind: Kind,
  numbers: NativeNumberSlots | undefined,
  spill: number,
): Fn {
  const field = d.fixedField + slot;
  const fits: NeutralInstr[] =
    kind === "i32"
      ? [
          get(1),
          objectIs(SMALL_INTEGER),
          { op: "i32.eqz" },
          miss,
          get(0),
          get(1),
          objectAs(SMALL_INTEGER),
          { op: "integer.unbox" },
        ]
      : [
          get(1),
          { op: "call", funcIdx: numbers!.isNumber },
          { op: "i32.eqz" },
          miss,
          get(1),
          { op: "call", funcIdx: numbers!.unboxNumber },
          tee(2),
          get(2),
          { op: "f64.ne" },
          miss,
          get(0),
          get(2),
        ];
  return {
    name: "__write_expected_" + kind + "_" + slot,
    typeIdx,
    exported: false,
    locals: kind === "i32" ? [] : [{ name: "number", type: { kind: "f64" } }],
    body: [
      block([
        get(0),
        recordGet(d.record, field),
        ...markerTest(kind, true),
        miss,
        ...fits,
        recordSet(d.record, field),
        { op: "return" },
      ]),
      get(0),
      n(index),
      get(1),
      { op: "call", funcIdx: spill },
      get(0),
      ...bits(kind, true),
      recordSet(d.record, field),
    ],
  };
}
