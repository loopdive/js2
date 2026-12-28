// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { CallLimit } from "../src/ir/analysis/object-flow/call-limit.js";

function manyReads(limit: CallLimit): number {
  for (let i = 0; i < 8_000_001; i++) limit.visit();
  return 42;
}

it("discards the entire answer and keeps the existing retry for unknown keys", () => {
  const limit = new CallLimit(100, true);
  expect(
    limit.attempt(() => {
      limit.followKey();
      return manyReads(limit);
    }),
  ).toBeUndefined();
  expect(limit.left).toBe(0);
  expect(limit.endedByKeys).toBe(true);
});

it("leaves unbounded analyses and queries after a successful analysis unrestricted", () => {
  const unlimited = new CallLimit(Infinity, true);
  expect(
    unlimited.attempt(() => {
      unlimited.followKey();
      return manyReads(unlimited);
    }),
  ).toBe(42);
  const finite = new CallLimit(100, false);
  expect(finite.attempt(() => 9)).toBe(9);
  expect(manyReads(finite)).toBe(42);
  expect(finite.left).toBe(100);
});

it("propagates other failures", () => {
  const limit = new CallLimit(1, false);
  const error = new Error("unrelated");
  expect(() =>
    limit.attempt(() => {
      throw error;
    }),
  ).toThrow(error);
});
