// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8843 — the built-ins that only the Intl library calls, taken once when it starts. The rule of ../shared/intrinsics.ts
// (#8579) holds here too: no function of another module names a built-in or uses syntax that calls one.
import { type PropertyBag, isObject } from "../shared/get-option.js";
import { call, typeError } from "../shared/intrinsics.js";

const objectFunction = Object;
const reflectHas = Reflect.has;
const stringToUpperCase = String.prototype.toUpperCase;

/** ToObject. */
export function toObject(value: unknown): PropertyBag {
  if (isObject(value)) return value;
  if (value === undefined || value === null) throw typeError(`cannot convert ${value} to an object`);
  return objectFunction(value);
}

/** HasProperty. */
export function hasProperty(object: object, key: string): boolean {
  return reflectHas(object, key);
}

/** `text`, which is ASCII, in upper case. */
export function toUppercase(text: string): string {
  return call(stringToUpperCase, text, []) as string;
}
