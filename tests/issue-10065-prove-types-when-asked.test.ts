// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10065) Choosing the texts of a program needs no proven types, and the proof of the chosen ones runs once. */
import { expect, it, vi } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import * as proof from "../src/ir/functions/proven-types.js";
import { compileMulti, type Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";

const OPTIONS: Test262CompileOptions = {
  allowJs: true,
  target: "standalone",
  wholeProgram: { kind: "prepared-program-required", version: 1 },
};
const USED = "export const twice = (x) => x * 2;";

it("proves the types when the checker is asked for, and once", () => {
  const provenTypes = vi.fn(() => []);
  const ast = analyzeMultiSource({ "a.js": USED }, "a.js", undefined, { allowJs: true, provenTypes });
  expect(ast.names.getSymbolAtLocation(ast.entryFile)?.exports?.size).toBe(1);
  expect(provenTypes).not.toHaveBeenCalled();
  expect(ast.checker).toBe(ast.checker);
  expect(ast.program.getSourceFile("a.js")).toBe(ast.entryFile);
  expect(provenTypes).toHaveBeenCalledOnce();
});

it.each([
  ["with all of its text", `import { twice } from "./a.js"; export const four = () => twice(2);`],
  [
    "without what nothing reaches",
    `import { twice } from "./a.js"; function unused() {} export const four = () => twice(2);`,
  ],
  ["with the word defer", `import { twice } from "./a.js"; function defer() {} export const four = () => twice(2);`],
])("proves the types of a program once: %s", async (_name, main) => {
  const provenTypes = vi.spyOn(proof, "provenTypes");
  const result = await compileMulti({ "a.js": USED, "main.js": main }, "main.js", OPTIONS);
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  expect(provenTypes).toHaveBeenCalledOnce();
  provenTypes.mockRestore();
});
