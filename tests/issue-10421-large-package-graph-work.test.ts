// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { createIrBindingId } from "../src/ir/identity-values.js";
import { firstAppendedBy } from "../src/ir/prepared-program/appended.js";
import { prepareIrProgramAbiEntries } from "../src/ir/prepared-program/program-abi-contracts.js";
import { sourcePacket, startupFiles } from "./helpers/typed-program-fixtures.js";

describe("indexing emitted functions and declared bindings", () => {
  it("visits a growing list once, including additions after misses and duplicate IDs", () => {
    const rows = [{ id: "first" }, { id: "lifted" }];
    let visits = 0;
    const find = firstAppendedBy(rows, (row) => {
      visits++;
      return row.id;
    });
    expect(find("first")).toBe(rows[0]);
    expect(visits).toBe(1);
    expect(find("later")).toBeUndefined();
    rows.push({ id: "first" }, { id: "later" });
    expect(find("later")).toBe(rows[3]);
    expect(find("lifted")).toBe(rows[1]);
    expect(find("first")).toBe(rows[0]);
    for (let i = 0; i < 2048; i++) {
      const row = { id: String(i) };
      rows.push(row);
      if (find("missing") || find(row.id) !== row) throw new Error(row.id);
    }
    expect(visits).toBe(rows.length);
  });

  it("retains the order and identity of lifted functions", () => {
    const { source } = sourcePacket({
      "./entry.ts":
        "export function first(i:number): number {function second(j:number): number {return j+1}return second(i)} export function third():number{return 3;}",
    });
    expect(source.ir.functions.map((fn) => fn.unitId)).toEqual(source.inventory.allUnits.map((unit) => unit.id));
    expect(source.ir.functions).toHaveLength(3);
  });

  it("resolves chains through earlier aliases without scanning the prefix for each target", () => {
    const { source } = sourcePacket();
    const alias = source.callables.find((binding) => binding.kind === "import-alias")!;
    let reads = 0;
    let previous = alias.canonicalBindingId;
    const chain = Array.from({ length: 128 }, (_, ordinal) => {
      const target = previous;
      const bindingId = createIrBindingId({ domain: "callable", ownerId: alias.sourceId, role: "alias", ordinal });
      previous = bindingId;
      return {
        ...alias,
        bindingId,
        bindingOrdinal: ordinal,
        targetBindingId: target,
        get canonicalBindingId() {
          reads++;
          return target;
        },
      };
    });
    const input = { ...source, callables: chain };
    const entries = prepareIrProgramAbiEntries(input);
    const target = entries.find((entry) => entry.plan.id === alias.canonicalBindingId)!;
    expect(target.contract.kind).toBe("callable");
    expect(entries.find((entry) => entry.plan.id === previous)?.contract).toBe(target.contract);
    expect(reads).toBeLessThanOrEqual(2 * chain.length);
    expect(() => prepareIrProgramAbiEntries({ ...input, callables: [...chain].reverse() })).toThrow(
      /no declared body contract/,
    );
  });

  it("rejects aliases to globals even when a binding with that ID exists", () => {
    const { source } = sourcePacket(startupFiles);
    const global = prepareIrProgramAbiEntries(source).find((entry) => entry.contract.kind === "global")!;
    const alias = sourcePacket().source.callables.find((binding) => binding.kind === "import-alias")!;
    expect(() =>
      prepareIrProgramAbiEntries({ ...source, callables: [{ ...alias, canonicalBindingId: global.plan.id }] }),
    ).toThrow(/no declared body contract/);
  });
});
