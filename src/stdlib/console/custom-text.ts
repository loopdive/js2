// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7172) Objects with a method of the program that gives their text (`util.inspect.custom`). */
import { inspect, inspectValue } from "./inspect.js";
import { OWN_TEXTS } from "./printer.js";

OWN_TEXTS.push((printer, value, level) => {
  const custom = (value as Record<symbol, unknown>)[Symbol.for("nodejs.util.inspect.custom")];
  if (typeof custom !== "function") return undefined;
  const shown: unknown = custom.call(value, printer.depth - level, {}, inspect);
  if (typeof shown === "string") return shown.replaceAll("\n", `\n${" ".repeat(printer.indentation)}`);
  return shown === value ? undefined : inspectValue(printer, shown, level);
});
