// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7932) The buffer family on the dynamic-value legalization, beside Date (`dynamic-date.ts`): `new ArrayBuffer(…)`
 * and `new DataView(…)` with the realm's constructor as callee (§25.1.4.1, §25.3.2.1), and DataView.prototype's
 * accessors by the callee's identity (GetViewValue and SetViewValue, §25.3.1.5-6).
 *
 * This module writes the steps that can run the program's code, in the specification's order (ToNumber of an index, a
 * length or a value, ToBoolean of `littleEndian`); the realm's bodies own every step on the internal slots, the
 * RangeErrors included (`realm-buffer-bodies.ts`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import {
  DATA_VIEW_ACCESSES,
  REALM_BRAND,
  type DataViewMethod,
  type RealmConstructor,
} from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { receiverKinds } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, requiresNew, typeErrorAnswer, type RealmConstruction } from "./dynamic-realm-calls.js";
import { i32Const } from "./dynamic-value-chains.js";
import { isOrdinaryObject, type CarrierKind } from "./dynamic-value-kinds.js";
import { CARRIER, carried, numberConst, statementIf } from "./dynamic-value-types.js";

type Arm = (result: IrValueId) => IrInstr[];

/** ToIndex(`value`) into the f64 `result` (§7.1.22): an absent value is 0, as `undefined` is. */
export function toIndex(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId | undefined,
  result: IrValueId,
): IrInstr[] {
  if (value === undefined) return [numberConst(0, result)];
  const number = b.fresh();
  return [...b.toNumber(instr, value, number), realmCall("js.object.to-index", [number], result)];
}

/** `then` where the object `value` carries the realm brand `brand`, else `otherwise`. */
export const branded =
  (b: ObjectStaticBuilders, value: IrValueId, brand: number, then: Arm, otherwise: Arm): Arm =>
  (r) => {
    const test = b.fresh();
    return [
      ...b.selectorCall("js.object.has-brand", [value], brand, test),
      b.branch(test, then, otherwise, r, CARRIER),
    ];
  };

/**
 * `whole` where `value` (of `kinds`) is an object carrying `brand`, else the TypeError `message`: RequireInternalSlot
 * (§10.1.15), (#8070) ValidateTypedArray's too, into `result`.
 */
export function requireBrand(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  kinds: readonly CarrierKind[],
  brand: number,
  message: string,
  whole: Arm,
  result: IrValueId,
): IrInstr[] {
  const mismatch: Arm = (r) => typeErrorAnswer(b, instr, message, r);
  return b.kindChain(
    instr,
    value,
    result,
    (kind, r) => (isOrdinaryObject(kind) ? branded(b, value, brand, whole, mismatch)(r) : mismatch(r)),
    kinds,
    CARRIER,
  );
}

/**
 * {@link requireBrand} of the receiver of `call` to the built-in `<prototype>.<method>`: DataView.prototype's
 * RequireInternalSlot, (#8070) %TypedArray.prototype%'s ValidateTypedArray. Neither checks a detached or out-of-bounds
 * TypedArray yet: the realm has no detach and no resizable buffer.
 */
export function requireReceiverBrand(
  b: ObjectStaticBuilders,
  { instr, receiver, detached }: BuiltinCall,
  brand: number,
  prototype: string,
  method: string,
  whole: Arm,
  result: IrValueId,
): IrInstr[] {
  const message = `Method ${prototype}.prototype.${method} called on incompatible receiver`;
  return requireBrand(b, instr, receiver, receiverKinds(b, receiver, detached), brand, message, whole, result);
}

/** The statements `present` where the argument `value` is given and not `undefined`, else `absent`. */
export function unlessUndefined(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId | undefined,
  present: () => IrInstr[],
  absent: IrInstr[] = [],
): IrInstr[] {
  if (value === undefined) return absent;
  if (!b.kinds.kindsOf(value).includes("undefined")) return present();
  const test = b.fresh();
  return [...b.anyKind(instr, ["undefined"], value, test), statementIf(test, absent, present())];
}

