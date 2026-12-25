// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8843 — the built-ins that only the Intl library calls, taken once when it starts. The rule of ../shared/intrinsics.ts
// (#8579) holds here too: no function of another module names a built-in or uses syntax that calls one.
import { type PropertyBag, isObject } from "../shared/get-option.js";
import { call, createObject, defineProperty, typeError } from "../shared/intrinsics.js";

const objectFunction = Object;
const reflectHas = Reflect.has;
const stringCodePointAt = String.prototype.codePointAt;
const stringIndexOf = String.prototype.indexOf;
const stringToUpperCase = String.prototype.toUpperCase;

/** ToObject. */
export function toObject(value: unknown): PropertyBag {
  if (isObject(value)) return value;
  if (value === undefined || value === null) throw typeError(`cannot convert ${value} to an object`);
  return objectFunction(value);
}

/** CoerceOptionsToObject. */
export function toOptions(options: unknown): PropertyBag {
  return options === undefined ? createObject(null) : toObject(options);
}

/** HasProperty. */
export function hasProperty(object: object, key: string): boolean {
  return reflectHas(object, key);
}

/** The first position of `part` in `text` from `start` on, or -1. */
export function positionOf(text: string, part: string, start: number): number {
  return call(stringIndexOf, text, [part, start]) as number;
}

/** `text`, which is ASCII, in upper case. */
export function toUppercase(text: string): string {
  return call(stringToUpperCase, text, []) as string;
}

/** The code point at `position`, which is in `text`. */
export function codePointAt(text: string, position: number): number {
  return call(stringCodePointAt, text, [position]) as number;
}

export const ITERATOR: typeof Symbol.iterator = Symbol.iterator;
/** The object from which every iterator of the language inherits. */
export const iteratorPrototype: object = Object.getPrototypeOf(Object.getPrototypeOf([][ITERATOR]()));

/** The attributes of an element that {@link append} creates. Without a prototype, so that the program can add none. */
const element = createObject(null);
element.writable = element.enumerable = element.configurable = true;

/** CreateDataProperty at the end of `list`. An assignment would run a setter of `Array.prototype`. */
export function append<T>(list: T[], value: T): void {
  element.value = value;
  defineProperty(list, list.length, element);
  element.value = undefined;
}
