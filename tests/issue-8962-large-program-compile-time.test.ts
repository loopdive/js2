// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8962 — the schedule verifier leaves out the pairs that cannot violate program order, and only those.
import { describe, expect, it } from "vitest";
import { verifyEmissionSchedule } from "../src/ir/analysis/effects.js";
import { abiEntryIndex } from "../src/shared/contracts/abi-entry-index.js";
import type { PreparedIrAbiEntry } from "../src/ir/program/prepared-contracts.js";
import type { IrInstr, IrValueId } from "../src/ir/core/nodes.js";

const write = (): IrInstr => ({ kind: "class.set", result: null }) as unknown as IrInstr;
const noUses = (): readonly IrValueId[] => [];
const notLazy = (count: number) => Array.from({ length: count }, () => false);

describe("#8962 — verifyEmissionSchedule", () => {
  it("finds every pair out of order, also in a schedule no scheduler makes", () => {
    let seed = 7;
    const next = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
    for (let round = 0; round < 200; round++) {
      const schedule = Array.from({ length: 12 }, () => (next(6) === 0 ? Infinity : next(12)));
      const expected = schedule.flatMap((at, i) =>
        schedule.flatMap((later, k) => (k > i && at !== Infinity && later <= at ? [`${i},${k}`] : [])),
      );
      const found = verifyEmissionSchedule(schedule.map(write), schedule, notLazy(12), noUses);
      expect(found.map(({ defIndex, pastIndex }) => `${defIndex},${pastIndex}`)).toEqual(expected);
    }
  });

  it("takes a body of 200,000 writes in order without comparing all pairs", () => {
    const instrs = Array.from({ length: 200_000 }, write);
    expect(
      verifyEmissionSchedule(
        instrs,
        instrs.map((_, i) => i),
        notLazy(instrs.length),
        noUses,
      ),
    ).toEqual([]);
  });
});

describe("#8962 — abiEntryIndex", () => {
  const entry = (id: string, kind: string, structuralReferenceKey?: string) =>
    ({ plan: { id, structuralReferenceKey }, contract: { kind } }) as unknown as PreparedIrAbiEntry;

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

  it("is kept for a frozen list only, as an open one can still change", () => {
    const sealed = Object.freeze([entry("a", "callable", "f")]);
    expect(abiEntryIndex(sealed)).toBe(abiEntryIndex(sealed));
    const open = [entry("a", "callable", "f")];
    expect(abiEntryIndex(open).byId.size).toBe(1);
    open.length = 0;
    expect(abiEntryIndex(open).byId.size).toBe(0);
  });
});
