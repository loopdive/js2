// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10218) Where the program finds the library: the compiler writes calls of the globals (`run-time-text.ts`) and calls the
// function for `eval` and the constructors of functions as values (`dynamic-realm-code.ts`).
import { runInFunction, runTexts, setScriptScope } from "./host.js";

Object.defineProperties(globalThis, {
  __js2wasm_run_texts: { value: runTexts, configurable: true },
  __js2wasm_run_in_function: { value: runInFunction, configurable: true },
  __js2wasm_script_scope: { value: setScriptScope, configurable: true },
});

/** `REALM_CODE` of dynamic-realm-code.ts. */
function __js2wasm_realm_code(kind: string, count: number, a: unknown, b: unknown, c: unknown): unknown {
  return runTexts(kind, count > 3 ? (a as unknown[]) : [a, b, c].slice(0, count));
}
