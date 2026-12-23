// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8794) With the Prepared self-checks off, the finalizers rewrite the emitted module itself, which holds instructions
 * and types that every compile of the process shares. A compile must leave those as it found them.
 */
import { afterEach, expect, it } from "vitest";
import { compile, type CompileOptions } from "../src/index.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";

const atStart = preparedValidationEnabled();
afterEach(() => setPreparedValidation(atStart));

const PROGRAMS = [
  `export function run(n: number): string { var o: any = { a: n }; o.b = [n, "x"]; try { throw o; } catch (e: any) {
    return "" + e.b[1] + e.a; } }`,
  `class A { m() { return 1; } } class B extends A { m() { return super.m() + 1; } }
   function* g() { yield new B().m(); }
   export function run(n: number): string { var s = ""; for (var v of g()) s += v + n; return s + JSON.stringify([n]); }`,
];

it.each<[string, Partial<CompileOptions>]>([
  ["standalone", {}],
  ["standalone with stamped allocations", { standaloneAllocationOwnerExport: "__owner" } as Partial<CompileOptions>],
])("compiles to the same bytes each time, with and without the copy: %s", async (_label, options) => {
  const compileAll = async (checks: boolean) => {
    setPreparedValidation(checks);
    const binaries: Uint8Array[] = [];
    for (const source of PROGRAMS) {
      const result = await compile(source, {
        target: "standalone",
        wholeProgram: { kind: "prepared-program-required", version: 1 },
        ...options,
      } as CompileOptions);
      expect(result.errors.filter((error) => error.severity === "error")).toEqual([]);
      binaries.push(result.binary);
    }
    return binaries;
  };
  const copied = await compileAll(true);
  for (const _round of [1, 2, 3]) expect(await compileAll(false)).toEqual(copied);
  expect(await compileAll(true)).toEqual(copied);
});
