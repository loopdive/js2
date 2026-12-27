// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7172) Map and Set. */
import { type Reader, getOwnPropertyDescriptor, slotOf } from "./built-ins.js";
import { classPrefix } from "./class-prefix.js";
import { inspectValue } from "./inspect.js";
import { MAX_ENTRIES } from "./layout.js";
import { type Inspected, KINDS, nested } from "./printer.js";
import { more } from "./text.js";

type Visit = (value: unknown, key: unknown) => void;
type ForEach = (this: unknown, visit: Visit) => void;

function isCollection(
  { printer, value, name, tag, shape }: Inspected,
  kind: string,
  readSize: Reader,
  each: ForEach,
  keyed: boolean,
): boolean {
  const size = slotOf(readSize, value) as number | undefined;
  if (size === undefined) return false;
  shape.open = `${classPrefix(name, tag, kind, `(${size})`)}{`;
  if (size === 0) return true;
  shape.entries = (level) => {
    const entries: string[] = [];
    const visit: Visit = (held, key) => {
      if (entries.length >= MAX_ENTRIES) return;
      const text = nested(
        printer,
        2,
        () => (keyed ? `${inspectValue(printer, key, level)} => ` : "") + inspectValue(printer, held, level),
      );
      entries.push(text);
    };
    each.call(value, visit);
    if (size > MAX_ENTRIES) entries.push(more(size - MAX_ENTRIES, "item"));
    return entries;
  };
  return true;
}

const mapSize = getOwnPropertyDescriptor(Map.prototype, "size")!.get as Reader;
const setSize = getOwnPropertyDescriptor(Set.prototype, "size")!.get as Reader;
const eachOfMap = Map.prototype.forEach as ForEach;
const eachOfSet = Set.prototype.forEach as ForEach;
KINDS.push(
  (inspected) => isCollection(inspected, "Map", mapSize, eachOfMap, true),
  (inspected) => isCollection(inspected, "Set", setSize, eachOfSet, false),
);
