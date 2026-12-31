// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { irIntrinsicFuncRef } from "../src/ir/core/callable-bindings.js";
import { type IrFunction, type IrValueId, asValueId } from "../src/ir/core/nodes.js";
import { irVal } from "../src/ir/core/types.js";
import { freezePreparedIrValue } from "../src/ir/program/data.js";
import type { PreparedIrProgram } from "../src/ir/program/prepared-contracts.js";
import {
  assertNativeObjectAccessRequirementsCurrent,
  deriveNativeObjectAccessRequirements,
} from "../src/ir/program/native-object-access-requirements.js";
import { preparedValueTypes } from "../src/ir/program/prepared-value-types.js";

const ref = irVal({ kind: "externref" }),
  num = irVal({ kind: "f64" });

function objectOwner(unitId: string) {
  const call = (symbol: string, args: number[], result: number | null) => ({
    kind: "call",
    target: irIntrinsicFuncRef("js.object." + symbol),
    args,
    result,
    resultType: result === null ? null : ref,
  });
  const instrs = [
    call("create-null", [], 0),
    { kind: "string.const", value: "key", result: 1, resultType: { kind: "string" } },
    { kind: "coerce.to_externref", value: 1, result: 2, resultType: ref },
    call("get", [0, 2, 0], 3),
    { kind: "const", value: { kind: "f64", value: 256 }, result: 4, resultType: num },
    call("define-accessor", [0, 2, 6, 6, 4], null),
    call("get", [6, 2, 6], 5),
  ];
  return {
    unitId,
    name: unitId,
    params: [{ value: 6, type: ref }],
    resultTypes: [],
    valueCount: 7,
    blocks: [{ id: 0, instrs, blockArgs: [], blockArgTypes: [], terminator: { kind: "return", values: [] } }],
  };
}

it("pairs the views of each owner and reports all ordinary gaps before the later getter diagnostics", () => {
  const functions = [objectOwner("first"), objectOwner("last")];
  const policy = { backend: "wasmgc", target: "standalone" };
  const program = freezePreparedIrValue({
    schema: "prepared-ir-program-v1",
    sealed: true,
    reconciliation: "complete",
    ir: { functions },
    runtime: [{ ...policy, prepared: { functions, manifest: { policy } } }],
    allocations: { size: 0, entries: [], metadata: [] },
  }) as PreparedIrProgram;
  const pack = deriveNativeObjectAccessRequirements(program, program.runtime[0]!);
  assertNativeObjectAccessRequirementsCurrent(pack);
  expect(pack.uses.map((u) => [u.semanticOccurrence, u.occurrence])).toEqual([
    [0, 7],
    [3, 10],
    [5, 12],
    [6, 13],
    [14, 21],
    [17, 24],
    [19, 26],
    [20, 27],
  ]);
  expect(pack.gaps.map((g) => [g.unitId, g.occurrence])).toEqual([
    ["first", 13],
    ["last", 27],
    ["first", 12],
    ["last", 26],
  ]);
  expect(pack.getters).toEqual([]);
  for (const rows of [pack.uses, pack.getters, pack.gaps]) {
    expect(Object.isFrozen(rows)).toBe(true);
    for (const row of rows) {
      expect(Object.isFrozen(row)).toBe(true);
      expect(Object.getPrototypeOf(row)).toBeNull();
    }
  }
});

function typed(ids: number[], conflict = false) {
  const params = ids.map((value) => ({ value, type: value % 2 === 0 ? ref : num }));
  if (conflict) params.push({ value: 0, type: num });
  return { unitId: "fixture", params, blocks: [] } as unknown as IrFunction;
}
it.each([19, 2 ** 31 - 1])(
  "retains first-insertion order, duplicate type checks and sparse lookups including ID %s",
  (last) => {
    const ids = [last, ...Array.from({ length: 18 }, (_, i) => i), 0];
    const map = preparedValueTypes(typed(ids));
    const expected = new Map(ids.map((id) => [asValueId(id), id % 2 === 0 ? ref : num]));
    expect([...map]).toEqual([...expected]);
    expect([...map.keys()]).toEqual([...expected.keys()]);
    expect([...map.values()]).toEqual([...expected.values()]);
    expect(map.has(asValueId(18))).toBe(false);
    expect(map.get(asValueId(2 ** 32 - 1))).toBeUndefined();
    expect(map.size).toBe(expected.size);
    const seen: IrValueId[] = [];
    map.forEach(function (this: IrValueId[], type, id, self) {
      this.push(id);
      expect(self).toBe(map);
      expect(type).toBe(expected.get(id));
    }, seen);
    expect(seen).toEqual([...expected.keys()]);
    expect(() => preparedValueTypes(typed(ids, true))).toThrow(/conflicting SSA type/);
  },
);
