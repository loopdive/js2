// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Which nodes of a call graph can run themselves again, on their own or by way of others, once a guard is entered. */
import { strongComponents } from "./strong-components.js";

type Graph<Node> = ReadonlyMap<Node, ReadonlySet<Node>>;

export interface GuardedCycles<Node, Guard> {
  readonly recursive: ReadonlySet<Node>;
  /** The guards that lead to those. */
  readonly guards: ReadonlySet<Guard>;
}

/** `guarded`: what each guard runs. A node that `calls` lacks calls nothing. */
export function guardedCycles<Node, Guard>(
  calls: Graph<Node>,
  guarded: ReadonlyMap<Guard, ReadonlySet<Node>>,
): GuardedCycles<Node, Guard> {
  const reached = reachedFrom(
    [...guarded.values()].flatMap((nodes) => [...nodes]),
    calls,
  );
  const isCycle = (group: readonly Node[]) => group.length > 1 || !!calls.get(group[0]!)?.has(group[0]!);
  const recursive = new Set(
    strongComponents(reached, (node) => calls.get(node) ?? [])
      .filter(isCycle)
      .flat(),
  );
  const leading = reachedFrom(recursive, reversed(calls));
  const leads = ([, nodes]: readonly [Guard, ReadonlySet<Node>]) => [...nodes].some((node) => leading.has(node));
  return { recursive, guards: new Set([...guarded].filter(leads).map(([guard]) => guard)) };
}

function reversed<Node>(calls: Graph<Node>): Graph<Node> {
  const callers = new Map<Node, Set<Node>>();
  for (const [node, called] of calls)
    for (const each of called) callers.set(each, (callers.get(each) ?? new Set()).add(node));
  return callers;
}

function reachedFrom<Node>(starts: Iterable<Node>, graph: Graph<Node>): ReadonlySet<Node> {
  const reached = new Set(starts);
  for (const node of reached) for (const next of graph.get(node) ?? []) reached.add(next);
  return reached;
}
