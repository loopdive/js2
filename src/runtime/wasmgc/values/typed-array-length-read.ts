// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9672) `js.object.typed-array-read-length(object) -> length`: what `object.length` answers where `object` is a
 * TypedArray that takes it from the realm's getter, else NaN: the caller then reads the property the general way, which
 * looks at three tables and calls the getter.
 *
 * The getter answers where the TypedArray has no property of its own and its two prototypes are the realm's as they were
 * made. Each carries the guard mark until a write changes it. The first one is not compared: whatever else has the mark
 * and links to %TypedArray.prototype% has no `length` of its own either.
 */
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { REALM_BRAND } from "../../contracts/native-realm-catalog.js";
import { f64Const as f64, ifEmpty, localGet as get, localSet as set, recordGet } from "./emit-idioms.js";
import { OBJECT_FIELD } from "./object-layouts.js";
import { asOrdinaryObject, hasGuardMark } from "./ordinary-object-descriptor-common.js";
import { carrierOf, isBranded, type CarrierOperands, type Definition } from "./realm-buffer-bodies.js";
import { liveElementCount } from "./realm-typed-array-bodies.js";

export interface TypedArrayLengthOperands extends CarrierOperands {
  readonly objectTypeIdx: number;
  /** The global that holds %TypedArray.prototype%, where the realm's mark tells that no write has changed it. */
  readonly guardedPrototype?: number;
}

export function buildTypedArrayReadLengthDefinition(d: TypedArrayLengthOperands): Definition {
  if (d.guardedPrototype === undefined) return { locals: [], body: [f64(NaN)] };
  const [object, prototype] = [0, 1];
  const shared: NeutralInstr = { op: "global.get", index: d.guardedPrototype };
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
