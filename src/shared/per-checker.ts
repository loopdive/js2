// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../ts-api.js";

/**
 * `analyse`, asked once per checker and node. An answer that holds symbols is only right for the checker it came from: an
 * incremental compile reuses the nodes of the text that stayed the same and binds them to new symbols (#9415).
 */
export function perChecker<N extends ts.Node, T extends object>(
  analyse: (checker: ts.TypeChecker, node: N) => T,
): (checker: ts.TypeChecker, node: N) => T {
  const answers = new WeakMap<ts.TypeChecker, WeakMap<N, T>>();
  return (checker, node) => {
    let known = answers.get(checker);
    if (known === undefined) answers.set(checker, (known = new WeakMap()));
    let answer = known.get(node);
    if (answer === undefined) known.set(node, (answer = analyse(checker, node)));
    return answer;
  };
}
