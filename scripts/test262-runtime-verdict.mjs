// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Runtime-phase verdict rules of a test262 row that depend only on the thrown value, so they can be tested without a
// compiler bundle (#7354 U0, X; #7459).

import { isWasmTrap } from "./lib/wasm-exn-render.mjs";

/**
 * Does a throw out of a runtime-negative test count as the expected throw? `thrown` is its reading by
 * `readThrownValue` (scripts/lib/wasm-exn-render.mjs), `{ kinds, text }`.
 *
 * A Wasm trap is never a JavaScript throw: its message carries the frame names (`unreachable [in Test262Error()]`), so
 * its text proves nothing. For the same reason only a KIND that was read counts, never message text, and never the
 * label written for a value that could not be read.
 */
export function runtimeNegativeThrowAccepted(err, thrown, expectedErrorType) {
  if (isWasmTrap(err)) return false;
  return !expectedErrorType || thrown.kinds.includes(expectedErrorType);
}

/**
 * Verdict of an async row after the drain and the marker poll:
 * "pass" | "failure-marker" | "no-completion" | "threw-after-completion".
 * The drain stops at its first throw, so a drain error next to a completion marker is a continuation that threw or
 * trapped after `$DONE` ran.
 */
export function asyncRowVerdict({ failureMarker, completed, drainError }) {
  if (failureMarker) return "failure-marker";
  if (!completed) return "no-completion";
  return drainError == null ? "pass" : "threw-after-completion";
}
