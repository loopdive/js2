// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7814 — the whole-source closure-invocation effect proof refuses on behalf of its certified sites, so its refusal
// is located at the first site's unit. A module entry with only declarations has no module-init unit; before the fix
// the refusal there had no owner and surfaced as a PreparedIrProgramInvariantError ("source preparation failed
// without an original owner").
import { describe, expect, it } from "vitest";
import { prepareWholeIrProgram } from "../src/ir/program-preparation.js";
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

describe("#7814 — a closure-invocation effect refusal is located at its site", () => {
  it.each([
    ["an ambient declaration", "declare function outside(): number;", "return outside();"],
    ["a hidden nested call", "declare function outside(): number;", "const hidden = () => outside(); return 7;"],
  ])("refuses %s in a module entry without module-init code at the call site's unit", (_label, prelude, body) => {
    const result = prepare(`${prelude}
      export function run() {
        const object = { get value() { ${body} } };
        const fn = function(value: number): number { return value + 3; };
        return fn.call(null, object.value);
      }`);
    expect(result.kind).toBe("unsupported");
    if (result.kind === "prepared") return;
    expect(result.detail).toMatch(/^native closure invocation: /);
    expect(result.unitId).toBeDefined();
  });
});
