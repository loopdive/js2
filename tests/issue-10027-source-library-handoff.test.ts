// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";

it.each([false, true])("hands off the checked Intl graph through console retry (large: %s)", async (large) => {
  const source =
    (large ? "/*" + "x".repeat(250_000) + "*/" : "") +
    'export function compare(x) { console.log(x); return new Intl.Collator("en").compare(x, "a"); }';
  let original: object | undefined;
  const attempts: string[][] = [];
  const texts = new Set<string>();
  const result = await compile(
    source,
    {
      fileName: "entry.js",
      allowJs: true,
      // The executable supplies Temporal even for programs that do not name it.
      realmLibraries: [
        {
          kind: "compiled",
          library: { name: "temporal", globals: ["Temporal"], members: [] },
          load() {
            throw new Error("unused Temporal image");
          },
        },
      ],
      skipSemanticDiagnostics: true,
      target: "standalone",
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    },
    (files, ast) => {
      original = ast.checker;
      return files;
    },
    undefined,
    ({ entryAst, sourcesContent }) => {
      expect(original).toBeDefined();
      expect(entryAst.checker).not.toBe(original);
      expect(entryAst.sourceFile.text).toBe(source);
      const libraries = [...sourcesContent.keys()].filter((name) => name !== "entry.js");
      attempts.push(libraries);
      texts.add(sourcesContent.get("<realm-library:00:intl>.js")!);
      // A large exported program tries inspection first. A refusal must retry without the console library.
      return {
        kind: "presentation-unsupported",
        gaps: [{ field: "graph", code: "observed-join", detail: "stop at the handoff" }],
      };
    },
  );
  expect(result.errors).toMatchObject([{ code: "observed-join" }]);
  const intl = "<realm-library:00:intl>.js";
  expect(attempts).toEqual(large ? [[intl, "<realm-library:01:console>.js"], [intl]] : [[intl]]);
  expect([...texts]).toEqual([expect.stringContaining("Collator")]);
});
