// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8886) from-ast's reads and stores of a number buffer (`core/number-buffers.ts`), which has no value: the access
 * names the buffer; and (#9091) of a typed array that is a value (`number-memory-access.ts`). Every element is loaded and
 * converted where it is used. An index that names no element reads `undefined` and stores nothing.
 */
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { NEGATED_EQUALITIES } from "../../shared/ambient-intrinsics.js";
import { ts } from "../../ts-api.js";
import { isDiscardedValue } from "../analysis/i32-slots.js";
import type { IrFunctionBuilder } from "../builder.js";
import { holdsIntegers, type IrNumberBuffer } from "../core/number-buffers.js";
import { OPTIONAL_NUMBER } from "../classes/sealed-shapes.js";
import { fromContent } from "../classes/sealed-values.js";
import { PROPERTY_PLACES } from "../dynamic/undefined-property.js";
import type { NumberBufferAccess, NumberMemory } from "../dynamic/source-number-buffers.js";
import type { SourceNumberVectors } from "../dynamic/source-number-vectors.js";
import { irBool } from "../numeric/boolean-brand.js";
import { emitF64Hole } from "../numeric/f64-undefined-marker.js";
import { emitF64IsIntegral } from "../numeric/numeric-slot-coercion.js";
import {
  accessMemory,
  loadNumber,
  loadStored,
  type NumberMemoryAccess,
  type NumberMemoryHost,
  reachMemory,
} from "./number-memory-access.js";
import { I32, i32, when } from "./place-loops.js";
import { typedArrayConstructor } from "./typed-array-copies.js";
import { asVal, irDynamic, type IrType, irVal, type IrValueId } from "../nodes.js";

/** The resolver's number buffers, on the lane that has them. */
export interface NumberBufferResolver extends NonNullable<NumberMemoryHost["resolver"]> {
  readonly numberVectors?: Pick<
    SourceNumberVectors,
    "buffers" | "columnOf" | "scanOf" | "scanWrite" | "equatesMissing" | "isDynamic"
  >;
}

/** A read of an integer out of a buffer, whose ToInt32 needs no conversion: a missing element is 0. */
export interface BufferInteger {
  readonly access: ts.ElementAccessExpression;
  readonly found: NumberBufferAccess;
}

/** The key of an element access: an f64, an i32 or the dynamic value. */
export interface ElementKey {
  readonly key: IrValueId;
  /** It surely is an integer. */
  readonly integral: boolean;
  /** The element surely exists. */
  readonly proven: boolean;
}

interface MissingElement {
  /** The number of the property, or `missing` where the key names none. */
  readonly read: (missing: number) => IrValueId;
  /** The property as the dynamic value. */
  readonly readValue: () => IrValueId;
  readonly store?: (value: IrValueId) => void;
}

export interface NumberBufferLoweringHost extends NumberMemoryHost {
  readonly resolver?: NumberBufferResolver;
  readonly lowerKey: (access: ts.ElementAccessExpression) => ElementKey;
  /** The value as it is, a number or the dynamic value. */
  readonly lowerValue: (value: ts.Expression) => IrValueId;
  /** An integer that wraps to the int32 the value converts to. */
  readonly lowerInteger: (value: ts.Expression) => IrValueId;
}

const F64 = irVal({ kind: "f64" });
const BOOL = irBool();

/** (#9472) The value of the buffer that the program passes on by its `name`. */
export function lowerPassedBuffer(name: ts.Identifier, host: NumberBufferLoweringHost): IrValueId | undefined {
  const buffer = host.resolver?.numberVectors?.buffers.passedBuffer(name);
  if (!buffer) return undefined;
  host.checkInitialized(name);
  return host.builder.emitBufferValue(buffer);
}

/** An element, the `length` or (#10800) the `constructor`; `undefined` for another array. */
export function lowerNumberBufferRead(
  access: ts.ElementAccessExpression | ts.PropertyAccessExpression,
  host: NumberBufferLoweringHost,
): IrValueId | undefined {
  const projected = host.resolver?.numberVectors?.columnOf(access);
  if (projected) {
    const { row, column } = projected;
    host.checkInitialized(row.expression);
    const key = host.lowerKey(row).key;
    if (typeof column === "number") return host.builder.emitConst({ kind: "f64", value: column }, F64);
    return host.builder.emitBufferGet(column, toInt32(toNumber(key, host.builder), host.builder));
  }
  const found = host.resolver?.numberVectors?.buffers.accessOf(access);
  if (!found) return undefined;
  const { builder } = host;
  const { memory, missing } = found;
  if (!ts.isElementAccessExpression(access)) {
    const { text: name } = access.name;
    const elements = accessMemory(access.expression, memory, name, host);
    return name === "constructor" ? typedArrayConstructor(elements, builder) : toF64(elements.length(), builder);
  }
  const element = elementOf(access, found, host)();
  return missing === "undefined" ? element.readValue() : element.read(missing);
}

export function bufferInteger(
  read: ts.Expression,
  resolver: NumberBufferResolver | undefined,
): BufferInteger | undefined {
  if (!ts.isElementAccessExpression(read)) return undefined;
  const found = resolver?.numberVectors?.buffers.accessOf(read);
  return found && holdsIntegers(found.memory) ? { access: read, found } : undefined;
}

/** The integer as an operand of a sum, which a missing element would make NaN. */
export function isPresentBufferInteger(read: ts.Expression, resolver: NumberBufferResolver | undefined): boolean {
  const integer = bufferInteger(read, resolver);
  return integer !== undefined && resolver!.numberVectors!.buffers.hasElement(integer.access);
}

/** ToInt32 of the read. */
export function lowerBufferInteger({ access, found }: BufferInteger, host: NumberBufferLoweringHost): IrValueId {
  const { builder } = host;
  const element = elementOf(access, found, host)();
  const noElement = (): IrValueId => (found.property ? toInt32(element.readMissing(NaN), builder) : i32(builder, 0));
  return element.whenInRange(element.loadStored, noElement, I32);
}

/** `access = value`: answers the value the assignment has. The element gets the number it converts to. */
export function lowerNumberBufferStore(
  access: ts.ElementAccessExpression,
  value: ts.Expression,
  host: NumberBufferLoweringHost,
): IrValueId | undefined {
  const found = host.resolver?.numberVectors?.buffers.accessOf(access);
  if (!found) return undefined;
  const elementFor = elementOf(access, found, host);
  // The property takes the value as it is.
  const isOnlyStored = isDiscardedValue(access.parent) && !found.property;
  const assigned = isOnlyStored ? lowerStoredValue(value, found.memory, host) : host.lowerValue(value);
  elementFor(assigned).store(assigned);
  return assigned;
}

/** `access op= …`, `access++`: `update` answers the new value for the old one. */
export function lowerNumberBufferUpdate(
  access: ts.ElementAccessExpression,
  host: NumberBufferLoweringHost,
  update: (old: IrValueId) => IrValueId,
): { readonly old: IrValueId; readonly updated: IrValueId } | undefined {
  const found = host.resolver?.numberVectors?.buffers.accessOf(access);
  if (!found) return undefined;
  const element = elementOf(access, found, host)();
  const old = element.read(NaN);
  const updated = update(old);
  element.store(updated);
  return { old, updated };
}

/** (#8993) An equality of two numbers that are NaN where an element is missing: two missing elements are equal. */
export function lowerMissingEquality(
  equality: ts.BinaryExpression,
  host: NumberBufferLoweringHost,
): IrValueId | undefined {
  if (!host.resolver?.numberVectors?.equatesMissing(equality)) return undefined;
  const { builder } = host;
  const left = toF64(host.lowerValue(equality.left), builder);
  const right = toF64(host.lowerValue(equality.right), builder);
  const bool = (value: boolean): IrValueId => builder.emitConst({ kind: "bool", value }, BOOL);
  const isNegated = NEGATED_EQUALITIES.has(equality.operatorToken.kind);
  const differs = builder.emitBinary("f64.ne", left, right, BOOL);
  const isNumber = (value: IrValueId): IrValueId => builder.emitBinary("f64.eq", value, value, BOOL);
  const isOneNumber = (): IrValueId =>
    builder.emitIfElseValue(
      isNumber(left),
      () => bool(isNegated),
      () => (isNegated ? isNumber(right) : isMissing(builder, right)),
      BOOL,
    );
  return builder.emitIfElseValue(differs, isOneNumber, () => bool(!isNegated), BOOL);
}
/** The value is a missing element: a number is one if it is NaN, which it is for no other reason. */
const isMissing = (builder: IrFunctionBuilder, value: IrValueId): IrValueId =>
  isDynamic(value, builder)
    ? builder.emitTagTest(value, JS_TAG_IDS.Undefined)
    : builder.emitBinary("f64.ne", value, value, BOOL);

/** A value whose only use is to be stored into `memory`. */
export function lowerStoredValue(
  value: ts.Expression,
  memory: NumberMemory,
  host: Pick<NumberBufferLoweringHost, "lowerInteger" | "lowerValue">,
): IrValueId {
  return holdsIntegers(memory) ? host.lowerInteger(value) : host.lowerValue(value);
}

/** What an element of `memory` takes for `value`, a number or the dynamic value. */
export function asStored(value: IrValueId, memory: NumberMemory, builder: IrFunctionBuilder): IrValueId {
  const number = toNumber(value, builder);
  return holdsIntegers(memory) ? toInt32(number, builder) : toF64(number, builder);
}

const isDynamic = (value: IrValueId, builder: IrFunctionBuilder): boolean => builder.typeOf(value).kind === "dynamic";
/** An i32 or an f64. */
const toNumber = (value: IrValueId, builder: IrFunctionBuilder): IrValueId =>
  isDynamic(value, builder) ? builder.emitDynToNumber(value) : value;
/** The number `value` is, or `missing` for the dynamic value `undefined`. */
export const numberUnlessMissing = (
  value: IrValueId,
  missing: () => IrValueId,
  builder: IrFunctionBuilder,
): IrValueId =>
  isDynamic(value, builder)
    ? builder.emitIfElseValue(
        isMissing(builder, value),
        missing,
        () => builder.emitUnbox(value, JS_TAG_IDS.NumberF64),
        F64,
      )
    : value;
/** ToNumber of a number or `undefined`. */
const numberOrNaN = (value: IrValueId, builder: IrFunctionBuilder): IrValueId =>
  numberUnlessMissing(value, () => builder.emitConst({ kind: "f64", value: NaN }, F64), builder);
const boxed = (builder: IrFunctionBuilder, number: IrValueId): IrValueId =>
  builder.emitBox(number, irDynamic(JS_TAG_IDS.NumberF64));
const isI32 = (value: IrValueId, builder: IrFunctionBuilder): boolean => asVal(builder.typeOf(value))?.kind === "i32";
const toInt32 = (number: IrValueId, builder: IrFunctionBuilder): IrValueId =>
  isI32(number, builder) ? number : builder.emitBinary("js.bitor", number, i32(builder, 0), I32);
export const toF64 = (number: IrValueId, builder: IrFunctionBuilder): IrValueId =>
  isI32(number, builder) ? builder.emitUnary("f64.convert_i32_s", number, F64) : number;

/** The f64 that a number or the dynamic value converts to. */
export const toFloat = (value: IrValueId, builder: IrFunctionBuilder): IrValueId =>
  toF64(toNumber(value, builder), builder);

/** (#8993) What an access finds and stores where there is no element: only a missing key names the property. */
function missingOf(
  { property, storesMissing }: NumberBufferAccess,
  key: IrValueId,
  builder: IrFunctionBuilder,
): MissingElement {
  const constant = (value: number): IrValueId => builder.emitConst({ kind: "f64", value }, F64);
  const nothing = (): IrValueId => builder.emitDynUndefined(JS_TAG_IDS.Undefined);
  if (!property) return { read: constant, readValue: nothing };
  const get = (place: number): IrValueId => builder.emitBufferGet(property, i32(builder, place));
  const set = (place: number, value: IrValueId): void => builder.emitBufferSet(property, i32(builder, place), value);
  const whenNamed = (then: () => IrValueId, otherwise: () => IrValueId, type: IrType): IrValueId =>
    builder.emitIfElseValue(isMissing(builder, key), then, otherwise, type);
  const isUndefined = (): IrValueId =>
    builder.emitBinary("f64.ne", get(PROPERTY_PLACES.isUndefined), constant(0), BOOL);
  const propertyValue = (): IrValueId =>
    builder.emitIfElseValue(isUndefined(), nothing, () => boxed(builder, get(PROPERTY_PLACES.number)), irDynamic());
  return {
    read: (missing) =>
      whenNamed(
        () => get(PROPERTY_PLACES.number),
        () => constant(missing),
        F64,
      ),
    readValue: () => whenNamed(propertyValue, nothing, irDynamic()),
    store: (value) =>
      when(builder, isMissing(builder, key), () => {
        set(PROPERTY_PLACES.number, asStored(value, property, builder));
        set(PROPERTY_PLACES.isUndefined, storesMissing ? toF64(isMissing(builder, value), builder) : constant(0));
      }),
  };
}

/**
 * Evaluates the array and the key of an access, once, and answers the element: for an assignment once there is a value to
 * be `stored`, as null and undefined throw only then.
 */
function elementOf(access: ts.ElementAccessExpression, found: NumberBufferAccess, host: NumberBufferLoweringHost) {
  const { builder } = host;
  const openMemory = reachMemory(access.expression, found.memory, host);
  const key = host.lowerKey(access);
  const dynamic = (value: IrValueId) => (isDynamic(value, builder) ? value : boxed(builder, toF64(value, builder)));
  const elementFor = (stored?: IrValueId) => {
    const elements = openMemory((array) => {
      if (stored === undefined) builder.emitDynMemberGet(array, dynamic(key.key));
      else builder.emitDynMemberSet(array, dynamic(key.key), dynamic(stored), false);
    });
    return elementAt(elements, key, found, builder);
  };
  if (found.memory.struct) return elementFor;
  // Neither null nor undefined. The tests of the key stand before the value that a store evaluates: (#10028) behind it
  // they made a loop over an image 1.5 times as slow.
  const element = elementFor();
  return () => element;
}

function elementAt(
  elements: NumberMemoryAccess,
  { key: named, integral, proven }: ElementKey,
  found: NumberBufferAccess,
  builder: IrFunctionBuilder,
) {
  const { memory } = found;
  const key = numberOrNaN(named, builder);
  const isWord = isI32(key, builder);
  const index = isWord ? key : builder.emitUnary("i32.trunc_sat_f64_s", key, I32);
  const isBelowLength = (): IrValueId => builder.emitBinary("i32.lt_u", index, elements.length(), I32);
  const inRangeTest = (): IrValueId => {
    if (isWord || integral) return isBelowLength();
    const exact = emitF64IsIntegral(builder, key);
    return builder.emitIfElseValue(exact, isBelowLength, () => exact, I32);
  };
  const inRange = proven ? undefined : inRangeTest();

  const whenInRange = (then: () => IrValueId, otherwise: () => IrValueId, type: IrType): IrValueId =>
    inRange === undefined ? then() : builder.emitIfElseValue(inRange, then, otherwise, type);
  const load = (): IrValueId => loadNumber(elements, index, memory, builder);
  const { read: readMissing, readValue, store: storeMissing } = missingOf(found, named, builder);
  return {
    whenInRange,
    loadStored: (): IrValueId => loadStored(elements, index, memory, builder),
    load,
    readMissing,
    readValue: (): IrValueId => {
      // An integer costs less as the dynamic value than as a number that may be missing. (#10028) But what a method reads
      // of a struct is mostly calculated with, and threads divide no loop with dynamic values.
      if (found.property || (holdsIntegers(memory) && !memory.struct))
        return whenInRange(() => boxed(builder, load()), readValue, irDynamic());
      const number = () => builder.emitQuietNumber(load());
      return fromContent(
        builder,
        whenInRange(number, () => emitF64Hole(builder), F64),
        OPTIONAL_NUMBER,
      );
    },
    read: (answer: number): IrValueId => whenInRange(load, () => readMissing(answer), F64),
    store: (value: IrValueId): void => {
      const number = asStored(value, memory, builder);
      const store = (): void => elements.set(index, number);
      if (inRange === undefined) store();
      else when(builder, inRange, store, storeMissing && (() => storeMissing(value)));
    },
  };
}
