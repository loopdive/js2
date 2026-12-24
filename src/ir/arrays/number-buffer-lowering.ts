// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8886) from-ast's reads, stores and fills of a number buffer (`core/number-buffers.ts`), which has no value: the access
 * names the buffer, and every element is loaded and converted where it is used. As in a typed array, an index that names
 * no element reads `undefined` and stores nothing.
 */
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { ts } from "../../ts-api.js";
import { isDiscardedValue } from "../analysis/i32-slots.js";
import type { IrFunctionBuilder } from "../builder.js";
import { BUFFER_LAYOUTS, holdsIntegers, type IrNumberBuffer } from "../core/number-buffers.js";
import type { SourceNumberVectors } from "../dynamic/source-number-vectors.js";
import { emitF64IsIntegral } from "../numeric/numeric-slot-coercion.js";
import { I32, i32, placeLoop } from "./place-loops.js";
import { asVal, irDynamic, type IrType, irVal, type IrValueId } from "../nodes.js";

/** The resolver's number buffers, on the lane that has them. */
export interface NumberBufferResolver {
  readonly numberVectors?: Pick<SourceNumberVectors, "buffers">;
}

/** A read of an integer out of a buffer, whose ToInt32 needs no conversion: a missing element is 0. */
export interface BufferInteger {
  readonly access: ts.ElementAccessExpression;
  readonly buffer: IrNumberBuffer;
}

/** The key of an element access, an f64 or an i32. */
export interface ElementKey {
  readonly key: IrValueId;
  /** It surely is an integer. */
  readonly integral: boolean;
  /** The element surely exists. */
  readonly proven: boolean;
}

export interface NumberBufferLoweringHost {
  readonly builder: IrFunctionBuilder;
  readonly resolver?: NumberBufferResolver;
  /** Reads the buffer's name: it throws before the declaration is evaluated. */
  readonly checkInitialized: (name: ts.Expression) => void;
  readonly lowerKey: (access: ts.ElementAccessExpression) => ElementKey;
  /** The value as it is, a number or the dynamic value. */
  readonly lowerValue: (value: ts.Expression) => IrValueId;
  /** An integer that wraps to the int32 the value converts to. */
  readonly lowerInteger: (value: ts.Expression) => IrValueId;
}

const F64 = irVal({ kind: "f64" });

/** An element or the `length`; `undefined` for another array. */
export function lowerNumberBufferRead(
  access: ts.ElementAccessExpression | ts.PropertyAccessExpression,
  host: NumberBufferLoweringHost,
): IrValueId | undefined {
  const found = host.resolver?.numberVectors?.buffers.accessOf(access);
  if (!found) return undefined;
  const { builder } = host;
  const { buffer, missing } = found;
  if (!ts.isElementAccessExpression(access)) {
    host.checkInitialized(access.expression);
    return builder.emitConst({ kind: "f64", value: buffer.length }, F64);
  }
  const element = elementOf(access, buffer, host);
  if (missing !== "undefined") return element.read(missing);
  return element.whenInRange(
    () => builder.emitBox(element.load(), irDynamic(JS_TAG_IDS.NumberF64)),
    () => builder.emitDynUndefined(JS_TAG_IDS.Undefined),
    irDynamic(),
  );
}

export function bufferInteger(
  read: ts.Expression,
  resolver: NumberBufferResolver | undefined,
): BufferInteger | undefined {
  const buffer = ts.isElementAccessExpression(read)
    ? resolver?.numberVectors?.buffers.accessOf(read)?.buffer
    : undefined;
  return buffer && holdsIntegers(buffer) ? { access: read as ts.ElementAccessExpression, buffer } : undefined;
}

/** The integer as an operand of a sum, which a missing element would make NaN. */
export function isPresentBufferInteger(read: ts.Expression, resolver: NumberBufferResolver | undefined): boolean {
  const integer = bufferInteger(read, resolver);
  return integer !== undefined && resolver!.numberVectors!.buffers.hasElement(integer.access);
}

/** ToInt32 of the read. */
export function lowerBufferInteger({ access, buffer }: BufferInteger, host: NumberBufferLoweringHost): IrValueId {
  const element = elementOf(access, buffer, host);
  return element.whenInRange(element.loadStored, () => host.builder.emitConst({ kind: "i32", value: 0 }, I32), I32);
}

