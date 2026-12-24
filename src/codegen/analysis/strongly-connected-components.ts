// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { strongComponents } from "../../shared/contracts/strong-components.js";

export interface DirectedGraphCondensation<T> {
  /** Strongly-connected components in Tarjan completion order. */
  components: T[][];
  /** Component index for every root and transitively reachable node. */
  componentByNode: Map<T, number>;
  /** Deduplicated edges between distinct components. */
  successorsByComponent: Set<number>[];
  /** Reverse of `successorsByComponent`. */
  predecessorsByComponent: Set<number>[];
}

/**
 * Collapse a directed graph into strongly-connected components without using
 * the JavaScript call stack. Adjacency is snapshotted once per reached node so
 * both the SCC walk and the condensed edges observe the same immutable graph.
 */
export function condenseDirectedGraph<T>(
  roots: Iterable<T>,
  successorsOf: (node: T) => Iterable<T>,
): DirectedGraphCondensation<T> {
  const adjacencyByNode = new Map<T, readonly T[]>();
  const components = strongComponents(roots, (node) => {
    const successors = [...successorsOf(node)];
    adjacencyByNode.set(node, successors);
    return successors;
  });

  const componentByNode = new Map<T, number>();
  for (let componentIdx = 0; componentIdx < components.length; componentIdx++) {
    for (const node of components[componentIdx]!) componentByNode.set(node, componentIdx);
  }

  const successorsByComponent = components.map(() => new Set<number>());
  const predecessorsByComponent = components.map(() => new Set<number>());
  for (const [node, successors] of adjacencyByNode) {
    const from = componentByNode.get(node)!;
    for (const successor of successors) {
      const to = componentByNode.get(successor)!;
      if (from === to || successorsByComponent[from]!.has(to)) continue;
      successorsByComponent[from]!.add(to);
      predecessorsByComponent[to]!.add(from);
    }
  }

  return { components, componentByNode, successorsByComponent, predecessorsByComponent };
}
