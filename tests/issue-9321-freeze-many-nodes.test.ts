// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { freezePreparedIrRuntimeValue } from "../src/ir/program/data.js";

it("#9321 the in-place freezer freezes every node when there are more than it remembers", () => {
  const shared = { inner: {} };
  const nodes = Array.from({ length: 2 ** 20 + 10 }, () => ({ shared }));
  const value = { nodes, last: { shared } };
  expect(freezePreparedIrRuntimeValue(value)).toBe(value);
  expect([value, nodes, shared, shared.inner, value.last].every(Object.isFrozen)).toBe(true);
  expect(nodes.every(Object.isFrozen)).toBe(true);
});
