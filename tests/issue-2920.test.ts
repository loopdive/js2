// #2920 — the verdict of a negative parse/early/resolution test whose compile SUCCEEDED.
//
// The compiler then did not detect the expected early error. The historical policy
// scored a conformance PASS whenever the produced Wasm merely failed to
// instantiate/link (an INCIDENTAL pass, the #2898 fragility) — ~439 false passes.
// The strict verdict is always FAIL: an incidental link failure is not
// spec-conformant early-error detection.
import { describe, it, expect } from "vitest";
import { negativeCompileSucceededVerdict } from "../scripts/negative-verdict.mjs";

describe("#2920 negativeCompileSucceededVerdict", () => {
  it("fails for every expected type and names the undetected error", () => {
    for (const type of ["SyntaxError", "ReferenceError", undefined]) {
      expect(negativeCompileSucceededVerdict(type)).toEqual({
        status: "fail",
        error: `expected ${type ?? "early error"} but compiled with no diagnostic (early error not detected)`,
      });
    }
  });
});
