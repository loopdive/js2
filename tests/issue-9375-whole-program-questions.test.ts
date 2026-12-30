// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { leastFixpoint } from "../src/ir/analysis/least-fixpoint.js";
import { irUnitFuncRef } from "../src/ir/callable-bindings.js";
import { asValueId, directUses, forEachDirectUse, type IrInstr } from "../src/ir/core/nodes.js";
import { containsDynamic, irVal } from "../src/ir/core/types.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

describe("whole-program questions", () => {
  it("wakes all callers once when two shared dependencies settle together", () => {
    const attempts = new Map<number, number>();
    const callers = [1, 2, 3, 4];
    const ask: (key: number) => boolean = leastFixpoint((key: number) => {
      attempts.set(key, 1 + (attempts.get(key) ?? 0));
      if (key === 0) return callers.map(ask).every(Boolean);
      if (key > 4) return true;
      const left = ask(5);
      const right = ask(6);
      return left && right && ask(5);
    });
    expect(ask(0)).toBe(true);
    expect(callers.map(ask)).toEqual([true, true, true, true]);
    expect([...attempts.values()]).toEqual([2, 2, 2, 2, 2, 1, 1]);
  });

  it("drops unfinished questions after an exception while keeping proven answers", () => {
    let fail = true;
    let proofs = 0;
    const ask: (key: number | undefined) => boolean = leastFixpoint((key: number | undefined) => {
      if (key === undefined) return [ask(1), ask(2), ask(3)].every(Boolean);
      if (key === 1) proofs++;
      if (key === 2 && fail) throw new Error("interrupted");
      return true;
    });
    expect(() => ask(undefined)).toThrow("interrupted");
    fail = false;
    expect(ask(undefined)).toBe(true);
    expect(proofs).toBe(1);
  });

  it("visits every argument in order including zero and repeated values", () => {
    const identities = createTestIrFunctionIdentityFactory("issue-9375");
    const call: IrInstr = {
      kind: "call",
      target: irUnitFuncRef(identities.next("called")),
      args: [3, 0, 3, 1].map(asValueId),
      result: asValueId(4),
      resultType: irVal({ kind: "f64" }),
    };
    const uses: number[] = [];
    forEachDirectUse(call, (id) => uses.push(id));
    expect(uses).toEqual([3, 0, 3, 1]);
    expect(directUses(call)).toEqual(uses);
  });

  it("only follows own enumerable values when searching cyclic type records", () => {
    const dynamic = { kind: "dynamic" };
    const row = Object.create({ inherited: dynamic }) as Record<string, unknown>;
    Object.defineProperty(row, "hidden", { value: dynamic });
    row.self = row;
    expect(containsDynamic(row)).toBe(false);
    row.types = [row, dynamic];
    expect(containsDynamic(row)).toBe(true);
  });
});
