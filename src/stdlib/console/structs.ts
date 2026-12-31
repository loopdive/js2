// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9664) Objects that the compiler keeps as structs, whose fields no code here can list. A call that prints some hands
 * over a function that gives an ordinary object for one (`ir/classes/sealed-printing.ts`), and for an array how many
 * elements it has in a row; asked with an index it gives the element there. Any other value it gives back.
 */
import { enumerableKeys, getPrototypeOf, hasOwn } from "./built-ins.js";

/** The name is `STRUCT_VIEW` of `shared/contracts/console-output.ts`; the proof behind `library-facts.ts` finds it here. */
interface View {
  "js2:structs"(value: unknown, index?: number): unknown;
}

let view: View | undefined;

/** Whether `self`, the `this` of the console's method, has the function. */
const isView = (self: unknown): self is View =>
  typeof self === "object" &&
  self !== null &&
  self !== console &&
  getPrototypeOf(self) === null &&
  hasOwn(self, "js2:structs");

/** What `print` writes with the view that `self` hands over. */
export function printedFor(self: unknown, print: () => string): string {
  const before = view;
  view = isView(self) ? self : undefined;
  try {
    return print();
  } finally {
    view = before;
  }
}

/** Whether the call that is printing hands over structs. */
export const showsStructs = (): boolean => view !== undefined;

/** `value` as an object whose properties can be listed. */
export function viewed(value: object): object {
  if (view === undefined) return value;
  const shown = view["js2:structs"](value);
  if (typeof shown !== "number") return shown as object;
  const count = shown < 0 ? -1 - shown : shown;
  const elements: unknown[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const element = view["js2:structs"](value, i);
    if (shown < 0 || element !== undefined) elements[i] = element;
  }
  const others = view["js2:structs"](value, -1) as Record<string, unknown> | undefined;
  if (others !== undefined) addOthers(elements, others);
  return elements;
}

/**
 * The elements go before what `others` still has in their place. Its keys were numbers or undefined, and are spelled as
 * such for the proof behind `library-facts.ts`.
 */
function addOthers(elements: unknown[] & { undefined?: unknown }, others: Readonly<Record<string, unknown>>): void {
  for (const key of enumerableKeys(others)) {
    if (hasOwn(elements, key)) continue;
    if (key === "undefined") elements.undefined = others[key];
    else elements[Number(key)] = others[key];
  }
  elements.length = Math.max(elements.length, others.length as number);
}

export const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;

/** What becomes a number as `value` does, `around` which it stands: no struct with a text of its own is printed. */
export function withoutStructs(value: unknown, around: readonly unknown[] = []): unknown {
  if (view === undefined || !isObject(value)) return value;
  const shown = viewed(value);
  if (!Array.isArray(shown)) return shown === value ? value : "[object Object]";
  if (around.includes(value)) return "";
  const texts: unknown[] = [];
  let isSame = shown === value;
  for (let i = 0; i < shown.length; i++) {
    texts.push(withoutStructs(shown[i], [...around, value]));
    isSame &&= texts[i] === shown[i];
  }
  return isSame ? value : texts.join();
}
