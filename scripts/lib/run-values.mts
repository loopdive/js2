// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869, #10777) Whether a value of a run is what the analysis states of it: its type, the layout of its object, the
// kind of its array, the text of its function. The checks of the tests and the census of values ask here.
import type { ArrayKind } from "../../src/ir/analysis/object-flow/array-forms.ts";
import { canMeet, INDEX, NUMBERED } from "../../src/ir/analysis/object-flow/objects.ts";
import type { FieldType, SealedLayout } from "../../src/ir/analysis/object-flow/sealed-layouts.ts";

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
    const held = (value as Record<string, unknown>)[name];
    if (!fits(type, held)) return `has ${String(held)} in ${name}, which is ${type.kind}`;
  }
  return undefined;
}

/** Nothing where one of the layouts says all that the object has; otherwise what the first of them does not say. */
export function differsFromAll(layouts: readonly SealedLayout[], value: object, isDone: boolean): string | undefined {
  const found = layouts.map((layout) => differsFrom(layout, value, isDone));
  return found.every((difference) => difference) ? found[0] : undefined;
}

/** Whether a value of the run has the type. (#10777) An array is one of the language, or a typed one. */
export function fits({ kind, nullable }: FieldType, value: unknown): boolean {
  if (value === undefined) return nullable === "undefined" || nullable === "both";
  if (value === null) return nullable === "null" || nullable === "both";
  if (kind === "int32") return Object.is(value, (value as number) | 0);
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
  if (form === "fixed" && elements === "int32") return Object.is(element, (element as number) | 0);
  return typeof element === "number" || (form !== "typed" && element === undefined);
}

/**
 * The text of a function as the program spells it: without the calls that a check puts in (`marks`), and without what
 * the language leaves out of a method or puts around an expression.
 */
export const spelledText = (text: string, marks: readonly RegExp[]): string =>
  marks.reduce((spelled, mark) => spelled.replace(mark, ""), text.replace(/^static\s+/, "")).replace(/[()\s]/g, "");
