// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { CompileError } from "../index.js";
import { importPhase, isImportExpression } from "../shared/import-calls.js";
import { forEachChild, ts } from "../ts-api.js";

/** (#1315, #9323) An error for each `import.defer()` and `import.source()`, which only the Prepared path compiles. */
export function importPhaseErrors(source: ts.SourceFile): CompileError[] {
  const errors: CompileError[] = [];
  const visit = (node: ts.Node): void => {
    if (isImportExpression(node) && importPhase(node) !== "evaluation") {
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
      const message = `SyntaxError: import.${importPhase(node)}(...) is not supported (Stage 3 proposal — import-defer / source-phase-imports)`;
      errors.push({ message, line: line + 1, column: character + 1, severity: "error" });
    }
    forEachChild(node, visit);
  };
  if (/\b(?:defer|source)\b/.test(source.text)) visit(source);
  return errors;
}
