// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../ts-api.js";
import type { SourceProgram } from "./source-program.js";

/**
 * The user files of a graph, dependencies before importers and the entry last.
 *
 * ES module evaluation runs each module's body after its imports' bodies, and the top-level statements are concatenated
 * into a single `__module_init`, so a dependency must appear earlier than its importers (#1109). Cycles are tolerated by
 * dropping back-edges (first-seen wins). A root the entry does not reach comes just before the entry.
 */
export function inEvaluationOrder(
  program: SourceProgram,
  entry: ts.SourceFile,
  roots: readonly string[],
  resolve: (specifier: ts.StringLiteral, importer: string) => string | undefined,
): ts.SourceFile[] {
  const ordered = new Set<ts.SourceFile>();
  const seen = new Set<string>();
  const visit = (name: string): void => {
    if (seen.has(name)) return;
    seen.add(name);
    const file = program.getSourceFile(name);
    if (!file) return;
    for (const statement of file.statements) {
      if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
      const { moduleSpecifier } = statement;
      const imported =
        moduleSpecifier && ts.isStringLiteral(moduleSpecifier) ? resolve(moduleSpecifier, name) : undefined;
      if (imported) visit(imported);
    }
    if (file !== entry) ordered.add(file);
  };
  visit(entry.fileName);
  for (const root of roots) {
    const file = program.getSourceFile(root);
    if (file && file !== entry) ordered.add(file);
  }
  return [...ordered, entry];
}