/** `access = value`: answers the value the assignment has. The element gets the number it converts to. */
export function lowerNumberBufferStore(
  access: ts.ElementAccessExpression,
  value: ts.Expression,
  host: NumberBufferLoweringHost,
): IrValueId | undefined {
  const buffer = host.resolver?.numberVectors?.buffers.accessOf(access)?.buffer;
  if (!buffer) return undefined;
  const element = elementOf(access, buffer, host);
  const assigned = isDiscardedValue(access.parent) ? lowerStoredValue(value, buffer, host) : host.lowerValue(value);
  element.store(assigned);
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
  const element = elementOf(access, found.buffer, host);
  const old = element.read(NaN);
  const updated = update(old);
  element.store(updated);
  return { old, updated };
}

/** The statement `array.fill(value)`: whether `call` is one. */
export function lowerNumberBufferFill(call: ts.CallExpression, host: NumberBufferLoweringHost): boolean {
  const fill = host.resolver?.numberVectors?.buffers.fillOf(call);
  if (!fill) return false;
  const { builder } = host;
  const { buffer, array, value } = fill;
  host.checkInitialized(array);
  const number = asStored(lowerStoredValue(value, buffer, host), buffer, builder);
  placeLoop(builder, i32(builder, 0), i32(builder, buffer.length), (place) =>
    builder.emitBufferSet(buffer, place, number),
  );
  return true;
}

/** A value whose only use is to be stored into `buffer`. */
function lowerStoredValue(value: ts.Expression, buffer: IrNumberBuffer, host: NumberBufferLoweringHost): IrValueId {
  return holdsIntegers(buffer) ? host.lowerInteger(value) : host.lowerValue(value);
}

/** What `buffer.set` takes for `value`, a number or the dynamic value. */
function asStored(value: IrValueId, buffer: IrNumberBuffer, builder: IrFunctionBuilder): IrValueId {
  const number = builder.typeOf(value).kind === "dynamic" ? builder.emitDynToNumber(value) : value;
  const isI32 = asVal(builder.typeOf(number))?.kind === "i32";
  if (holdsIntegers(buffer)) return isI32 ? number : builder.emitBinary("js.bitor", number, i32(builder, 0), I32);
  return isI32 ? builder.emitUnary("f64.convert_i32_s", number, F64) : number;
}

/** The element an access names, its index evaluated once. */
function elementOf(access: ts.ElementAccessExpression, buffer: IrNumberBuffer, host: NumberBufferLoweringHost) {
  const { builder } = host;
  host.checkInitialized(access.expression);
  const { key, integral, proven } = host.lowerKey(access);
  const isI32 = asVal(builder.typeOf(key))?.kind === "i32";
  const index = isI32 ? key : builder.emitUnary("i32.trunc_sat_f64_s", key, I32);
  const isBelowLength = (): IrValueId => builder.emitBinary("i32.lt_u", index, i32(builder, buffer.length), I32);
  const inRangeTest = (): IrValueId => {
    if (isI32 || integral) return isBelowLength();
    const exact = emitF64IsIntegral(builder, key);
    return builder.emitIfElseValue(exact, isBelowLength, () => exact, I32);
  };
  const inRange = proven ? undefined : inRangeTest();
  const { value: held, signBits } = BUFFER_LAYOUTS[buffer.element];

  const whenInRange = (then: () => IrValueId, otherwise: () => IrValueId, type: IrType): IrValueId =>
    inRange === undefined ? then() : builder.emitIfElseValue(inRange, then, otherwise, type);
  /** An integer has the element's sign, but that a `uint32` is the i32 with its bits. */
  const loadStored = (): IrValueId => {
    const value = builder.emitBufferGet(buffer, index);
    if (signBits === undefined) return value;
    return builder.emitBinary(
      "js.shr_s",
      builder.emitBinary("js.shl", value, i32(builder, signBits), I32),
      i32(builder, signBits),
      I32,
    );
  };
  /** The element as a JavaScript number. */
  const load = (): IrValueId => {
    const value = loadStored();
    if (held === "f64") return value;
    if (buffer.element === "uint32") return builder.emitBinary("js.shr_u", value, i32(builder, 0), F64);
    return builder.emitUnary("f64.convert_i32_s", value, F64);
  };
  return {
    whenInRange,
    loadStored,
    load,
    read: (missing: number): IrValueId =>
      whenInRange(load, () => builder.emitConst({ kind: "f64", value: missing }, F64), F64),
    store: (value: IrValueId): void => {
      const number = asStored(value, buffer, builder);
      const store = (): void => builder.emitBufferSet(buffer, index, number);
      if (inRange === undefined) store();
      else builder.emitIfStmt({ cond: inRange, then: builder.collectBodyInstrs(store), else: [] });
    },
  };
}
