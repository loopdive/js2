// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9288 — the facts about locals live in a map whose forks share what neither has changed.
import { describe, expect, it } from "vitest";
import { ForkingMap } from "../src/backend/wasmgc/program/forking-map.js";
import { Rng } from "./fuzz/generator.js";

type Cell = { readonly n: number };
const least = (left: Cell, right: Cell): Cell => ({ n: Math.min(left.n, right.n) });

describe("#9288 a map that forks for nothing", () => {
  it.each([4, 10])("answers like a Map that is copied, through random writes, forks and joins of %i keys", (used) => {
    const random = new Rng(9288);
    const keys = [0, 1, 31, 32, 33, 1023, 1024, 40_000, 2 ** 25, 2 ** 31 - 1].slice(0, used);
    // A map of small keys and one of large keys have trees of different heights.
    const ways: { map: ForkingMap<Cell>; model: Map<number, Cell> }[] = [{ map: ForkingMap.empty(), model: new Map() }];
    const pick = () => ways[random.int(ways.length)]!;
    for (let step = 0; step < 20_000; step++) {
      const { map, model } = pick();
      const key = keys[random.int(keys.length)]!;
      const action = random.int(10);
      if (action < 5) {
        const cell = { n: random.int(100) };
        map.set(key, cell);
        model.set(key, cell);
      } else if (action < 7) {
        map.delete(key);
        model.delete(key);
      } else if (action === 7) ways[random.int(8)] = { map: map.fork(), model: new Map(model) };
      else if (action === 8) {
        const other = pick();
        const joined = new Map<number, Cell>();
        for (const [at, cell] of model) {
          const right = other.model.get(at);
          if (right) joined.set(at, cell === right ? cell : least(cell, right));
        }
        ways[random.int(8)] = { map: ForkingMap.joined(map, other.map, least), model: joined };
      }
      for (let at = 0; at < ways.length; at++) ways[at] ??= { map: ForkingMap.empty(), model: new Map() };
      for (const way of ways) expect(way.map.get(key)?.n).toBe(way.model.get(key)?.n);
    }
    for (const { map, model } of ways) for (const key of keys) expect(map.get(key)?.n).toBe(model.get(key)?.n);
  });

  it("merges only what the two ways changed", () => {
    const map = ForkingMap.empty<Cell>();
    for (let key = 0; key < 10_000; key++) map.set(key, { n: key });
    const [left, right] = [map.fork(), map.fork()];
    left.set(7, { n: 1 });
    right.set(9_000, { n: 2 });
    let merges = 0;
    const joined = ForkingMap.joined(left, right, (a, b) => {
      merges++;
      return least(a, b);
    });
    expect([merges, joined.get(7), joined.get(9_000), joined.get(8), map.get(7)]).toEqual([
      2,
      { n: 1 },
      { n: 2 },
      { n: 8 },
      { n: 7 },
    ]);
  });
});
