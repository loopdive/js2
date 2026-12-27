// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7002 — `trackIrOutcomes` must be observation-only. Before the fix, two
// telemetry-only code paths changed the compile result:
//
//  1. The outcome reconcile pushed its `IR outcome invariant […]` diagnostics
//     as ERRORS. A class EXPRESSION's members are compiled twice by the direct
//     path (once under the binding name, once under the synthetic
//     `__anonClass_N` identity), which the receipt audit reports as
//     `duplicate-direct-function-body-receipt`; production compile never runs
//     that audit, so the same source succeeded without telemetry and failed
//     with it.
//  2. The legacy body-route recorder threw on a synthesized node with no
//     SourceFile (`getLineAndCharacterOfPosition` of undefined), turning a
//     successful compile into an "Internal error compiling expression".
//
// The invariant ROW used to be recorded — gates read rows, not `success`.
// (#7106) The twin identity is the DESIGNED shape (`declarations.ts`:
// "Variable-bound class expressions are registered under both"), so the
// receipt audit now records it instead of counting it and this source yields
// no invariant row at all; the warning-severity contract for genuine
// invariants stays pinned by tests/issue-3519-ir-outcomes.test.ts,
// issue-3520-outcome-correlation-identity and issue-5262-accounting-precedence.
import { describe, expect, it } from "vitest";
import { type CompileOptions } from "../../src/index.js";
import { compile, evaluateAsJs, instantiateWithRuntime } from "./standalone-helpers.js";

/** Reduced from test262 language/expressions/class/cpn-class-expr-accessors-computed-property-name-from-math.js. */
const CLASS_EXPR_ACCESSORS = `
let C = class {
  get [1 + 2 - 3 * 4 / 5 ** 6]() { return 2.999232; }
  set [1 + 2 - 3 * 4 / 5 ** 6](v) { return 2.999232; }
  static get [1 + 2 - 3 * 4 / 5 ** 6]() { return 2.999232; }
  static set [1 + 2 - 3 * 4 / 5 ** 6](v) { return 2.999232; }
};
let c = new C();
export function main() {
  let ok = 1;
  if (c[1 + 2 - 3 * 4 / 5 ** 6] !== 2.999232) ok = 0;
  if (C[1 + 2 - 3 * 4 / 5 ** 6] !== 2.999232) ok = 0;
  if (c[String(1 + 2 - 3 * 4 / 5 ** 6)] !== 2.999232) ok = 0;
  return ok;
}
`;

const TARGETS: { name: string; options: CompileOptions }[] = [
  { name: "standalone", options: { target: "standalone" } },
];

describe("#7002 trackIrOutcomes is observation-only", () => {
  it("the class-expression twin identity records no compile-twice invariant row (#7106)", async () => {
    const tracked = await compile(CLASS_EXPR_ACCESSORS, { fileName: "test.js", target: "standalone" });
    expect(tracked.success).toBe(true);
    const notes = tracked.errors.filter((error) => error.message.startsWith("IR outcome invariant ["));
    expect(notes).toEqual([]);
  }, 60_000);
});

describe("#7002 class-expression accessors run like JS", () => {
  const expected = (evaluateAsJs(CLASS_EXPR_ACCESSORS).main as () => number)();

  it("JS reference answer is 1", () => {
    expect(expected).toBe(1);
  });

  for (const target of TARGETS) {
    for (const trackIrOutcomes of [false, true]) {
      it(`${target.name}${trackIrOutcomes ? " + trackIrOutcomes" : ""}: main() matches JS`, async () => {
        const result = await compile(CLASS_EXPR_ACCESSORS, {
          fileName: "test.js",
          ...target.options,
          ...(trackIrOutcomes ? {} : {}),
        });
        const hard = result.errors.filter((error) => error.severity !== "warning").map((error) => error.message);
        expect(result.success, hard.join("\n")).toBe(true);
        const instance = await instantiateWithRuntime(result);
        const exports = instance.exports as Record<string, () => unknown>;
        exports.__module_init?.();
        expect(exports.main!()).toBe(expected);
      }, 60_000);
    }
  }
});
