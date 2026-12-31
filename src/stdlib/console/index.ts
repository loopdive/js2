// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7172) The console methods of a program that prints more than primitive values. The realm's own ones write the line:
 * they print one string as it is.
 */
import { format } from "./format.js";
import { printedFor } from "./structs.js";

/** The line for `args`, with the view of structs that `self` hands over. */
const lineFor = (self: unknown, args: readonly unknown[]): string => printedFor(self, () => format(args));

// Spelled out for the audit behind `library-facts.ts`: a loop over the names could define any property.
const { log, warn, error, info, debug } = console;
const printers = {
  log(this: unknown, ...args: unknown[]): void {
    log(lineFor(this, args));
  },
  warn(this: unknown, ...args: unknown[]): void {
    warn(lineFor(this, args));
  },
  error(this: unknown, ...args: unknown[]): void {
    error(lineFor(this, args));
  },
  info(this: unknown, ...args: unknown[]): void {
    info(lineFor(this, args));
  },
  debug(this: unknown, ...args: unknown[]): void {
    debug(lineFor(this, args));
  },
};
console.log = printers.log;
console.warn = printers.warn;
console.error = printers.error;
console.info = printers.info;
console.debug = printers.debug;
