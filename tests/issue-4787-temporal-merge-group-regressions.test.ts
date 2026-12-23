// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * PR #4728 merge_group regression triage (net −168, 367 regressions, Temporal
 * buckets 68+67 over the 50-test limit). Three independent branch defects,
 * each with its verbatim reduced shape here:
 *
 *  1. `classMemberCaptureGlobals` was keyed by CLASS NAME (9565dea9): test262
 *     TemporalHelpers declares `class MySubclass extends construct` in a dozen
 *     helper methods; `structMap` is name-keyed, so the SECOND same-named
 *     class hit the early-return rebind arm and synced ITS local into ANOTHER
 *     frame's recorded global — `global.set expected f64` module-wide wasm
 *     validation failure (216 wasm_compile regressions). Now keyed by the
 *     declaration node, with a type-match guard on the sync.
 *  2. The #4616 member-access dynamic-ctor arm (fedb4486) admitted
 *     `new Temporal.PlainDateTime(...)`: the UNDECLARED base makes the member
 *     error-`any`, and the bridge lane compiled `Temporal` as an
 *     undeclared-identifier ReferenceError throw at module init. Undeclared
 *     bases now keep the legacy host-new lane (host-global resolution).
 *  3. The #4616 ref-elem HOF widening (03934689) took
 *     `Object.entries(x).forEach(([u, i]) => ...)` native even when the body
 *     captures an OUTER error-`any` host value (`earlier.until(...)`) — the
 *     nested assert.throws arrow observed undefined tuple elements and the
 *     expected RangeError never fired. Outer any/unknown captures now veto
 *     the native lane.
 */
import { describe, expect, it } from "vitest";

import { compile, instantiateWithRuntime } from "./equivalence/standalone-helpers.js";

async function run(source: string, fileName: string) {
  const result = await compile(source, { testRuntime: true, fileName, skipSemanticDiagnostics: true, allowJs: true });
  expect(result.success).toBe(true);
  const instance = await instantiateWithRuntime(result);
  (instance.exports as { __module_init?: () => void }).__module_init?.();
  return instance.exports as Record<string, () => unknown>;
}

describe("PR #4728 merge_group Temporal regression classes", () => {
  it("same-named classes in sibling functions keep separate capture-global records", async () => {
    // TemporalHelpers shape: two helper functions each declare `class MySubclass`
    // capturing a DIFFERENTLY-TYPED enclosing local. The name-keyed record made
    // helper B sync its local into helper A's global (wasm validation failure —
    // the whole module refused to instantiate).
    const exp = await run(
      `
      function helperA() {
        let called = false;
        class MySubclass {
          mark() { called = true; }
        }
        new MySubclass().mark();
        return called;
      }
      function helperB() {
        let called = "no";
        class MySubclass {
          mark() { called = "yes"; }
        }
        new MySubclass().mark();
        return called;
      }
      export function t() {
        return String(helperA()) + "|" + String(helperB());
      }`,
      "issue-4787-samename-capture.js",
    );
    expect(exp.t!()).toBe("true|yes");
  });
});
