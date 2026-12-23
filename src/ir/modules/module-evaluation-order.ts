// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The order startup runs a program's sources in, for the Prepared whole-program path. */
import { ts } from "../../ts-api.js";

/**
 * The order of §16.2.1.6.1.3.1 InnerModuleEvaluation: from the entry, each module after the modules it requests, which
 * it visits in source order, depth first. A request of a module that is still waiting for its own requests (an import
 * cycle) does not wait for it. `requested` answers a source's requests in source order, each once.
 *
 * The sources that no request reaches follow in the order of `sources`. A Script entry requests nothing, so it keeps
 * its own place there.
 */
export function moduleEvaluationOrder<T extends { readonly sourceFile: ts.SourceFile; readonly kind: string }>(
  sources: readonly T[],
  requested: (source: T) => readonly T[],
): T[] {
  const visited = new Set<T>();
  const order: T[] = [];
  const evaluate = (source: T): void => {
    if (visited.has(source)) return;
    visited.add(source);
    requested(source).forEach(evaluate);
    order.push(source);
  };
  const entry = sources.find(({ kind }) => kind === "entry");
  if (entry && ts.isExternalModule(entry.sourceFile)) evaluate(entry);
  sources.forEach(evaluate);
  return order;
}

/** Whether `statement` imports or re-exports types alone, which leaves no module request in the program. */
export function requestsNoModule(statement: ts.Statement): boolean {
  return ts.isImportDeclaration(statement)
    ? statement.importClause?.isTypeOnly === true
    : ts.isExportDeclaration(statement) && statement.isTypeOnly;
}
