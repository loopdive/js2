// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7532) The one host-side drive of a native-regime test262 module: drain its in-module microtask ring(s) and mirror
// its native stdout sink(s). Shared by the sharded worker (scripts/test262-worker.mjs), the in-process runner
// (tests/test262-runner.ts) and the multi-module fixture path (tests/test262-shared.ts), which each carried a copy.

/**
 * Export objects of the linked provider instances of a row (standalone linked-harness lane, #6723). Empty for every
 * unlinked row and off standalone.
 */
export function linkedPeerExports(target, result, importObj) {
  if (target !== "standalone") return [];
  return (result.linkedModules ?? [])
    .map((artifact) => importObj[artifact.namespace])
    .filter((exports) => exports && typeof exports === "object");
}

/**
 * (#3469, #6685) Native-regime async drive + output capture. `.then`/await continuations live on the in-module Wasm
 * microtask ring, and on the host-free lane printed output lands in an in-module GC-string sink instead of the host
 * console. This:
 *   1. calls `__drain_microtasks()` so scheduled continuations run (reaching
 *      `$DONE → print → console.log("Test262:AsyncTestComplete")`);
 *   2. reads the native `__stdout_prepare`/`__stdout_char` sink and appends each printed line.
 * All exports are feature-detected, never keyed on the target name: a native-regime module in a JS environment has the
 * ring but prints through the console capability (no `__stdout_*` exports). Returns the first error thrown while
 * draining (an async continuation that threw uncaught), else null.
 */
export function drainAndCaptureNativeStdout(exports, peers, append) {
  if (!exports) return null;
  // (#6723) A standalone linked row has one microtask ring and one stdout sink PER MODULE: `$DONE` lives in the
  // harness provider, so its completion marker lands in the provider's sink, and a continuation can hop between rings.
  // Drain every ring until none makes progress, then read every sink.
  if (peers.length > 0) {
    let drainError = null;
    const modules = [exports, ...peers];
    for (let round = 0; round < 8; round++) {
      for (const moduleExports of modules) {
        if (typeof moduleExports.__drain_microtasks !== "function") continue;
        try {
          moduleExports.__drain_microtasks();
        } catch (err) {
          drainError ??= err;
        }
      }
    }
    for (const moduleExports of modules) captureNativeStdout(moduleExports, append);
    return drainError;
  }
  let drainError = null;
  if (typeof exports.__drain_microtasks === "function") {
    try {
      exports.__drain_microtasks();
    } catch (err) {
      drainError = err;
    }
  }
  captureNativeStdout(exports, append);
  return drainError;
}

/** Mirror one module's native `__stdout_*` sink into `append`, line by line. */
export function captureNativeStdout(exports, append) {
  if (typeof exports.__stdout_prepare === "function" && typeof exports.__stdout_char === "function") {
    let len = 0;
    try {
      len = exports.__stdout_prepare() | 0;
    } catch {
      len = 0;
    }
    if (len > 0) {
      let out = "";
      for (let i = 0; i < len; i++) out += String.fromCharCode(exports.__stdout_char(i) & 0xffff);
      // Split into lines matching the console proxy's per-call entries (each console.log emitted a trailing "\n").
      // Drop the empty tail.
      for (const line of out.split("\n")) {
        if (line.length > 0) append(line);
      }
    }
  }
}
