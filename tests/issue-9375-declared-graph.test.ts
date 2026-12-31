// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, expect, it, vi } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import * as loader from "../src/checker/program-files.js";
import type { OwnProgram } from "../src/checker/source-program.js";
import { ts } from "../src/ts-api.js";

afterEach(() => vi.restoreAllMocks());

it("keeps the resolved import node while installing a fresh checker for proven declarations", () => {
  const load = vi.spyOn(loader, "programFiles");
  const files = {
    "entry.js": 'import { twice } from "./numbers.js"; console.log(twice(3));',
    "numbers.js": "export function twice(n) { return n * 2; }",
  };
  let original: OwnProgram | undefined;
  const ast = analyzeMultiSource(files, "entry.js", undefined, {
    allowJs: true,
    skipSemanticDiagnostics: true,
    provenTypes(program, sources) {
      original = program;
      const fn = sources[0]!.statements[0]!;
      if (!ts.isFunctionDeclaration(fn)) throw Error("expected function");
      return [{ declaration: fn.parameters[0]!, type: "number" }];
    },
  });
  const entry = ast.entryFile.statements[0]!;
  if (!ts.isImportDeclaration(entry)) throw Error("expected import");
  const declared = ast.program as OwnProgram;
  expect(declared).not.toBe(original);
  expect(declared.moduleOf(entry.moduleSpecifier)).toBe(ast.sourceFiles[0]);
  expect(original!.moduleOf(entry.moduleSpecifier)).toBe(ast.sourceFiles[0]);
  expect(load).toHaveBeenCalledOnce();
  expect(declared.getTypeChecker()).not.toBe(original!.getTypeChecker());
  expect(declared.getTypeChecker()).toBe(declared.getTypeChecker());
});

it("orders a cycle by the exact target selected for each importer, including re-exports", () => {
  const files = {
    "entry.js": 'import "one"; import "two";',
    "one.js": 'export * from "common";',
    "two.js": 'import "common";',
    "right.js": "export const right = 2;",
    "left.js": 'import "one"; export const left = 1;',
  };
  const graph = analyzeMultiSource(
    files,
    "entry.js",
    undefined,
    { allowJs: true, skipSemanticDiagnostics: true },
    {
      "one.js": { common: "left.js" },
      "two.js": { common: "right.js" },
    },
  );
  expect(graph.sourceFiles.map((file) => file.fileName)).toEqual([
    "left.js",
    "one.js",
    "right.js",
    "two.js",
    "entry.js",
  ]);
});

it("keeps typed and script module variants ahead of the ordinary target even through aliases", () => {
  const files = {
    "entry.js": 'import payload from "data" with { type: "json" }; import "code";',
    "plain.js": "export default 0;",
    "module.js": "export default 1;",
    "typed.js": "export default 2;",
  };
  const graph = analyzeMultiSource(
    files,
    "entry.js",
    { code: "plain.js", "code?goal=module.js": "module.js" },
    { allowJs: true, skipSemanticDiagnostics: true },
    { "entry.js": { data: "plain.js", "data?type=json.js": "typed.js" } },
  );
  expect(graph.sourceFiles.map((file) => file.fileName)).toEqual(["typed.js", "module.js", "plain.js", "entry.js"]);
});

it("probes a module variant using directory and extension substitutions", () => {
  const graph = analyzeMultiSource(
    {
      "entry.js": 'import "./code.js";',
      "code.js": "export default 1;",
      "code.js?goal=module/index.ts": "export default 2;",
    },
    "entry.js",
    undefined,
    { allowJs: true, skipSemanticDiagnostics: true },
  );
  expect(graph.sourceFiles.map((file) => file.fileName)).toEqual([
    "code.js?goal=module/index.ts",
    "code.js",
    "entry.js",
  ]);
});
