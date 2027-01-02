// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The order of §16.2.1.6.1.3.1 InnerModuleEvaluation: each of `roots` after the modules it requests, which it visits in
 * source order, depth first. A request of a module that is still waiting for its own requests (an import cycle) does not
 * wait for it. `requested` answers a source's requests in source order.
 */
export function evaluationOrder<T>(roots: Iterable<T>, requested: (source: T) => readonly T[]): T[] {
  const visited = new Set<T>();
  const order: T[] = [];
  const evaluate = (source: T): void => {
    if (visited.has(source)) return;
    visited.add(source);
    requested(source).forEach(evaluate);
    order.push(source);
  };
  for (const root of roots) evaluate(root);
  return order;
}
