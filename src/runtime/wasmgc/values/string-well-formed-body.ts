// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8903) The native body of `String.prototype.toWellFormed` (§22.1.3.31) on a string the caller has already converted
 * (ToString): the string with U+FFFD for each surrogate outside a pair. `isWellFormed` compares a string with it.
 */
import { i32Const, localGet } from "./emit-idioms.js";
import { stringScan, type StringScanBindings, type StringScanDefinition } from "./string-scan.js";

const REPLACEMENT_CHARACTER = 0xfffd;

export function buildToWellFormedDefinition(bindings: StringScanBindings): StringScanDefinition {
  const scan = stringScan(bindings, {});
  return {
    locals: scan.locals,
    body: [
      ...scan.prelude([]),
      ...scan.loop(scan.bySurrogate(scan.put([i32Const(REPLACEMENT_CHARACTER)]), scan.put([localGet(scan.at.c)]))),
      ...scan.answer(),
    ],
  };
}
