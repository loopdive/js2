// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (PR 4728) Two classes of the same name in sibling functions capture variables of different types, as in
// `temporalHelpers.js` of test262.
import { describe, expect, it } from "vitest";

import { compile, instantiateWithRuntime } from "./equivalence/standalone-helpers.js";

async function run(source: string, fileName: string) {
  const result = await compile(source, { fileName, skipSemanticDiagnostics: true, allowJs: true });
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
