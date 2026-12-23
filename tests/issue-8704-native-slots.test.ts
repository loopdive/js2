// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8704 — the slot tests of Node and those of plain JavaScript (thrown probes) give the same answers.
import { types } from "node:util";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

const erased = (value: object): object => Object.setPrototypeOf(value, null) as object;
const collections: [string, () => object][] = [
  ["Map", () => new Map()],
  ["Set", () => new Set()],
  ["WeakMap", () => new WeakMap()],
  ["WeakSet", () => new WeakSet()],
];
const others: [string, () => object][] = [
  ["record", () => ({ a: 1 })],
  ["array", () => [new Map()]],
  ["record tagged as a Map", () => ({ [Symbol.toStringTag]: "Map" })],
  ["object inheriting from a Map", () => Object.create(new Map()) as object],
  ["proxy of a Map", () => new Proxy(new Map(), {})],
  ["proxy of a Date", () => new Proxy(new Date(0), {})],
  [
    "revoked proxy",
    () => {
      const { proxy, revoke } = Proxy.revocable({}, {});
      revoke();
      return proxy;
    },
  ],
];

describe.each([
  ["Node", false],
  ["plain JavaScript", true],
])("#8704: the slot tests of %s", (_host, withoutNode) => {
  const load = () => {
    if (withoutNode) vi.stubGlobal("process", { env: {} });
    return import("../src/shared/contracts/native-slots.js");
  };

  it.each(collections)(
    "find the slot of a %s, also behind an erased prototype or from another realm",
    async (kind, make) => {
      const { hasCollectionSlot, hasDateSlot } = await load();
      for (const value of [make(), erased(make()), runInNewContext(`new ${kind}()`) as object]) {
        expect(hasCollectionSlot(value)).toBe(true);
        expect(hasDateSlot(value)).toBe(false);
      }
    },
  );

  it("throw errors only without Node", async () => {
    const { hasDateSlot } = await load();
    expect(hasDateSlot === types.isDate).toBe(!withoutNode);
  });

  it("are captured at load: replacing the intrinsics later changes no answer", async () => {
    const { hasCollectionSlot, hasDateSlot } = await load();
    const replaced = vi.fn(() => true);
    const spies = [
      ...[Map.prototype, Set.prototype, WeakMap.prototype, WeakSet.prototype].map((owner) =>
        vi.spyOn(owner as Map<unknown, unknown>, "has").mockImplementation(replaced),
      ),
      vi.spyOn(Date.prototype, "getTime").mockImplementation(replaced as never),
      vi.spyOn(Reflect, "apply").mockImplementation(replaced),
    ];
    let answers: boolean[];
    try {
      answers = [hasCollectionSlot({}), hasDateSlot({})];
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(answers).toEqual([false, false]);
  });

  it("find the slot of a Date, also of an invalid one or behind an erased prototype", async () => {
    const { hasCollectionSlot, hasDateSlot } = await load();
    for (const value of [new Date(0), new Date(NaN), erased(new Date(0)), runInNewContext("new Date(0)") as object]) {
      expect(hasDateSlot(value)).toBe(true);
      expect(hasCollectionSlot(value)).toBe(false);
    }
  });

  it.each(others)("find none in a %s", async (_name, make) => {
    const { hasCollectionSlot, hasDateSlot } = await load();
    expect(hasCollectionSlot(make())).toBe(false);
    expect(hasDateSlot(make())).toBe(false);
  });
});
