// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9450) The copy that a loop over the elements of two typed arrays makes, as one copy of their bytes. */
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { REALM_BRAND } from "../../contracts/native-realm-catalog.js";
import { TYPED_ARRAY_COPY_END } from "../../contracts/realm-buffer-family.js";
import { f64Const as f64, i32Const as i32, localGet as get, localSet as set, localTee as tee } from "./emit-idioms.js";
import {
  carrierLocal,
  carrierOf,
  copyBytes,
  type Definition,
  elementSize,
  isBranded,
  type RealmBufferOperands,
  sameBytes,
  slotOf,
  viewedBuffer,
} from "./realm-buffer-bodies.js";
import { whereViewsImmutable } from "./realm-immutable-buffer-bodies.js";
import { elementStart, liveElementCount } from "./realm-typed-array-bodies.js";

const [TARGET, SOURCE, TARGET_BASE, SOURCE_BASE, START, END, KIND_OF_END] = [0, 1, 2, 3, 4, 5, 6];
const LOCALS = { target: 7, source: 8, size: 9, targetByte: 10, sourceByte: 11, bytes: 12 } as const;
const miss: NeutralInstr = { op: "br_if", depth: 0 };
const missUnless: NeutralInstr[] = [{ op: "i32.eqz" }, miss];

/**
 * `js.object.typed-array-copy(target, source, targetBase, sourceBase, start, end, kindOfEnd) -> done`. The loop copies
 * elements one after the other, so a target that begins inside the source would read what it wrote: that is no copy.
 * Neither is one with a place that either array has not, or that is no integer. (#9475) A copy through a clone of the
 * source reads all of it first, as one copy of memory does.
 */
export function buildTypedArrayCopyDefinition(d: RealmBufferOperands): Definition {
  const { target, source, size, targetByte, sourceByte, bytes } = LOCALS;
  /** The Number in `local` is an integer of 32 bits. */
  const isInteger = (local: number): NeutralInstr[] => [
    get(local),
    { op: "i32.trunc_sat_f64_s" },
    { op: "f64.convert_i32_s" },
    get(local),
    { op: "f64.eq" },
  ];
  /** All places from `start` to `end` behind `base` are elements of the array in `view`. */
  const holdsPlaces = (view: number, base: number): NeutralInstr[] => [
    get(base),
    get(START),
    { op: "f64.add" },
    f64(0),
    { op: "f64.ge" },
    get(base),
    get(END),
    { op: "f64.add" },
    ...liveElementCount(d, [get(view)]),
    { op: "f64.convert_i32_s" },
    { op: "f64.le" },
    { op: "i32.and" },
  ];
  const firstByte = (view: number, base: number): NeutralInstr[] =>
    elementStart(d, [get(view)], [get(base), get(START), { op: "f64.add" }], get(size));
  const lengthAsEnd = (kind: number, view: number): NeutralInstr[] => [
    get(KIND_OF_END),
    i32(kind),
    { op: "i32.eq" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [...liveElementCount(d, [get(view)]), { op: "f64.convert_i32_s" }, set(END)],
    },
  ];
  const data = (view: number): NeutralInstr[] => [get(view), slotOf(d, "data")];
  return {
    locals: [
      carrierLocal(d, "targetView"),
      carrierLocal(d, "sourceView"),
      ...["size", "targetByte", "sourceByte", "bytes"].map((name) => ({ name, type: { kind: "i32" } as const })),
    ],
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...[TARGET, SOURCE].flatMap((local) => [...isBranded(d, local, REALM_BRAND.typedArray), ...missUnless]),
          ...carrierOf(d, TARGET),
          tee(target),
          slotOf(d, "element"),
          ...carrierOf(d, SOURCE),
          tee(source),
          slotOf(d, "element"),
          { op: "i32.ne" },
          miss,
          ...whereViewsImmutable(d, [get(target)], [i32(0), { op: "return" }]),
          ...lengthAsEnd(TYPED_ARRAY_COPY_END["target length"], target),
          ...lengthAsEnd(TYPED_ARRAY_COPY_END["source length"], source),
          ...[TARGET_BASE, SOURCE_BASE, START, END].flatMap((local) => [...isInteger(local), ...missUnless]),
          get(START),
          get(END),
          { op: "f64.lt" },
          ...missUnless,
          ...holdsPlaces(target, TARGET_BASE),
          ...holdsPlaces(source, SOURCE_BASE),
          { op: "i32.and" },
          ...missUnless,
          ...elementSize(d, [get(target), slotOf(d, "element")]),
          set(size),
          get(END),
          get(START),
          { op: "f64.sub" },
          { op: "i32.trunc_sat_f64_s" },
          get(size),
          { op: "i32.mul" },
          set(bytes),
          ...firstByte(target, TARGET_BASE),
          set(targetByte),
          ...firstByte(source, SOURCE_BASE),
          set(sourceByte),
          // 0 < targetByte - sourceByte < bytes, with one comparison: what is not above 0 turns into a large number.
          get(targetByte),
          get(sourceByte),
          { op: "i32.sub" },
          i32(1),
          { op: "i32.sub" },
          get(bytes),
          i32(1),
          { op: "i32.sub" },
          { op: "i32.lt_u" },
          ...sameBytes(d, viewedBuffer(d, [get(target)]), viewedBuffer(d, [get(source)]), [
            ...data(target),
            ...data(source),
            { op: "object.same" },
          ]),
          { op: "i32.and" },
          get(KIND_OF_END),
          i32(TYPED_ARRAY_COPY_END["count of a clone"]),
          { op: "i32.ne" },
          { op: "i32.and" },
          miss,
          ...copyBytes(d, [[get(target)], [get(targetByte)]], [[get(source)], [get(sourceByte)]], [get(bytes)]),
          i32(1),
          { op: "return" },
        ],
      },
      i32(0),
    ],
  };
}
