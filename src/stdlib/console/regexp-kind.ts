// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7172) RegExp. */
import { getter, slotOf } from "./built-ins.js";
import { classPrefix } from "./class-name.js";
import { KINDS, standsAlone } from "./printer.js";

const source = getter(RegExp.prototype, "source");
const regexpText = RegExp.prototype.toString;

KINDS.push(({ value, name, tag, shape }) => {
  if (value === RegExp.prototype || slotOf(source, value) === undefined) return false;
  const prefix = classPrefix(name, tag, "RegExp");
  const text = regexpText.call(value as RegExp);
  return standsAlone(shape, prefix === "RegExp " ? text : prefix + text);
});
