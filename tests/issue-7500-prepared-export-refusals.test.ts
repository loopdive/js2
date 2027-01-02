// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7500 / #7508 — on the Prepared path an export of a class, or of any local the module-init plan has no target for,
// made `compile()` throw (an unplanned export alias, or an unresolved-export-target gap at the final validation).
// The second is refused at select, by name; a file without units is refused at the export specifier. (#8825) A class is
// exported as its value, or refused by name where the program's exports present none.
import { describe, expect, it } from "vitest";
import { compile, type Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import { preparedOptions } from "./helpers/prepared-node-agreement.js";

const options = (fileName: string): Test262CompileOptions => ({
  ...preparedOptions(),
  skipSemanticDiagnostics: true,
  fileName,
});

/** The compile result's error codes; a throw fails the test, whatever its class. */
const codes = async (source: string, fileName: string, unlowerableBodies: "abort" | "refuse") => {
  const result = await compile(source, options(fileName), undefined, unlowerableBodies);
  return { success: result.success, codes: result.errors.map((error) => error.code) };
};

const refusedAs = async (code: string, source: string, fileName = "test.js") => {
  for (const policy of ["abort", "refuse"] as const)
    expect(await codes(source, fileName, policy)).toEqual({ success: false, codes: [code] });
};

describe("#7500 — Prepared path refuses unresolved exports by name", () => {
  // (#8825) An exported class compiles where the exports present a value (`tests/issue-8825-*.test.ts`).
  it.each([
    ["export class C {}", "test.js"],
    ["export default class D {}", "test.js"],
    ["export class C {} export { C as D };", "test.js"],
    ["class C {} export { C };", "test.js"],
    ["class C {} export default C;", "test.js"],
    ["export abstract class C {}", "test.ts"],
  ])("refuses an exported class where the exports present no value: %s", async (source, fileName) => {
    const result = await compile(source, { ...options(fileName), wit: true }, undefined, "refuse");
    expect(result.errors.map((error) => error.code)).toEqual(["class-export-unsupported"]);
  });

  it.each([
    // #7508: no unit at all in this file; the refusal is located at the specifier.
    ["export { zz };"],
    ["var a = 1; export { a, zz };"],
  ])("refuses an unresolved local export: %s", async (source) => {
    await refusedAs("export-target-unsupported", source);
  });

  it.each([["declare function f(): void; export { f };"], ["import x = require('m'); export { x };"]])(
    "refuses an unresolved local export (.ts): %s",
    async (source) => {
      await refusedAs("export-target-unsupported", source, "test.ts");
    },
  );

  it("has nothing to export for a type (#9018)", async () => {
    const answer = await codes("type T = number; export { T };", "test.ts", "refuse");
    expect(answer).toEqual({ success: true, codes: [] });
  });

  it("locates a unit-less refusal at the export specifier", async () => {
    const result = await compile("const own = 1;\nexport { zz };", options("test.js"), undefined, "refuse");
    expect(result.errors).toEqual([
      expect.objectContaining({ code: "export-target-unsupported", file: "test.js", line: 2, column: 10 }),
    ]);
  });

  it.each([
    ["export default class {}", "test.js"],
    ["export { C }; class C {}", "test.js"],
    ["class C { static m() {} } { let C = 1; } export { C, C as D }; export { C as default };", "test.js"],
    ["class C {} export default C;", "test.js"],
    ["export class C extends Object {}", "test.js"],
    ["export abstract class C {}", "test.ts"],
    ["function f() {} export { f as g };", "test.js"],
    ["var v = 1; export { v };", "test.js"],
    ["export declare class C {}", "test.ts"],
    ["var [a] = [1]; export { a };", "test.js"],
    ["let { b } = { b: 1 }; export { b };", "test.js"],
    // (#11063) The module is missing, which is no fault of the clause.
    ["import { a } from './m'; export { a };", "test.js"],
    ["import * as m from './m'; export { m };", "test.js"],
  ])("still compiles %s", async (source, fileName) => {
    expect(await codes(source, fileName, "refuse")).toEqual({ success: true, codes: [] });
  });
});
