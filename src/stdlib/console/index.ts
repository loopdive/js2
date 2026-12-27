// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7172) The console methods of a program that prints more than primitive values. The realm's own ones write the line:
 * they print one string as it is.
 */
import { format } from "./format.js";

// Spelled out for the audit behind `library-facts.ts`: a loop over the names could define any property.
const { log, warn, error, info, debug } = console;
const printers = {
  log: (...args: unknown[]): void => log(format(args)),
  warn: (...args: unknown[]): void => warn(format(args)),
  error: (...args: unknown[]): void => error(format(args)),
  info: (...args: unknown[]): void => info(format(args)),
  debug: (...args: unknown[]): void => debug(format(args)),
};
console.log = printers.log;
console.warn = printers.warn;
console.error = printers.error;
console.info = printers.info;
console.debug = printers.debug;
