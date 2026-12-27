// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { analyzeMultiSource } from "../../src/checker/index.js";
import { markSuppliedSource, type SourceSupply, withLibrarySources } from "../../src/compiler/realm-library-supply.js";
import { provenTypes } from "../../src/ir/functions/proven-types.js";
import { ownSources } from "../../src/ir/realm-library/program-parts.js";
import { ts } from "../../src/ts-api.js";

/** The functions that the host, or the entry made for it, calls. */
const HARNESS: ReadonlySet<string> = new Set(["body", "run"]);

/** (#9065) `f(a number) string` for each function of `files`, beside `libraries`, that has a proven type. */
export function proven(
  files: Readonly<Record<string, string>>,
  entry = "main.js",
  libraries: readonly SourceSupply[] = [],
): string[] {
  // (#9274) The entry is the one the compiler makes for the host, as `standaloneSourceAnalysis` asks for it.
  const options = {
    allowJs: true,
    typesAreHints: true,
    prepareSource: (source: ts.SourceFile) => markSuppliedSource(source, libraries),
  };
  const graph = withLibrarySources(files, libraries);
  const { checker, sourceFiles, entryFile } = analyzeMultiSource(graph, entry, undefined, options);
  const types = new Map(
    provenTypes(checker, sourceFiles, entryFile).map(({ declaration, type }) => [declaration, type]),
  );
  const found: string[] = [];
  for (const statement of ownSources(sourceFiles).flatMap(({ statements }) => [...statements]))
    if (ts.isFunctionDeclaration(statement)) {
      const parameters = statement.parameters.map((parameter) =>
        types.has(parameter) ? `${parameter.name.getText()} ${types.get(parameter)}` : parameter.name.getText(),
      );
      const isTyped = types.has(statement) || statement.parameters.some((parameter) => types.has(parameter));
      if (isTyped && !HARNESS.has(statement.name!.text))
        found.push(`${statement.name!.text}(${parameters.join(", ")}) ${types.get(statement) ?? ""}`.trim());
    }
  return found;
}
