// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7532) The one host-side drive of a test262 module: drain its in-module microtask ring and mirror its native stdout
// sink.

import { printedText } from "../src/shared/contracts/native-output.ts";

/**
 * (#3469, #6685) `.then`/await continuations wait in the module's own microtask ring, and what it prints lands in its own
 * string sink. This runs the ring (reaching `$DONE → print → console.log("Test262:AsyncTestComplete")`) and appends each
 * printed line. Returns the error an async continuation threw uncaught, else null.
 */
export function drainAndCaptureNativeStdout(exports, append) {
  let drainError = null;
  try {
    exports.__drain_microtasks?.();
  } catch (err) {
    drainError = err;
  }
  captureNativeStdout(exports, append);
  return drainError;
}

/** Append what the module has printed, line by line. */
export function captureNativeStdout(exports, append) {
  for (const line of printedText(exports).split("\n")) if (line.length > 0) append(line);
}
