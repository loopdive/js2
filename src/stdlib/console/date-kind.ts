// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7172) Date. */
import { type Reader, slotOf } from "./built-ins.js";
import { classPrefix } from "./class-name.js";
import { KINDS, standsAlone } from "./printer.js";

const { getTime, toISOString } = Date.prototype;

KINDS.push(({ value, name, tag, shape }) => {
  const time = slotOf(getTime as Reader, value) as number | undefined;
  if (time === undefined) return false;
  const prefix = classPrefix(name, tag, "Date");
  const text = Number.isNaN(time) ? "Invalid Date" : toISOString.call(value as Date);
  return standsAlone(shape, prefix === "Date " ? text : prefix + text);
});
