// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9664) Objects that the compiler keeps as structs, whose fields no code here can list. A call that prints some hands
 * over a function that gives an ordinary object for one (`ir/classes/sealed-printing.ts`), and for an array how many
 * elements it has in a row; asked with an index it gives the element there. Any other value it gives back.
 */
import { BUILT_IN_CLASSES, enumerableKeys, getOwnPropertyDescriptor, getPrototypeOf, hasOwn } from "./built-ins.js";
import { className } from "./class-name.js";

type View = (value: unknown, index?: number) => unknown;

/** `STRUCT_VIEW` of `shared/contracts/console-output.ts`. */
const VIEW = "js2:structs";

let view: View | undefined;

/** The function in `self`, the `this` of the console's method. */
const viewIn = (self: unknown): View | undefined =>
  typeof self === "object" && self !== null && self !== console && getPrototypeOf(self) === null && hasOwn(self, VIEW)
    ? (self as Record<string, View>)[VIEW]
    : undefined;

/** What `print` writes with the view that `self` hands over. */
export function printedFor(self: unknown, print: () => string): string {
  const before = view;
  view = viewIn(self);
  try {
    return print();
  } finally {
    view = before;
  }
}

/** `value` as an object whose properties can be listed. */
export function viewed(value: object): object {
  if (view === undefined) return value;
  const shown = view(value);
  if (typeof shown !== "number") return shown as object;
  const count = shown < 0 ? -1 - shown : shown;
  const elements: unknown[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const element = view(value, i);
    if (shown < 0 || element !== undefined) elements[i] = element;
  }
  const others = view(value, -1) as unknown[] | undefined;
  if (others !== undefined) addOthers(elements, others);
  return elements;
}

/** The elements go before what `others` still has in their place. */
function addOthers(elements: unknown[], others: unknown[]): void {
  for (const key of enumerableKeys(others) as unknown as number[])
    if (!hasOwn(elements, key)) elements[key] = others[key];
  if (others.length > elements.length) elements.length = others.length;
}

/** `value` without a struct in it, for the built-ins that take a whole object apart. */
export const withoutStructs = (value: unknown): unknown => (view === undefined ? value : copied(value, [], []));

/** `value` for `JSON.stringify`. */
export function forJson(value: unknown): unknown {
  if (view === undefined) return value;
  const met: object[] = [];
  const copy = copied(value, met, []);
  for (const each of met) {
    const shown = viewed(each);
    // Its code would run on the copy. The compiler makes no struct of such an object where it sees a format with `%j`.
    if (shown !== each && typeof (shown as Record<string, unknown>).toJSON === "function")
      throw new Error("%j of an object with toJSON is not supported in a format that the program does not spell");
  }
  return copy;
}

/** `made` has the copies of `met`. */
function copied(value: unknown, met: object[], made: unknown[]): unknown {
  if (typeof value !== "object" || value === null) return value;
  const before = met.indexOf(value);
  if (before >= 0) return made[before];
  const shown = viewed(value);
  const name = className(shown);
  // A date or a wrapper has more than its properties.
  if (name !== "Object" && name !== "Array" && name !== null && BUILT_IN_CLASSES.includes(name)) return value;
  const copy = Array.isArray(shown) ? new Array<unknown>(shown.length) : Object.create(getPrototypeOf(shown));
  met.push(value);
  made.push(copy);
  for (const key of enumerableKeys(shown)) {
    const descriptor = getOwnPropertyDescriptor(shown, key)!;
    if (hasOwn(descriptor, "value")) descriptor.value = copied(descriptor.value, met, made);
    Object.defineProperty(copy, key, descriptor);
  }
  return copy;
}
