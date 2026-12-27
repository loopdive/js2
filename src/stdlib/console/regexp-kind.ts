// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7172) RegExp. */
import { type Reader, getOwnPropertyDescriptor, slotOf } from "./built-ins.js";
import { namedText } from "./class-prefix.js";
import { KINDS, standsAlone } from "./printer.js";

const source = getOwnPropertyDescriptor(RegExp.prototype, "source")!.get as Reader;
const regexpText = RegExp.prototype.toString;

KINDS.push(({ value, name, tag, shape }) => {
  if (value === RegExp.prototype || slotOf(source, value) === undefined) return false;
  return standsAlone(shape, namedText(name, tag, "RegExp", regexpText.call(value as RegExp)));
});
