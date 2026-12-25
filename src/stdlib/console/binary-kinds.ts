// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7172) TypedArrays, ArrayBuffer and DataView. */
import { getPrototypeOf, getter, isInstance } from "./built-ins.js";
import { classPrefix } from "./class-prefix.js";
import { describeList, inspectValue } from "./inspect.js";
import { primitiveText } from "./primitive.js";
import { type Inspected, KINDS, firstEntries, nested } from "./printer.js";
import { byteText } from "./text.js";

const typedArrayTag = getter(getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag);

/** The accessor `key` of a buffer or view, which node writes in brackets. */
function accessorText(
  { printer, value }: Inspected,
  key: "byteLength" | "byteOffset" | "buffer",
  level: number,
): string {
  const read = (value as DataView)[key];
  return `[${key}]: ${nested(printer, 2, () => inspectValue(printer, read, level))}`;
}

function bytesText(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const digits = firstEntries(bytes.length, (index) => byteText(bytes[index]!), "byte");
  return `[Uint8Contents]: <${digits.join(" ")}>`;
}

// The realm calls no accessor of ArrayBuffer and DataView through a value yet, so their prototypes answer for the slot.
KINDS.push(
  (inspected) => {
    const { value, shape } = inspected;
    const kind = typedArrayTag.call(value) as string | undefined;
    if (kind === undefined) return false;
    const { length } = value as Uint8Array;
    describeList(inspected, kind, length);
    // The realm lists no keys of a TypedArray yet.
    shape.keys = [];
    if (length > 0) shape.entries = () => firstEntries(length, (index) => primitiveText((value as Uint8Array)[index]));
    return true;
  },
  (inspected) => {
    const { value, name, tag, shape } = inspected;
    if (!isInstance(value, ArrayBuffer) && tag !== "SharedArrayBuffer") return false;
    shape.open = `${classPrefix(name, tag, "ArrayBuffer")}{`;
    shape.entries = (level) => [bytesText(value as ArrayBuffer), accessorText(inspected, "byteLength", level)];
    return true;
  },
  (inspected) => {
    const { value, name, tag, shape } = inspected;
    if (!isInstance(value, DataView)) return false;
    shape.open = `${classPrefix(name, tag, "DataView")}{`;
    shape.entries = (level) =>
      (["byteLength", "byteOffset", "buffer"] as const).map((key) => accessorText(inspected, key, level));
    return true;
  },
);
