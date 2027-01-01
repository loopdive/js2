// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869, #10777) Whether a value of a run is what the analysis states of it: its type, the layout of its object, the
// kind of its array, the function that a call runs. The checks of the tests and the census of values ask here.
import { type ArrayKind, holdsInstances } from "../../src/ir/analysis/object-flow/array-forms.ts";
import { canMeet, INDEX, NUMBERED } from "../../src/ir/analysis/object-flow/objects.ts";
import type { FieldType, SealedLayout } from "../../src/ir/analysis/object-flow/sealed-layouts.ts";
import { CODE, plainRead } from "./run-lookup.mts";

/** The names that keys such as `i` and `name + i` can have. */
const isElement = (name: string): boolean => canMeet(INDEX, name) || canMeet(NUMBERED, name);

/**
 * What an object has that its layout does not say; before its constructor is done, fields can still be missing. (#10187) A
 * layout says nothing of elements, which a struct holds elsewhere.
 */
function differsFrom({ fields }: SealedLayout, value: object, isDone: boolean): string | undefined {
  const own = Object.getOwnPropertyDescriptors(value);
  const other = Object.keys(own).find((name) => !isElement(name) && !fields.some((field) => field.name === name));
  if (other) return `has the field ${other}`;
  for (const { name, type } of fields) {
    // Only its class can look at a private field.
    if (name.startsWith("#")) continue;
    if (own[name] ? !own[name].writable : !isDone) continue;
    // (#10777) A field is a place of the object: what it finds above in place of one, no getter may give.
    const held = own[name] ? own[name].value : plainRead(value, name);
    if (held === CODE) return `has no ${name} of its own, which code above it gives`;
    if (!fits(type, held)) return `has ${shown(held)} in ${name}, which is ${type.kind}`;
  }
  return undefined;
}

/** (#10777) A value in a line of a result: itself, or for an object what it is, as only code of the program gives its text. */
export const shown = (value: unknown): string =>
  value === null || (typeof value !== "object" && typeof value !== "function") ? String(value) : typeof value;

/** Nothing where one of the layouts says all that the object has; otherwise what the first of them does not say. */
export function differsFromAll(layouts: readonly SealedLayout[], value: object, isDone: boolean): string | undefined {
  const found = layouts.map((layout) => differsFrom(layout, value, isDone));
  return found.every((difference) => difference) ? found[0] : undefined;
}

/**
 * (#10777) A number that an int32 holds as it is: not -0, which only a float tells from 0. Asked of a number alone, as
 * the language would run the code of an object to make a number of it.
 */
const isInt32 = (value: unknown): boolean => typeof value === "number" && Object.is(value, value | 0);

/** Whether a value of the run has the type. (#10777) An array is one of the language, or a typed one. */
export function fits({ kind, nullable }: FieldType, value: unknown): boolean {
  if (value === undefined) return nullable === "undefined" || nullable === "both";
  if (value === null) return nullable === "null" || nullable === "both";
  if (kind === "int32") return isInt32(value);
  if (kind === "array") return Array.isArray(value) || ArrayBuffer.isView(value);
  const real: string = typeof value;
  return kind === "dynamic" || real === (kind === "instance" ? "object" : kind);
}

/** `Float64Array` for `float64`: what a typed array says that it is, in whichever realm it was made. */
const typedArrayName = (elements: string): string => `${elements[0]!.toUpperCase()}${elements.slice(1)}Array`;

/** (#10777) Whether the value is an array of the kind: a typed one with its elements, or one of the language. */
export function isArrayOf({ form, elements }: ArrayKind, value: unknown): boolean {
  if (form !== "typed") return Array.isArray(value);
  const name = ArrayBuffer.isView(value)
    ? (value as { [Symbol.toStringTag]?: unknown })[Symbol.toStringTag]
    : undefined;
  return elements === "mixed" ? name !== undefined && name !== "DataView" : name === typedArrayName(elements);
}

/** (#10777) Whether an array of the kind can hold the element: a hole of a list reads as undefined. */
export function holdsElement({ form, elements }: ArrayKind, element: unknown): boolean {
  if (elements === "value") return true;
  if (form === "fixed" && elements === "int32") return isInt32(element);
  if (form !== "typed" && element === undefined) return true;
  if (holdsInstances(elements)) return element === null ? elements === "instance-or-null" : typeof element === "object";
  return typeof element === "number";
}

/**
 * (#9115, #10777) What a value has when a run is over that an array of the kind does not: another class, an element
 * that the kind cannot hold, and for a fixed array (`before`: what it was made with) any change. A typed array holds
 * nothing but its numbers.
 */
export function differsAtEnd(kind: ArrayKind, value: unknown, before?: readonly unknown[]): string | undefined {
  if (!isArrayOf(kind, value)) return `is no ${kind.form} array of ${kind.elements}`;
  if (kind.form === "typed") return undefined;
  const array = value as readonly unknown[];
  const held = (key: PropertyKey): unknown => plainRead(array, key);
  if (before && (array.length !== before.length || !before.every((was, at) => Object.is(held(at), was))))
    return `no longer holds the ${before.length} elements that it was made with`;
  const other = Reflect.ownKeys(array).find((key) => key !== "length" && !holdsElement(kind, held(key)));
  return other === undefined ? undefined : `holds ${shown(held(other))} at ${String(other)}`;
}

/** Whether the function is a constructor: the language asks this of the one that an object is made for, and runs nothing. */
function isConstructor(fn: Function): boolean {
  try {
    Reflect.construct(Object, [], fn);
    return true;
  } catch {
    return false;
  }
}

/** (#10777) Whether a call runs the function, or a `new`: a class only runs for `new`, and only a constructor does. */
export const runsFor = (fn: Function, isNew: boolean): boolean =>
  isNew ? isConstructor(fn) : !Function.prototype.toString.call(fn).startsWith("class");

/**
 * (#10777) Whether the function is one of the language, with no text of a program. What `bind` gives is none: it runs
 * the function that it was made from.
 */
export function isNative(fn: Function): boolean {
  const name: unknown = Object.getOwnPropertyDescriptor(fn, "name")?.value;
  const isBound = typeof name === "string" && name.startsWith("bound ");
  return !isBound && /\{\s*\[native code\]\s*\}$/.test(Function.prototype.toString.call(fn));
}
