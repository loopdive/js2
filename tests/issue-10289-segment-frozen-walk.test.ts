// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it, vi } from "vitest";
import { firstMutablePart } from "../src/shared/contracts/settled-verdict.js";

it("remembers cycles and shared nodes across several visited sets without losing the first error", () => {
  const root: Record<string, unknown> = {};
  const shared = Object.freeze({});
  const live = {};
  const one = Object.freeze({});
  const tail = Object.freeze({ root, shared, one, live });
  Object.assign(root, { shared, one, two: Object.freeze({}), tail });
  Object.freeze(root);
  const visits: object[] = [];
  const check = () =>
    firstMutablePart(
      root,
      (item) => {
        visits.push(item);
        return undefined;
      },
      () => false,
      2,
    );

  // Mirror the engine limit at a tiny scale so ignoring the segment size fails.
  class SmallSet extends Set<object> {
    override add(value: object) {
      if (this.size === 2) throw new RangeError("test Set capacity exceeded");
      return super.add(value);
    }
  }
  let failure: string | undefined;
  vi.stubGlobal("Set", SmallSet);
  try {
    failure = check();
  } finally {
    vi.unstubAllGlobals();
  }
  expect(failure).toBe(".tail.live");
  expect(visits).toHaveLength(6);
  expect(new Set(visits).size).toBe(6);
  visits.length = 0;
  Object.freeze(live);
  expect(check()).toBeUndefined();
  expect(visits).toHaveLength(6);
});

it("keeps the first mutable collection path without invoking an accessor after rollover", () => {
  const collection = {};
  const member = Object.freeze({
    get unsafe() {
      throw new Error("must not execute");
    },
  });
  const members = [Object.freeze({}), member, {}];
  expect(
    firstMutablePart(
      collection,
      (value) => (value === collection ? members : undefined),
      () => false,
      1,
    ),
  ).toBe("[member 1].unsafe");
});
