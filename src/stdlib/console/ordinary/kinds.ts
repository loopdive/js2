// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7172) The objects with content of their own, for the ordinary pipeline, which calls
 * `forEach` of a map or a set only behind `instanceof`. */
import { inspectValue } from "../inspect.js";
import { MAX_ENTRIES } from "../layout.js";
import { primitiveText } from "../primitive.js";
import { type Inspected, KINDS, firstEntries, nested, standsAlone } from "../printer.js";
import { more } from "../text.js";
import { kindOf } from "./built-ins.js";

/** `members` holds the parts of each entry: a key and what it stands for, or one member. */
function describeCollection({ printer, name, shape }: Inspected, members: readonly unknown[][]): true {
  shape.open = `${name}(${members.length}) {`;
  if (members.length === 0) return true;
  shape.entries = (level) => {
    const entries: string[] = [];
    for (let index = 0; index < members.length && index < MAX_ENTRIES; index++) {
      const parts = members[index]!;
      entries.push(nested(printer, 2, () => parts.map((part) => inspectValue(printer, part, level)).join(" => ")));
    }
    if (members.length > MAX_ENTRIES) entries.push(more(members.length - MAX_ENTRIES, "item"));
    return entries;
  };
  return true;
}

/** A TypedArray. Nothing tells which one it is, so it prints as an array. */
function describeView({ value, shape }: Inspected): boolean {
  if (Array.isArray(value) || kindOf(value) !== "Array") return false;
  const { length } = value as Uint8Array;
  shape.open = "[";
  shape.close = "]";
  shape.isList = true;
  shape.keys = [];
  if (length > 0) shape.entries = () => firstEntries(length, (index) => primitiveText((value as Uint8Array)[index]));
  return true;
}

KINDS.push(describeView, (inspected) => {
  const { value, shape } = inspected;
  switch (kindOf(value)) {
    case "Map": {
      const members: unknown[][] = [];
      if (value instanceof Map)
        value.forEach((held, key) => {
          members.push([key, held]);
        });
      return describeCollection(inspected, members);
    }
    case "Set": {
      const members: unknown[][] = [];
      if (value instanceof Set)
        value.forEach((held) => {
          members.push([held]);
        });
      return describeCollection(inspected, members);
    }
    case "Date":
      // Under WASI a date of unknown type has no methods, so this one is told again.
      if (!(value instanceof Date)) return false;
      return standsAlone(shape, Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString());
    case "ArrayBuffer":
      // Its bytes are out of reach here.
      shape.keys = [];
      return true;
    case "RegExp":
      return standsAlone(shape, String(value));
    case "Number":
      return standsAlone(shape, `[Number: ${primitiveText(Number(value))}]`);
    case "String":
      shape.keys = [];
      return standsAlone(shape, `[String: ${primitiveText(String(value))}]`);
    case "Boolean":
      return standsAlone(shape, `[Boolean: ${String(value)}]`);
    default:
      return false;
  }
});
