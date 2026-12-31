// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A binding needs one cell if any earlier sibling captures it. Prefer
 * allocations that introduce the fewest new cells. Once a cell is needed,
 * all later consumers can share it until the binding is initialized. */
export function orderCycle<T extends object>(group: T[], dependencies: ReadonlyMap<T, ReadonlySet<T>>): T[] {
  // Bound the quadratic choice of the next allocation. A pair always
  // has exactly one back edge, whichever member is first.
  if (group.length < 3 || group.length > 512) return group;
  const before = score(group);
  if (before.cells <= 1) return group;
  const holders = new Map(group.map((m) => [m, [] as T[]]));
  const cost = new Map<T, number>();
  for (const holder of group) {
    let n = 0;
    for (const source of dependencies.get(holder) ?? []) {
      const users = holders.get(source);
      if (!users || source === holder) continue;
      users.push(holder);
      n++;
    }
    cost.set(holder, n);
  }
  // Each dependency reduces its users' cost just once, whether the
  // function itself or a cell for it became available first.
  const available = (source: T) => {
    for (const user of holders.get(source) ?? []) if (cost.has(user)) cost.set(user, cost.get(user)! - 1);
    holders.delete(source);
  };
  const ordered: T[] = [];
  while (cost.size) {
    let best: T | undefined;
    let lowest = Infinity;
    for (const [member, n] of cost) {
      if (n < lowest) {
        best = member;
        lowest = n;
      }
      if (n === 0) break;
    }
    const next = best!;
    cost.delete(next);
    ordered.push(next);
    available(next);
    for (const source of dependencies.get(next) ?? []) available(source);
  }
  function score(sequence: readonly T[]) {
    const pending = new Set(sequence);
    const cells = new Set<T>();
    let edges = 0;
    for (const member of sequence) {
      pending.delete(member);
      for (const source of dependencies.get(member) ?? [])
        if (pending.has(source)) {
          cells.add(source);
          edges++;
        }
    }
    return { cells: cells.size, edges };
  }
  const after = score(ordered);
  return after.cells < before.cells && after.edges <= before.edges ? ordered : group;
}
