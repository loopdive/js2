// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10202: neither the repository's type check nor the website's build checks the types of the website. Two changes that
 * passed alone broke a page together: one gave the shared editor another parameter, the other called it.
 */
import { globSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";

it("the pages of the demos call the website's shared modules with the parameters that they have", () => {
  const { config } = ts.readConfigFile("tsconfig.json", ts.sys.readFile);
  const { options } = ts.convertCompilerOptionsFromJson(config.compilerOptions, ".");
  const pages = globSync("website/demos/*/*.ts");
  expect(pages).toContain("website/demos/operating-system/files-view.ts");
  const program = ts.createProgram([...pages, "tests/helpers/webassembly-exceptions.d.ts"], {
    ...options,
    rootDir: undefined,
    noEmit: true,
    allowJs: true,
    lib: ["lib.esnext.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    types: ["node", "vite/client"],
  });
  const errors = pages.flatMap((page) =>
    program
      .getSemanticDiagnostics(program.getSourceFile(page))
      .map(({ messageText }) => `${page}: ${ts.flattenDiagnosticMessageText(messageText, "\n")}`),
  );
  expect(errors).toEqual([]);
});
