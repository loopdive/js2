// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";

it.each([false, true])("hands off the checker for the selected texts (changed: %s)", async (changed) => {
  const source = "const spare = 1; export const live = 2;";
  const selected = changed ? source.replace("const spare = 1;", " ".repeat(16)) : source;
  let previousChecker: object | undefined;
  let previousEntry: object | undefined;
  const result = await compile(
    source,
    {
      fileName: "entry.ts",
      wholeProgram: { kind: "prepared-program-required", version: 1 },
      target: "standalone",
    },
    (files, ast) => {
      expect(ast.entryFile.text).toBe(source);
      previousChecker = ast.checker;
      previousEntry = ast.entryFile;
      return changed ? { "entry.ts": selected } : files;
    },
    undefined,
    ({ entryAst, sourcesContent }) => {
      expect(previousEntry).toBeDefined();
      expect(entryAst.sourceFile === previousEntry).toBe(!changed);
      expect(entryAst.checker === previousChecker).toBe(!changed);
      expect(entryAst.sourceFile.text).toBe(selected);
      expect(sourcesContent.get("entry.ts")).toBe(selected);
      return {
        kind: "presentation-unsupported",
        gaps: [{ field: "graph", code: "observed-entry", detail: "stop at the handoff" }],
      };
    },
  );
  expect(result.errors).toMatchObject([{ file: "entry.ts", code: "observed-entry", severity: "error" }]);
});
