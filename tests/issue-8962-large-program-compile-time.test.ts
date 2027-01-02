// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8962 — the schedule verifier leaves out the pairs that cannot violate program order, and only those.
import { describe, expect, it } from "vitest";
import { abiEntryIndex, abiOrderKey } from "../src/shared/contracts/abi-entry-index.js";
import type { PreparedIrAbiEntry } from "../src/ir/program/prepared-contracts.js";
import type { IrInstr } from "../src/ir/core/nodes.js";
import { checkForged, NEVER } from "./helpers/forged-schedule.js";

const write = (): IrInstr => ({ kind: "class.set", result: null, resultType: null }) as unknown as IrInstr;

describe("#8962 — verifyEmissionSchedule", () => {
  it("finds every pair out of order, also in a schedule no scheduler makes", () => {
    let seed = 7;
    const next = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
    for (let round = 0; round < 200; round++) {
      const schedule = Array.from({ length: 12 }, () => (next(6) === 0 ? NEVER : next(12)));
      const expected = schedule.flatMap((at, i) =>
        schedule.flatMap((later, k) => (k > i && at !== NEVER && later <= at ? [`${i},${k}`] : [])),
      );
      const found = checkForged(schedule.map(write), schedule);
      expect(found.map(({ defIndex, pastIndex }) => `${defIndex},${pastIndex}`)).toEqual(expected);
    }
  });

  it("takes a body of 200,000 writes in order without comparing all pairs", () => {
    const instrs = Array.from({ length: 200_000 }, write);
    expect(checkForged(instrs, [...instrs.keys()])).toEqual([]);
  });
});

describe("#8962 — abiEntryIndex", () => {
  const entry = (id: string, kind: string, structuralReferenceKey?: string) =>
    ({
      plan: { id, structuralReferenceKey, order: { sourceOrder: 1, declarationOrder: id.charCodeAt(0) } },
      contract: { kind },
    }) as unknown as PreparedIrAbiEntry;

  it("knows the places that the entries take in the order (#11064)", () => {
    const { orders } = abiEntryIndex([entry("a", "global"), entry("c", "callable")]);
    const isTaken = (sourceOrder: number, id: string) =>
      orders.has(abiOrderKey({ sourceOrder, declarationOrder: id.charCodeAt(0) }));
    expect([isTaken(1, "a"), isTaken(1, "b"), isTaken(1, "c"), isTaken(0, "a")]).toEqual([true, false, true, false]);
  });

  it("keeps every callable of a key, so that an ambiguous call is still seen", () => {
    const entries = [
      entry("a", "callable", "f"),
      entry("b", "global", "f"),
      entry("c", "callable", "f"),
      entry("d", "callable"),
    ];
    const { byId, callables } = abiEntryIndex(entries);
    expect(callables.get("f")).toEqual([entries[0], entries[2]]);
    expect(callables.size).toBe(1);
    expect([...byId.values()]).toEqual(entries);
  });

  it("only groups sealed callables when requested and keeps the original view of an open list", () => {
    let reads = 0;
    const source = entry("a", "callable", "f");
    const row = {
      plan: source.plan,
      get contract() {
        reads++;
        return source.contract;
      },
    };
    const sealed = abiEntryIndex(Object.freeze([row]));
    expect(sealed.byId.get(source.plan.id)).toBe(row);
    expect(reads).toBe(0);
    const grouped = sealed.callables;
    expect(grouped.get("f")?.[0]).toBe(row);
    expect(reads).toBe(1);
    expect(sealed.callables).toBe(grouped);
    expect(reads).toBe(1);

    const list = [source];
    const original = abiEntryIndex(list);
    list.pop();
    expect(original.callables.get("f")).toEqual([source]);
    expect(abiEntryIndex(list).callables.size).toBe(0);
  });

  it("is kept for a frozen list only, as an open one can still change", () => {
    const sealed = Object.freeze([entry("a", "callable", "f")]);
    expect(abiEntryIndex(sealed)).toBe(abiEntryIndex(sealed));
    const open = [entry("a", "callable", "f")];
    expect(abiEntryIndex(open).byId.size).toBe(1);
    open.length = 0;
    expect(abiEntryIndex(open).byId.size).toBe(0);
  });
});
