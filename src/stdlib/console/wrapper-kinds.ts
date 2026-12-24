// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7172) The objects around a primitive value: `[Number: 1]`. */
import { type Reader, slotOf } from "./built-ins.js";
import { shownKeys } from "./inspect.js";
import { primitiveText } from "./primitive.js";
import { type Inspected, KINDS, standsAlone } from "./printer.js";

function isWrapper({ value, name, tag, shape }: Inspected, kind: string, read: Reader): boolean {
  const primitive = slotOf(read, value);
  if (primitive === undefined) return false;
  if (kind === "String") shape.keys = shownKeys(value, true);
  const maker = name === kind ? "" : name === null ? " (null prototype)" : ` (${name})`;
  const tagged = tag === "" || tag === name ? "" : ` [${tag}]`;
  return standsAlone(shape, `[${kind}${maker}: ${primitiveText(primitive)}]${tagged}`);
}

for (const [kind, prototype] of [
  ["Number", Number.prototype],
  ["String", String.prototype],
  ["Boolean", Boolean.prototype],
  ["Symbol", Symbol.prototype],
  ["BigInt", BigInt.prototype],
] as const)
  KINDS.push((inspected) => isWrapper(inspected, kind, prototype.valueOf as Reader));
