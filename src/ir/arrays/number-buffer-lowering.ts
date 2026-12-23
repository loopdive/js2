// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8886) from-ast's reads and stores of a number buffer (`core/number-buffers.ts`), which has no value: the access
 * names the buffer, and every element is loaded and converted where it is used. As in a typed array, an index that names
 * no element reads `undefined` and stores nothing.
 */
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import { holdsIntegers, type IrNumberBuffer } from "../core/number-buffers.js";
import { asVal, irDynamic, type IrType, irVal, type IrValueId } from "../nodes.js";

export interface NumberBufferAccess {
  readonly buffer: IrNumberBuffer;
  /**
   * What a read of no element answers: `undefined` as the number its user makes of it, a number no element holds (for an
   * equality of two elements), or the value itself.
   */
  readonly missing: "NaN" | "marker" | "undefined";
}

/** The resolver question about an array's member. */
export interface NumberBufferResolver {
  numberBufferAccess?(access: ts.ElementAccessExpression | ts.PropertyAccessExpression): NumberBufferAccess | undefined;
}

export interface NumberBufferLoweringHost {
  readonly builder: IrFunctionBuilder;
  readonly resolver?: NumberBufferResolver;
  /** Reads the buffer's name: it throws before the declaration is evaluated. */
  readonly checkInitialized: (name: ts.Expression) => void;
  /** The index as an i32, negative for a key that names no element. */
  readonly lowerIndex: (access: ts.ElementAccessExpression) => { readonly index: IrValueId; readonly proven: boolean };
}

const I32 = irVal({ kind: "i32" });
const F64 = irVal({ kind: "f64" });
/** Above every integer element, and no NaN: it equals itself. */
const MISSING_MARKER = 2 ** 53;

/** An element or the `length`; `undefined` for another array. */
export function lowerNumberBufferRead(
  access: ts.ElementAccessExpression | ts.PropertyAccessExpression,
  host: NumberBufferLoweringHost,
): IrValueId | undefined {
  const found = host.resolver?.numberBufferAccess?.(access);
  if (!found) return undefined;
  const { builder } = host;
  const { buffer, missing } = found;
  if (!ts.isElementAccessExpression(access)) {
    host.checkInitialized(access.expression);
    return builder.emitConst({ kind: "f64", value: buffer.length }, F64);
  }
  const element = elementOf(access, buffer, host);
  if (missing !== "undefined") return element.read(missing === "NaN" ? NaN : MISSING_MARKER);
  return element.whenInRange(
    () => builder.emitBox(element.load(), irDynamic(JS_TAG_IDS.NumberF64)),
    () => builder.emitDynUndefined(JS_TAG_IDS.Undefined),
    irDynamic(),
  );
}

/** Whether ToInt32 of the read needs no conversion: the element is an integer, and a missing one is 0. */
export function readsBufferInteger(expression: ts.Expression, resolver: NumberBufferResolver | undefined): boolean {
  if (!resolver?.numberBufferAccess || !ts.isElementAccessExpression(expression)) return false;
  const found = resolver.numberBufferAccess(expression);
  return found !== undefined && holdsIntegers(found.buffer.element);
}

/** ToInt32 of such a read. */
export function lowerBufferInteger(access: ts.ElementAccessExpression, host: NumberBufferLoweringHost): IrValueId {
  const { buffer } = host.resolver!.numberBufferAccess!(access)!;
  const element = elementOf(access, buffer, host);
  return element.whenInRange(element.loadStored, () => host.builder.emitConst({ kind: "i32", value: 0 }, I32), I32);
}

/**
 * `access = value`: `lowerValue` answers the value the assignment has, a number or the dynamic value. The element gets
 * the number it converts to.
 */
export function lowerNumberBufferStore(
  access: ts.ElementAccessExpression,
  host: NumberBufferLoweringHost,
  lowerValue: (buffer: IrNumberBuffer) => IrValueId,
): IrValueId | undefined {
  const found = host.resolver?.numberBufferAccess?.(access);
  if (!found) return undefined;
  const element = elementOf(access, found.buffer, host);
  const value = lowerValue(found.buffer);
  element.store(value);
  return value;
}

/** `access op= …`, `access++`: `update` answers the new value for the old one. */
export function lowerNumberBufferUpdate(
  access: ts.ElementAccessExpression,
  host: NumberBufferLoweringHost,
  update: (old: IrValueId) => IrValueId,
): { readonly old: IrValueId; readonly updated: IrValueId } | undefined {
  const found = host.resolver?.numberBufferAccess?.(access);
  if (!found) return undefined;
  const element = elementOf(access, found.buffer, host);
  const old = element.read(NaN);
  const updated = update(old);
  element.store(updated);
  return { old, updated };
}

/** The element an access names, its index evaluated once. */
function elementOf(access: ts.ElementAccessExpression, buffer: IrNumberBuffer, host: NumberBufferLoweringHost) {
  const { builder } = host;
  host.checkInitialized(access.expression);
  const { index, proven } = host.lowerIndex(access);
  const i32 = (value: number): IrValueId => builder.emitConst({ kind: "i32", value }, I32);
  const inRange = proven ? undefined : builder.emitBinary("i32.lt_u", index, i32(buffer.length), I32);
  const isInteger = holdsIntegers(buffer.element);

  const whenInRange = (then: () => IrValueId, otherwise: () => IrValueId, type: IrType): IrValueId =>
    inRange === undefined ? then() : builder.emitIfElseValue(inRange, then, otherwise, type);
  /** An integer has the element's sign, but that a `uint32` is the i32 with its bits. */
  const loadStored = (): IrValueId => {
    const value = builder.emitBufferGet(buffer, index);
    const unused = { int8: 24, int16: 16 }[buffer.element as string];
    if (unused === undefined) return value;
    return builder.emitBinary("js.shr_s", builder.emitBinary("js.shl", value, i32(unused), I32), i32(unused), I32);
  };
  /** The element as a JavaScript number. */
  const load = (): IrValueId => {
    const value = loadStored();
    if (!isInteger) return value;
    if (buffer.element === "uint32") return builder.emitBinary("js.shr_u", value, i32(0), F64);
    return builder.emitUnary("f64.convert_i32_s", value, F64);
  };
  const converted = (value: IrValueId): IrValueId => {
    const type = builder.typeOf(value);
    const number = type.kind === "dynamic" ? builder.emitDynToNumber(value) : value;
    const isI32 = asVal(builder.typeOf(number))?.kind === "i32";
    if (isInteger) return isI32 ? number : builder.emitBinary("js.bitor", number, i32(0), I32);
    return isI32 ? builder.emitUnary("f64.convert_i32_s", number, F64) : number;
  };
  return {
    whenInRange,
    loadStored,
    load,
    read: (missing: number): IrValueId =>
      whenInRange(load, () => builder.emitConst({ kind: "f64", value: missing }, F64), F64),
    store: (value: IrValueId): void => {
      const number = converted(value);
      const store = (): void => builder.emitBufferSet(buffer, index, number);
      if (inRange === undefined) store();
      else builder.emitIfStmt({ cond: inRange, then: builder.collectBodyInstrs(store), else: [] });
    },
  };
}
