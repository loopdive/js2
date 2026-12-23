// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import { encodePreparedIrProgram, decodePreparedIrProgram } from "../src/ir/prepared-program/program-codec.js";
import { assertPreparedIrProgram } from "../src/ir/program-validation.js";
import * as layouts from "../src/ir/program/class-layouts.js";
import { sourceInput, requireProgram } from "./helpers/typed-program-fixtures.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";

const original = preparedValidationEnabled();
afterEach(() => {
  setPreparedValidation(original);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
function basic() {
  return requireProgram(
    prepareWholeIrProgram({
      ...sourceInput({ "./entry.ts": "export function run(): number { return 42; }" }),
      policy: { backend: "wasmgc", target: "standalone" },
    }),
  );
}
it.each([true, false])("requires a real successful validation with stage checks %s", (enabled) => {
  vi.stubEnv("JS2WASM_IR_VERIFY_DOMINANCE_NAIVE", "0");
  setPreparedValidation(enabled);
  const spy = vi.spyOn(layouts, "assertPreparedIrClassLayouts");
  const p = basic();
  expect(spy).toHaveBeenCalledTimes(enabled ? 1 : 0);
  assertPreparedIrProgram(p);
  assertPreparedIrProgram(p);
  expect(spy).toHaveBeenCalledTimes(enabled ? 3 : 1);
  assertPreparedIrProgram(p, { verifyDominanceNaive: true });
  vi.stubEnv("JS2WASM_IR_VERIFY_DOMINANCE_NAIVE", "1");
  assertPreparedIrProgram(p);
  expect(spy).toHaveBeenCalledTimes(enabled ? 5 : 3);
  vi.stubEnv("JS2WASM_IR_VERIFY_DOMINANCE_NAIVE", "0");
  try {
    Object.defineProperty(Object.prototype, "__changedValidationPrototype", { value: 1, configurable: true });
    assertPreparedIrProgram(p);
  } finally {
    Reflect.deleteProperty(Object.prototype, "__changedValidationPrototype");
  }
  expect(spy).toHaveBeenCalledTimes(enabled ? 6 : 4);
});
it("rechecks mutable clones and decoded data", () => {
  setPreparedValidation(false);
  const p = basic();
  const q = Object.freeze({ ...p, allocations: { ...p.allocations } });
  assertPreparedIrProgram(q);
  q.allocations.size++;
  expect(() => assertPreparedIrProgram(q)).toThrow(/denominator/);
  const copy = decodePreparedIrProgram(encodePreparedIrProgram(p));
  const spy = vi.spyOn(layouts, "assertPreparedIrClassLayouts");
  assertPreparedIrProgram(copy);
  assertPreparedIrProgram(copy);
  expect(spy).toHaveBeenCalledTimes(2);
});
it("retries after a failed first validation", () => {
  setPreparedValidation(false);
  const p = basic();
  const spy = vi.spyOn(layouts, "assertPreparedIrClassLayouts").mockImplementationOnce(() => {
    throw Error("forced failure");
  });
  expect(() => assertPreparedIrProgram(p)).toThrow(/forced failure/);
  assertPreparedIrProgram(p);
  assertPreparedIrProgram(p);
  expect(spy).toHaveBeenCalledTimes(2);
});
