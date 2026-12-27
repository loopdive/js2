// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7172) The objects around a primitive value: `[Number: 1]`. */
import { type Reader, slotOf } from "./built-ins.js";
import { shownKeys } from "./inspect.js";
import { primitiveText } from "./primitive.js";
import { type Kind, KINDS, standsAlone } from "./printer.js";

const wrapper =
  (kind: string, read: Function): Kind =>
  ({ value, name, tag, shape }) => {
    const primitive = slotOf(read as Reader, value);
    if (primitive === undefined) return false;
    if (kind === "String") shape.keys = shownKeys(value, true);
    const maker = name === kind ? "" : name === null ? " (null prototype)" : ` (${name})`;
    const tagged = tag === "" || tag === name ? "" : ` [${tag}]`;
    return standsAlone(shape, `[${kind}${maker}: ${primitiveText(primitive)}]${tagged}`);
  };

KINDS.push(
  wrapper("Number", Number.prototype.valueOf),
  wrapper("String", String.prototype.valueOf),
  wrapper("Boolean", Boolean.prototype.valueOf),
  wrapper("Symbol", Symbol.prototype.valueOf),
  wrapper("BigInt", BigInt.prototype.valueOf),
);