/** `new ArrayBuffer(length)`: a resizable buffer's options argument is not modelled. */
function arrayBuffer(b: ObjectStaticBuilders, instr: IrInstr, args: readonly IrValueId[], result: IrValueId) {
  if (args.length > 1) return b.abort(instr, "ArrayBuffer options (a resizable buffer)", result);
  const length = b.fresh();
  return [...toIndex(b, instr, args[0], length), realmCall("js.object.create-array-buffer", [length], result)];
}

/**
 * `new DataView(buffer, byteOffset, byteLength)`: the view to the buffer's end from the offset, then narrowed where a
 * length is given, each a RangeError past the buffer.
 */
function dataView(b: ObjectStaticBuilders, instr: IrInstr, args: readonly IrValueId[], result: IrValueId) {
  const message = "First argument to DataView constructor must be an ArrayBuffer";
  const [buffer, byteOffset, byteLength] = args;
  if (buffer === undefined) return typeErrorAnswer(b, instr, message, result);
  const create: Arm = (r) => {
    const [offset, view] = [b.fresh(), b.fresh()];
    return [
      ...toIndex(b, instr, byteOffset, offset),
      realmCall("js.object.create-data-view", [buffer, offset], view),
      ...unlessUndefined(b, instr, byteLength, () => {
        const length = b.fresh();
        return [...toIndex(b, instr, byteLength, length), realmCall("js.object.data-view-length", [view, length])];
      }),
      carried(view, r),
    ];
  };
  return requireBrand(b, instr, buffer, b.kinds.kindsOf(buffer), REALM_BRAND.arrayBuffer, message, create, result);
}

/** `new` of the realm's buffer constructor `ctor`; its call without `new` is the TypeError. */
export function dynamicBufferConstruction(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  ctor: RealmConstructor<"buffer">,
  args: readonly IrValueId[],
): IrInstr[] {
  const result = instr.result!;
  const withoutNew = requiresNew(b, instr, ctor.name, result);
  if (withoutNew) return withoutNew;
  return ctor.name === "ArrayBuffer" ? arrayBuffer(b, instr, args, result) : dataView(b, instr, args, result);
}

/**
 * DataView.prototype's `get<Element>(byteOffset, littleEndian)` or `set<Element>(byteOffset, value, littleEndian)` on
 * the call's receiver: RequireInternalSlot, ToIndex of the offset, ToNumber of a set's value, ToBoolean, then the
 * realm's read or write, whose bounds check follows every conversion.
 */
export function dataViewMethod(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  name: DataViewMethod,
  result: IrValueId,
): IrInstr[] {
  const { instr, receiver, args } = call;
  const { selector, stores } = DATA_VIEW_ACCESSES[name];
  const [byteOffset, value, littleEndian] = stores ? args : [args[0], undefined, args[1]];
  const access: Arm = (r) => {
    const [index, number, little, answer] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
    const converted = [
      ...toIndex(b, instr, byteOffset, index),
      ...(!stores ? [] : value === undefined ? [numberConst(NaN, number)] : b.toNumber(instr, value, number)),
      littleEndian === undefined
        ? i32Const(0, little)
        : b.intrinsic(instr, "js.value.to_boolean", [littleEndian], little),
    ];
    return stores
      ? [
          ...converted,
          ...b.selectorCall("js.object.data-view-set", [receiver, index, number, little], selector, null),
          b.intrinsic(instr, "js.value.undefined", [], r),
        ]
      : [
          ...converted,
          ...b.selectorCall("js.object.data-view-get", [receiver, index, little], selector, answer),
          b.intrinsic(instr, "js.number.box", [answer], r),
        ];
  };
  return requireReceiverBrand(b, call, REALM_BRAND.dataView, "DataView", name, access, result);
}
