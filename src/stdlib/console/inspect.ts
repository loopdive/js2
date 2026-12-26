// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7172) The text node's console prints for a value that is no string (`util.inspect` with its defaults). */
import {
  enumerableKeys,
  getOwnPropertyDescriptor,
  getOwnPropertySymbols,
  hasOwn,
  isEnumerable,
  isPlain,
} from "./built-ins.js";
import { className } from "./class-name.js";
import { classPrefix } from "./class-prefix.js";
import { functionText } from "./function-text.js";
import { MAX_ENTRIES, bracketed, inColumns } from "./layout.js";
import { primitiveText } from "./primitive.js";
import { type Inspected, KINDS, type Printer, nested, newPrinter, newShape, standsAlone } from "./printer.js";
import { viewed } from "./structs.js";
import { escapeText, isPlainName, more, quoteText } from "./text.js";

const isIndex = (key: string): boolean => String(Number(key) >>> 0) === key && key !== "4294967295";

/** The enumerable own properties, without the elements of a list. */
export function shownKeys(value: object, withoutIndices: boolean): PropertyKey[] {
  const keys: PropertyKey[] = [];
  for (const key of enumerableKeys(value)) if (!withoutIndices || !isIndex(key)) keys.push(key);
  for (const key of getOwnPropertySymbols(value)) if (isEnumerable(value, key)) keys.push(key);
  return keys;
}

export function inspectValue(printer: Printer, value: unknown, level: number): string {
  if (value === null || (typeof value !== "object" && typeof value !== "function"))
    return primitiveText(value, printer.indentation);
  const shown = viewed(value);
  const custom = (shown as Record<symbol, unknown>)[Symbol.for("nodejs.util.inspect.custom")];
  if (typeof custom === "function") {
    const given: unknown = custom.call(value, printer.depth - level, {}, inspect);
    if (typeof given === "string") return given.replaceAll("\n", `\n${" ".repeat(printer.indentation)}`);
    if (given !== value) return inspectValue(printer, given, level);
  }
  if (!printer.open.includes(value)) return inspectObject(printer, value, shown, level);
  if (!printer.circular.includes(value)) printer.circular.push(value);
  return `[Circular *${printer.circular.indexOf(value) + 1}]`;
}

function propertyValue(printer: Printer, descriptor: PropertyDescriptor, level: number): string {
  if (hasOwn(descriptor, "value")) return nested(printer, 2, () => inspectValue(printer, descriptor.value, level));
  const { get, set } = descriptor;
  if (get !== undefined) return set !== undefined ? "[Getter/Setter]" : "[Getter]";
  return set !== undefined ? "[Setter]" : "undefined";
}

function keyText(key: PropertyKey, isShown: boolean): string {
  if (typeof key === "symbol") return escapeText(String(key), 39);
  const name = String(key);
  if (!isShown) return `[${name}]`;
  // The compiler takes a source that spells this name alone for one that changes prototypes.
  const computed = `['${name}']`;
  if (computed === "['__proto__']") return computed;
  return isPlainName(name) ? name : quoteText(name);
}

function propertyText(printer: Printer, object: object, key: PropertyKey, level: number): string {
  const descriptor = getOwnPropertyDescriptor(object, key)!;
  return `${keyText(key, descriptor.enumerable === true)}: ${propertyValue(printer, descriptor, level)}`;
}

/** The elements of an array; a run of absent ones is one entry. */
function arrayEntries(printer: Printer, array: readonly unknown[], level: number): string[] {
  const entries: string[] = [];
  let index = 0;
  while (index < array.length && entries.length < MAX_ENTRIES) {
    const descriptor = getOwnPropertyDescriptor(array, index);
    if (descriptor !== undefined) {
      entries.push(propertyValue(printer, descriptor, level));
      index++;
      continue;
    }
    const start = index;
    while (index < array.length && !hasOwn(array, index)) index++;
    entries.push(`<${index - start} empty item${index - start > 1 ? "s" : ""}>`);
  }
  if (index < array.length) entries.push(more(array.length - index, "item"));
  return entries;
}

/** Makes `shape` the one of a list of `size` elements. */
export function describeList({ name, tag, shape }: Inspected, kind: string, size: number): void {
  shape.open = `${name === "Array" && tag === "" ? "" : classPrefix(name, tag, kind, `(${size})`)}[`;
  shape.close = "]";
  shape.isList = true;
}

function describe(inspected: Inspected): void {
  const { printer, value, name, tag, shape } = inspected;
  if (Array.isArray(value)) {
    describeList(inspected, "Array", value.length);
    if (value.length > 0) shape.entries = (level) => arrayEntries(printer, value, level);
    return;
  }
  if (typeof value === "function") {
    standsAlone(shape, functionText(value, name, tag));
    return;
  }
  // An ordinary object is of no kind, but the arguments of a call look like one.
  if (name === "Object" && tag === "" && isPlain(value)) {
    if (Object.prototype.toString.call(value) === "[object Arguments]") shape.open = "[Arguments] {";
    return;
  }
  for (const isKind of KINDS) if (isKind(inspected)) return;
  if (name !== "Object" || tag !== "") shape.open = `${classPrefix(name, tag, "Object")}{`;
}

/** Whether each of the first `count` elements is a number: columns of numbers align right. */
function holdsNumbers(list: ArrayLike<unknown>, count: number): boolean {
  for (let i = 0; i < count; i++) if (typeof list[i] !== "number" && typeof list[i] !== "bigint") return false;
  return true;
}

/** `value` as it is `shown`. */
function inspectObject(printer: Printer, value: object, shown: object, level: number): string {
  const name = className(shown);
  const ownTag: unknown = (shown as Record<symbol, unknown>)[Symbol.toStringTag];
  const tag = typeof ownTag !== "string" || isEnumerable(shown, Symbol.toStringTag) ? "" : ownTag;
  const shape = newShape();
  describe({ printer, value: shown, name, tag, shape });
  const keys = shape.keys ?? shownKeys(shown, shape.isList);
  if (keys.length === 0 && shape.entries === undefined)
    return shape.standsAlone ? shape.base : `${shape.open}${shape.close}`;
  if (level > printer.depth) {
    const prefix = classPrefix(name, tag, Array.isArray(shown) ? "Array" : "Object").slice(0, -1);
    return name === null ? prefix : `[${prefix}]`;
  }
  const inner = level + 1;
  printer.open.push(value);
  printer.innermost = inner;
  const entries = shape.entries === undefined ? [] : shape.entries(inner);
  for (const key of keys) entries.push(propertyText(printer, shown, key, inner));
  printer.open.pop();
  const reference = printer.circular.indexOf(value);
  if (reference >= 0) shape.base = `<ref *${reference + 1}>${shape.base === "" ? "" : ` ${shape.base}`}`;
  const lines =
    shape.isList && entries.length > 6
      ? inColumns(entries, printer.indentation, holdsNumbers(shown as ArrayLike<unknown>, entries.length))
      : entries;
  return bracketed(lines, entries.length, shape, printer.indentation, printer.innermost - inner);
}

export const inspect = (value: unknown): string => inspectValue(newPrinter(2), value, 0);
