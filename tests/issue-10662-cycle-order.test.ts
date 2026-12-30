// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { orderCycle } from "../src/ir/passes/environment-cycle.js";

function graph(...edges: number[][]) {
  const members = edges.map((_, index) => ({ index }));
  const dependencies = new Map(members.map((member, index) => [member, new Set(edges[index].map((i) => members[i]))]));
  return { members, dependencies };
}

it("shares the forward binding, breaking ties in declaration order", () => {
  const { members, dependencies } = graph([1, 2], [0, 1], [0]);
  dependencies.get(members[1])!.add({ index: 99 });
  expect(orderCycle(members, dependencies).map((m) => m.index)).toEqual([1, 2, 0]);
});

it("keeps the original order when sharing a cell would add forward edges", () => {
  const { members, dependencies } = graph([2, 3], [0], [0, 1], [0]);
  expect(orderCycle(members, dependencies)).toBe(members);
});

it("keeps an equally good order and bounds work on a large component", () => {
  for (const n of [2, 513]) {
    const { members, dependencies } = graph(
      Array.from({ length: n - 1 }, (_, i) => i + 1),
      ...Array.from({ length: n - 1 }, () => [0]),
    );
    expect(orderCycle(members, dependencies)).toBe(members);
  }
  const { members, dependencies } = graph([1, 2], [0, 2], [0, 1]);
  expect(orderCycle(members, dependencies)).toBe(members);
});
