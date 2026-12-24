// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * The strongly connected components of a graph (Tarjan), each after the components it has edges to. Two nodes share a
 * component when each reaches the other; the one found last comes first in it. Without recursion, because a graph of objects can be a long chain.
 */
export function strongComponents<T>(nodes: Iterable<T>, edges: (node: T) => Iterable<T>): T[][] {
  const indices = new Map<T, number>();
  const lowLinks = new Map<T, number>();
  const open: T[] = [];
  const isOpen = new Set<T>();
  const components: T[][] = [];
  const path: { node: T; rest: Iterator<T> }[] = [];

  const enter = (node: T): void => {
    indices.set(node, indices.size);
    lowLinks.set(node, indices.get(node)!);
    open.push(node);
    isOpen.add(node);
    path.push({ node, rest: edges(node)[Symbol.iterator]() });
  };
  const lower = (node: T, link: number): void => void lowLinks.set(node, Math.min(lowLinks.get(node)!, link));
  const leave = (node: T): void => {
    path.pop();
    const parent = path.at(-1);
    if (parent) lower(parent.node, lowLinks.get(node)!);
    if (lowLinks.get(node) !== indices.get(node)) return;
    const component = open.splice(open.lastIndexOf(node)).reverse();
    for (const member of component) isOpen.delete(member);
    components.push(component);
  };

  for (const root of nodes) {
    if (indices.has(root)) continue;
    enter(root);
    for (let top = path.at(-1); top; top = path.at(-1)) {
      const next = top.rest.next();
      if (next.done) leave(top.node);
      else if (!indices.has(next.value)) enter(next.value);
      else if (isOpen.has(next.value)) lower(top.node, indices.get(next.value)!);
    }
  }
  return components;
}
