// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8794) With the Prepared self-checks off, the finalizers rewrite the emitted module itself, which holds instructions
 * and types that every compile of the process shares. They must not write to one of those.
 */
import { afterEach, expect, it, vi } from "vitest";
import * as presentation from "../src/compiler/ir-program-presentation.js";
import type { WasmModule } from "../src/ir/types.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";

const atStart = preparedValidationEnabled();
afterEach(() => {
  vi.restoreAllMocks();
  setPreparedValidation(atStart);
});

const PROGRAMS = [
  "var o = { a: 1 }; o.b = [2, 'x']; try { throw o; } catch (e) { var out = e.b[1] + e.a; }",
  "function F(n) { this.n = n; } F.prototype.get = function () { return this.n; }; var out = '' + new F(3).get();" +
    " for (var k in { x: 1, y: 2 }) out += k; out += new Map([[1, 2]]).get(1) + [3, 1].sort().join();",
];

/** The own values of every object `module` holds, by object. */
function ownValues(module: WasmModule): Map<object, readonly unknown[]> {
  const values = new Map<object, readonly unknown[]>();
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== "object" || values.has(value)) return;
    const own = value instanceof Map || value instanceof Set ? [...value.values()] : Object.values(value);
    values.set(value, own);
    own.forEach(visit);
  };
  visit(module);
  return values;
}

it("finalizes the emitted module without a copy, and writes to nothing two compiles share", async () => {
  const begin = presentation.beginPreparedPresentationFinalization;
  const finalized: { copied: boolean; before: Map<object, readonly unknown[]> }[] = [];
  vi.spyOn(presentation, "beginPreparedPresentationFinalization").mockImplementation((prepared) => {
    const token = begin(prepared);
    finalized.push({
      copied: token.outputModule.types !== prepared.emission.module.types,
      before: ownValues(token.outputModule),
    });
    return token;
  });
  const compileAll = async (checks: boolean) => {
    setPreparedValidation(checks);
    const binaries: Uint8Array[] = [];
    for (const source of PROGRAMS) {
      const result = await compile(source, runnerOptions());
      expect(result.errors.filter((error) => error.severity === "error").map((error) => error.message)).toEqual([]);
      binaries.push(result.binary);
    }
    return binaries;
  };
  const copied = await compileAll(true);
  expect(await compileAll(false)).toEqual(copied);
  expect(await compileAll(true)).toEqual(copied);
  expect(finalized.map((row) => row.copied)).toEqual([true, true, false, false, true, true]);
  const [first, second] = [finalized[2]!.before, finalized[3]!.before];
  const shared = [...first.keys()].filter((object) => second.has(object));
  expect(shared.length).toBeGreaterThan(0);
  for (const object of shared)
    expect(object instanceof Map || object instanceof Set ? [...object.values()] : Object.values(object)).toEqual(
      first.get(object),
    );
}, 180_000);
