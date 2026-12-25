// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** An empty counter of result rows by status. */
export function createCounts() {
  return {
    pass: 0,
    fail: 0,
    compile_error: 0,
    compile_timeout: 0,
    skip: 0,
    total: 0,
    // Kept for the standalone high-water compatibility contract. Under the
    // v4 oracle every standalone `pass` is host-free, so this equals `pass`.
    // The gc/js-host lane still computes it as informational metadata.
    host_free_pass: 0,
    // Passes whose compile emitted every terminal unit from the IR — zero
    // direct (legacy) bodies. The honest "IR path" number on the hybrid route.
    ir_only_pass: 0,
    // Rows that carried an IR route census at all (older rows have none), so
    // the percentage has a true denominator.
    ir_measured: 0,
  };
}
