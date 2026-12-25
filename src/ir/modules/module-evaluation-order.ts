// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The order startup runs a program's sources in, for the Prepared whole-program path. */
import { ts } from "../../ts-api.js";

/**
 * The order of §16.2.1.6.1.3.1 InnerModuleEvaluation: each of `roots` after the modules it requests, which it visits in
 * source order, depth first. A request of a module that is still waiting for its own requests (an import cycle) does not
 * wait for it. `requested` answers a source's requests in source order. (#9336) `begins` hears of each source, before its
 * requests, how many have ended.
 */
export function evaluationOrder<T>(
  roots: Iterable<T>,
  requested: (source: T) => readonly T[],
  begins?: (source: T, ended: number) => void,
): T[] {
  const visited = new Set<T>();
  const order: T[] = [];
  const evaluate = (source: T): void => {
    if (visited.has(source)) return;
    visited.add(source);
    begins?.(source, order.length);
    requested(source).forEach(evaluate);
    order.push(source);
  };
  for (const root of roots) evaluate(root);
  return order;
}

/**
 * The {@link evaluationOrder} of a program's `sources` from its entry. The sources that no request reaches follow in the
 * order of `sources`. A Script entry requests nothing, so it keeps its own place there.
 */
export function moduleEvaluationOrder<T extends { readonly sourceFile: ts.SourceFile; readonly kind: string }>(
  sources: readonly T[],
  requested: (source: T) => readonly T[],
): T[] {
  const entry = sources.find(({ kind }) => kind === "entry");
  const first = entry && ts.isExternalModule(entry.sourceFile) ? [entry] : [];
  return evaluationOrder([...first, ...sources], requested);
}
