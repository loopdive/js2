// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7932) The buffer family on the dynamic-value legalization, beside Date (`dynamic-date.ts`): `new ArrayBuffer(…)`,
 * (#8365) `new SharedArrayBuffer(…)` and `new DataView(…)` with the realm's constructor as callee (§25.1.4.1,
 * §25.2.3.1, §25.3.2.1), and DataView.prototype's accessors by the callee's identity (GetViewValue and SetViewValue,
 * §25.3.1.5-6); (#8168) the host's DetachArrayBuffer entry; (#8571) ArrayBuffer.prototype's transfers (§25.1.6.7-8)
 * and (#8692) resize (§25.1.6.5), (#8929) and SharedArrayBuffer.prototype's grow (§25.2.5.3).
 *
 * This module writes the steps that can run the program's code, in the specification's order (ToNumber of an index, a
 * length or a value, ToBoolean of `littleEndian`); the realm's bodies own every step on the internal slots, the
 * RangeErrors included (`realm-buffer-bodies.ts`).
 */
import { REALM_BRAND, anyBrand, type RealmBrand } from "../../shared/contracts/realm-brands.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import {
  BUFFER_CREATION,
  DATA_VIEW_ACCESSES,
  SHARED_BUFFER_CREATION,
  BUFFER_RESIZE_METHODS,
  MAX_BYTE_LENGTH_KEY,
  VARYING_BUFFER_CREATION,
  BUFFER_TRANSFER_MODE,
  type BufferTransferMethod,
  type DataViewMethod,
  type RealmConstructor,
} from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { requireMutable } from "./dynamic-array-like.js";
import { bigintOf } from "./dynamic-bigint.js";
import { requireBrand, requireReceiverBrand } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { getNamedOf } from "./dynamic-object-operations.js";
import {
  ownAllocation,
  rangeError,
  realmCall,
  requiresNew,
  typeErrorAnswer,
  unlessUndefined as valueUnlessUndefined,
  type Allocation,
  type RealmConstruction,
} from "./dynamic-realm-calls.js";
import { holdsObject } from "./dynamic-value-chains.js";
import { holdsFamily, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { CARRIER, F64, booleanConst, booleanOf, carried, numberConst, statementIf } from "./dynamic-value-types.js";

/**
 * The buffers that own their bytes: each constructor's brand, the contract that creates its objects, what its form of
 * varying length is called, and the contracts that create and resize an object of that form.
 */
export const BYTE_BUFFERS = {
  ArrayBuffer: {
    brand: REALM_BRAND.arrayBuffer,
    create: BUFFER_CREATION.ArrayBuffer,
    varying: "resizable",
    createVarying: VARYING_BUFFER_CREATION.ArrayBuffer,
    resize: "js.object.resize-array-buffer",
  },
  SharedArrayBuffer: {
    brand: REALM_BRAND.sharedArrayBuffer,
    create: SHARED_BUFFER_CREATION.SharedArrayBuffer,
    varying: "growable",
    createVarying: VARYING_BUFFER_CREATION.SharedArrayBuffer,
    resize: "js.object.grow-shared-array-buffer",
  },
} as const;
export type ByteBuffer = keyof typeof BYTE_BUFFERS;

/** The brands of the buffers a view of `program` may be on. */
export const viewedBufferBrands = (program: LegalizationProgram): RealmBrand =>
  holdsFamily(program, "sharedBuffer")
    ? anyBrand(BYTE_BUFFERS.ArrayBuffer.brand, BYTE_BUFFERS.SharedArrayBuffer.brand)
    : BYTE_BUFFERS.ArrayBuffer.brand;

type Arm = (result: IrValueId) => IrInstr[];
type Call = Extract<IrInstr, { kind: "call" }>;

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

/**
 * `new ArrayBuffer(length, options)` or its shared sibling: an options object may ask for a buffer of varying length
 * (GetArrayBufferMaxByteLengthOption, §25.1.3.7), (#8692) in a program that spells the option.
 */
function byteBuffer(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  name: ByteBuffer,
  args: readonly IrValueId[],
  result: IrValueId,
  allocate: Allocation = ownAllocation,
) {
  const [byteLength, options] = args;
  const { create: contract, varying } = BYTE_BUFFERS[name];
  const create: Arm = (r) => {
    const length = b.fresh();
    const make: Arm = (made) => [realmCall(contract, [length], made)];
    return [...toIndex(b, instr, byteLength, length), ...allocate(make)(r)];
  };
  const object = options === undefined ? undefined : holdsObject(b, instr, options);
  if (object === undefined || object.known === false) return create(result);
  const varies: Arm = (r) =>
    b.program.objects.resizableBuffers
      ? varyingBuffer(b, instr, name, byteLength, options!, allocate, r)
      : b.abort(instr, `${name} options (a ${varying} buffer)`, r);
  return [...object.instrs, b.branch(object.cond, varies, create, result, CARRIER)];
}

/** ToIndex of the once-evaluated `value` into the f64 `result`, NaN where it is absent or `undefined`. */
function optionalIndex(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId | undefined,
  result: IrValueId,
): IrInstr[] {
  const absent: Arm = (r) => [numberConst(NaN, r)];
  const present = (): Arm => (r) => toIndex(b, instr, value, r);
  return valueUnlessUndefined(b, instr, value, { absent, present }, result, F64);
}

/** (#8692) A buffer of `byteLength` under the maximum the object `options` names, or of a fixed length. */
function varyingBuffer(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  name: ByteBuffer,
  byteLength: IrValueId | undefined,
  options: IrValueId,
  allocate: Allocation,
  result: IrValueId,
): IrInstr[] {
  const [length, option, maximum, above] = Array.from({ length: 4 }, b.fresh);
  const read = getNamedOf(b, options, MAX_BYTE_LENGTH_KEY, option);
  return [
    ...toIndex(b, instr, byteLength, length),
    ...read.instrs,
    read.get,
    ...optionalIndex(b, instr, option, maximum),
    // §25.1.3.1 step 3 precedes the read of newTarget's `prototype`. False for a maximum of NaN.
    booleanOf("f64.lt", maximum, length, above),
    statementIf(above, rangeError({ ...b, carrier: CARRIER }, "Array buffer allocation failed")),
    ...allocate((made) => [realmCall(BYTE_BUFFERS[name].createVarying, [length, maximum], made)])(result),
  ];
}

/** `view` narrowed to `length`, the RangeError past its buffer; a length of NaN or none leaves it. */
function narrowed(b: ObjectStaticBuilders, view: IrValueId, length: IrValueId | undefined): IrInstr[] {
  if (length === undefined) return [];
  const given = b.fresh();
  return [
    booleanOf("f64.eq", length, length, given),
    statementIf(given, [realmCall("js.object.data-view-length", [view, length])]),
  ];
}

/**
 * `new DataView(buffer, byteOffset, byteLength)`: the view to the buffer's end from the offset, then narrowed where a
 * length is given, each a RangeError past the buffer. (#8593) The checks precede the read of newTarget's `prototype`,
 * which may detach or (#8692) resize the buffer, so after it the view is made once more, for its checks.
 */
function dataView(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  args: readonly IrValueId[],
  result: IrValueId,
  allocate?: Allocation,
) {
  const message = "First argument to DataView constructor must be an ArrayBuffer";
  const [buffer, byteOffset, byteLength] = args;
  if (buffer === undefined) return typeErrorAnswer(b, instr, message, result);
  const create: Arm = (r) => {
    const [offset, view, length, checked] = Array.from({ length: 4 }, b.fresh);
    const again: Arm = (made) => [
      realmCall(BUFFER_CREATION.DataView, [buffer, offset], checked),
      ...narrowed(b, checked, byteLength && length),
      carried(view, made),
    ];
    return [
      ...toIndex(b, instr, byteOffset, offset),
      realmCall(BUFFER_CREATION.DataView, [buffer, offset], view),
      ...(byteLength === undefined ? [] : optionalIndex(b, instr, byteLength, length)),
      ...narrowed(b, view, byteLength && length),
      ...(allocate === undefined ? [carried(view, r)] : allocate(again)(r)),
    ];
  };
  const brands = viewedBufferBrands(b.program);
  return requireBrand(b, instr, buffer, b.kinds.kindsOf(buffer), brands, message, create, result);
}

/**
 * (#8168) The Test262 host's private entry for DetachArrayBuffer (§25.1.3.5), a name no program binds: on a host
 * without `structuredClone`, `$262.detachArrayBuffer` calls it (`scripts/test262-fyi-runtime.js`), as `$262.evalScript`
 * calls `__js2wasm_global_script_eval`. The front end writes its call as the helper call of the same name.
 */
export const DETACH_ARRAY_BUFFER_ENTRY = "__js2wasm_detach_array_buffer";

/**
 * The legalized helper call `__js2wasm_detach_array_buffer(buffer)`: DetachArrayBuffer where `buffer` is a realm
 * ArrayBuffer; nothing in a program without the buffers, which holds none.
 */
export const hostDetachArrayBuffer = (b: ObjectStaticBuilders, instr: Call): IrInstr[] =>
  holdsFamily(b.program, "buffer") ? [realmCall("js.object.detach-array-buffer", [instr.args[0]!])] : [];

/**
 * (#8571) `transfer(newLength)`, `transferToFixedLength(newLength)` (§25.1.6.7-8) or (#9725)
 * `transferToImmutable(newLength)` on the call's receiver: ToIndex of a given length, then the realm's
 * ArrayBufferCopyAndDetach, whose detachment check follows it. `transfer` alone answers a resizable
 * buffer for a resizable one.
 */
export function bufferTransfer(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  name: BufferTransferMethod,
  result: IrValueId,
): IrInstr[] {
  const { instr, receiver, args } = call;
  const transfer: Arm = (r) => {
    const byteLength = b.fresh();
    return [
      ...optionalIndex(b, instr, args[0], byteLength),
      ...b.selectorCall("js.object.transfer-array-buffer", [receiver, byteLength], BUFFER_TRANSFER_MODE[name], r),
    ];
  };
  return requireReceiverBrand(b, call, BYTE_BUFFERS.ArrayBuffer.brand, "ArrayBuffer", name, transfer, result);
}

/**
 * (#8692) `resize(newLength)` on the call's receiver (§25.1.6.5), (#8929) or a shared buffer's `grow` (§25.2.5.3): the
 * TypeError for a buffer of a fixed length, before ToIndex of the length, whose conversion may detach the buffer.
 */
export function bufferResize(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  name: ByteBuffer,
  result: IrValueId,
): IrInstr[] {
  const { instr, receiver, args } = call;
  const { brand, resize } = BYTE_BUFFERS[name];
  const resized: Arm = (r) => {
    const byteLength = b.fresh();
    return [
      realmCall("js.object.require-resizable-array-buffer", [receiver]),
      ...toIndex(b, instr, args[0], byteLength),
      realmCall(resize, [receiver, byteLength]),
      b.intrinsic(instr, "js.value.undefined", [], r),
    ];
  };
  return requireReceiverBrand(b, call, brand, name, BUFFER_RESIZE_METHODS[name], resized, result);
}

/** `new` of the realm's buffer constructor `ctor`; its call without `new` is the TypeError. */
export function dynamicBufferConstruction(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  ctor: RealmConstructor<"buffer" | "sharedBuffer">,
  args: readonly IrValueId[],
  allocate?: Allocation,
): IrInstr[] {
  const result = instr.result!;
  const withoutNew = requiresNew(b, instr, ctor.name, result);
  if (withoutNew) return withoutNew;
  return ctor.name === "DataView"
    ? dataView(b, instr, args, result, allocate)
    : byteBuffer(b, instr, ctor.name, args, result, allocate);
}

/** The conversion of a set's `value` into `result`: ToBigInt for a BigInt element, else ToNumber (absent: `undefined`). */
function elementValue(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId | undefined,
  bigint: boolean,
  result: IrValueId,
): IrInstr[] {
  if (bigint) return bigintOf(b, instr, value, result, "reject");
  return value === undefined ? [numberConst(NaN, result)] : b.toNumber(instr, value, result);
}

/**
 * DataView.prototype's `get<Element>(byteOffset, littleEndian)` or `set<Element>(byteOffset, value, littleEndian)` on
 * the call's receiver: RequireInternalSlot, ToIndex of the offset, the conversion of a set's value, ToBoolean, then the
 * realm's read or write, whose bounds check follows every conversion.
 */
export function dataViewMethod(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  name: DataViewMethod,
  result: IrValueId,
): IrInstr[] {
  const { instr, receiver, args } = call;
  const { bigint, contract, selector, stores } = DATA_VIEW_ACCESSES[name];
  const [byteOffset, value, littleEndian] = stores ? args : [args[0], undefined, args[1]];
  const access: Arm = (r) => {
    const [index, element, little] = [b.fresh(), b.fresh(), b.fresh()];
    const converted = [
      ...toIndex(b, instr, byteOffset, index),
      ...(stores ? elementValue(b, instr, value, bigint, element) : []),
      littleEndian === undefined
        ? booleanConst(false, little)
        : b.intrinsic(instr, "js.value.to_boolean", [littleEndian], little),
    ];
    if (stores) {
      return [
        ...requireMutable(b, receiver),
        ...converted,
        ...b.selectorCall(contract, [receiver, index, element, little], selector, null),
        b.intrinsic(instr, "js.value.undefined", [], r),
      ];
    }
    if (bigint) b.kinds.learn(r, ["bigint"]);
    return [
      ...converted,
      ...b.selectorCall(contract, [receiver, index, little], selector, bigint ? r : element),
      ...(bigint ? [] : [b.intrinsic(instr, "js.number.box", [element], r)]),
    ];
  };
  return requireReceiverBrand(b, call, REALM_BRAND.dataView, "DataView", name, access, result);
}
