// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7814 — a closure-invocation refusal is located at the call site's unit: a site's own refusal at that site, the
// whole-source effect proof's at the first certified site. A module entry with only declarations has no module-init
// unit; before the fix these refusals had no owner and surfaced as a PreparedIrProgramInvariantError ("source
// preparation failed without an original owner").
import { describe, expect, it } from "vitest";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import { analyzeMultiSource } from "../src/checker/index.js";
import { preparedCodeStrictness } from "../src/compiler/prepared-code-strictness.js";

function prepare(text: string) {
  const source = analyzeMultiSource({ "./entry.ts": text }, "./entry.ts");
  return prepareWholeIrProgram({
    sourceFiles: source.sourceFiles,
    entrySource: source.entryFile,
    checker: source.checker,
    deferTopLevelInit: false,
    codeStrictness: preparedCodeStrictness(undefined),
    policy: {
      target: "standalone",
      backend: "wasmgc",
      numberBoundary: { box: "native", unbox: "native" },
      booleanBoundary: { box: "unsupported", unbox: "native" },
      stringConst: { storage: "native" },
    },
  });
}

// The unit of `run`, the entry's first (and only) top-level function with a body: never the getter, never a
// module-init unit.
const runUnit = /entry\.ts:root:top-level-function:0000000000000000$/;
const fn = "const fn = function(value: number): number { return value + 3; };";

function expectRefusalAtRun(text: string, detail: RegExp) {
  const result = prepare(text);
  expect(result.kind).toBe("unsupported");
  if (result.kind === "prepared") return;
  expect(result.detail).toMatch(detail);
  expect(result.unitId).toMatch(runUnit);
}

describe("#7814 — a closure-invocation refusal is located at its site", () => {
  it.each([
    ["an ambient declaration", "declare function outside(): number;", "return outside();"],
    ["a hidden nested call", "declare function outside(): number;", "const hidden = () => outside(); return 7;"],
  ])("locates the effect proof's refusal of %s at the first site's unit", (_label, prelude, body) => {
    expectRefusalAtRun(
      `${prelude}
      export function run() {
        const object = { get value() { ${body} } };
        ${fn}
        return fn.call(null, object.value);
      }`,
      /^native closure invocation: /,
    );
  });

  it.each([
    ["a spread call", "const a = [1]; return fn.call(null, ...a);", /optional or spread invocation/],
    ["a non-literal apply list", "const a = [1]; return fn.apply(null, a as any);", /certified dense array literal/],
    ["an optional call", "return fn.call?.(null, 1);", /optional or spread invocation/],
  ])("locates the refusal of %s at its own site's unit", (_label, body, detail) => {
    expectRefusalAtRun(`export function run() { ${fn} ${body} }`, detail);
  });

  it("prepares accepted sites: each site's owner lookup runs on the success path too", () => {
    expect(prepare(`export function run() { ${fn} return fn.call(null, 1) + fn.apply(null, [2]); }`).kind).toBe(
      "prepared",
    );
  });
});
