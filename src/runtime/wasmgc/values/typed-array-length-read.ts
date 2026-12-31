// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9680) `js.object.typed-array-read-length(object) -> length`: what `object.length` answers where `object` is a
 * TypedArray that takes it from the realm's getter, else NaN: the caller then reads the property the general way, which
 * looks at three tables and calls the getter.
 *
 * The getter answers where the TypedArray has no property of its own and its two prototypes are the realm's as they were
 * made. Each carries the guard mark until a write changes it. The first one is not compared: whatever else has the mark
 * and links to %TypedArray.prototype% has no `length` of its own either.
 */
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { REALM_BRAND } from "../../contracts/native-realm-catalog.js";
import {
  f64Const as f64,
  i32Const as i32,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
  recordGet,
} from "./emit-idioms.js";
import { OBJECT_FIELD } from "./object-layouts.js";
import { asOrdinaryObject, hasGuardMark } from "./ordinary-object-descriptor-common.js";
import {
  carrierLocal,
  carrierOf,
  isBranded,
  type CarrierOperands,
  type Definition,
  viewOutOfBounds,
} from "./realm-buffer-bodies.js";
import { whereViewsImmutable } from "./realm-immutable-buffer-bodies.js";
import { liveElementCount, type RealmTypedArrayOperands, unlessNumbers } from "./realm-typed-array-bodies.js";

export interface TypedArrayLengthOperands extends CarrierOperands {
  readonly objectTypeIdx: number;
  /** The global that holds %TypedArray.prototype%. */
  readonly typedArrayPrototype: number;
}

export function buildTypedArrayReadLengthDefinition(d: TypedArrayLengthOperands): Definition {
  const [object, prototype] = [0, 1];
  const shared: NeutralInstr = { op: "global.get", index: d.typedArrayPrototype };
  const parentOf = (local: number): NeutralInstr[] => [
    get(local),
    ...asOrdinaryObject(d.objectTypeIdx),
    recordGet(d.objectTypeIdx, OBJECT_FIELD.proto),
  ];
  const leave = ifEmpty([f64(NaN), { op: "return" }]);
  const unless = (test: readonly NeutralInstr[]): NeutralInstr[] => [...test, { op: "i32.eqz" }, leave];
  return {
    locals: [{ name: "prototype", type: { kind: "externref" } }],
    body: [
      ...unless(isBranded(d, object, REALM_BRAND.typedArray)),
      get(object),
      ...asOrdinaryObject(d.objectTypeIdx),
      recordGet(d.objectTypeIdx, OBJECT_FIELD.count),
      leave,
      ...parentOf(object),
      { op: "value.from_object" },
      set(prototype),
      get(prototype),
      { op: "object.is_null" },
      leave,
      ...unless(hasGuardMark(d.objectTypeIdx, [get(prototype)])),
      ...unless([...parentOf(prototype), shared, ...asOrdinaryObject(d.objectTypeIdx), { op: "object.same" }]),
      ...unless(hasGuardMark(d.objectTypeIdx, [shared])),
      ...liveElementCount(d, carrierOf(d, object)),
      { op: "f64.convert_i32_s" },
    ],
  };
}

export interface HeldLengthOperands extends RealmTypedArrayOperands {
  /** {@link buildTypedArrayReadLengthDefinition}. */
  readonly readLength: FuncHandle;
}

/**
 * `js.object.typed-array-held-length(object) -> length: i32`: the same where the elements are Numbers
 * in bounds that may change, else -1. A loop that calls nothing keeps such an array: its buffer, its window and its
 * length stay as they are.
 */
export function buildHeldLengthDefinition(d: HeldLengthOperands): Definition {
  const [length, view] = [1, 2];
  const none: NeutralInstr[] = [i32(-1), { op: "return" }];
  return {
    locals: [{ name: "length", type: { kind: "f64" } }, carrierLocal(d, "view")],
    body: [
      get(0),
      { op: "call", funcIdx: d.readLength },
      tee(length),
      get(length),
      { op: "f64.ne" },
      ifEmpty(none),
      ...carrierOf(d, 0),
      set(view),
      ...unlessNumbers(d, view, i32(-1)),
      ...whereViewsImmutable(d, [get(view)], none),
      ...viewOutOfBounds(d, [get(view)]),
      ifEmpty(none),
      get(length),
      { op: "i32.trunc_sat_f64_s" },
    ],
  };
}
