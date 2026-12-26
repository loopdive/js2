// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7172) The console methods of a program that prints more than primitive values. The realm's own ones write the line:
 * they print one string as it is.
 */
import { format } from "./format.js";
import { printedFor } from "./structs.js";

for (const name of ["log", "warn", "error", "info", "debug"] as const) {
  const write = console[name];
  const method = {
    [name](this: unknown, ...args: unknown[]): void {
      write(printedFor(this, () => format(args)));
    },
  }[name];
  Object.defineProperty(console, name, { value: method, writable: true, enumerable: true, configurable: true });
}
