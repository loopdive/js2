// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11093: the states of a walk over slots share what none of them has written. */
import { describe, expect, it } from "vitest";
import { computeSlotSsa } from "../src/ir/analysis/slot-ssa.js";
import { SlotState } from "../src/ir/analysis/slot-state.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irVal, type IrValueId } from "../src/ir/nodes.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("11093-slot-state");
const F64 = irVal({ kind: "f64" });
const I32 = irVal({ kind: "i32" });
const SLOTS = 200;
const valuesOf = (state: SlotState<string>) => Array.from({ length: SLOTS }, (_, slot) => state.at(slot)).join("");

describe("#11093 the state of the slots", () => {
  it("a copy and its original do not see what the other one writes", () => {
    const original = SlotState.filled(SLOTS, "-");
    original.set(3, "a");
    const before = valuesOf(original);
    const copy = original.fork();
    copy.set(3, "b");
    copy.set(199, "b");
    expect(valuesOf(original)).toBe(before);
    const ofCopy = valuesOf(copy);
    original.set(3, "c");
    original.set(150, "c");
    expect(valuesOf(copy)).toBe(ofCopy);
  });

  it("joins the slots that differ, in the order of the ways, and leaves the ways as they are", () => {
    const ways = ["a", "b", "a"].map((name) => {
      const way = SlotState.filled(SLOTS, "-");
      way.set(70, name);
      return way;
    });
    const asked: string[] = [];
    const joined = ways[0]!.joined(ways.slice(1), (values) => {
      asked.push(values.join(""));
      return "x";
    });
    expect(asked).toEqual(["aba"]);
    expect([joined.at(70), joined.at(71), ways[0]!.at(70)]).toEqual(["x", "-", "a"]);
    ways[0]!.set(71, "later");
    expect(joined.at(71)).toBe("-");
  });

  it("a function with 20,000 slots and 20,000 branches takes seconds", () => {
    const count = 20_000;
    const b = new IrFunctionBuilder(identities.next("many"), [F64]);
    const x = b.addParam("x", F64);
    b.openBlock();
    const slots = Array.from({ length: count }, (_, index) => b.declareSlot(`s${index}`, { kind: "f64" }));
    const cond = b.emitBinary("f64.lt", x, x, I32);
    const reads: IrValueId[] = [];
    for (const slot of slots) {
      const then = b.collectBodyInstrs(() => b.emitSlotWrite(slot, x));
      b.emitIfStmt({ cond, then, else: [] });
      reads.push(b.emitSlotRead(slot));
    }
    b.terminate({ kind: "return", values: [reads.at(-1)!] });
    const fn = b.finish();
    const start = performance.now();
    const { reaching } = computeSlotSsa(fn)!;
    // With a copy of all slots for each branch it took 14 s.
    expect(performance.now() - start).toBeLessThan(5_000);
    expect(reads.map((read) => reaching.get(read)!.kind)).toEqual(reads.map(() => "merge"));
  }, 60_000);
});
