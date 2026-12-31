// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { createEmptyModule, type StructTypeDef } from "../src/ir/types.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { assertPhysicalModule } from "../src/wasm/physical/validate-module.js";
import { indexPhysicalTypes } from "../src/wasm/physical/type-layout.js";

const root = (): StructTypeDef => ({ kind: "struct", fields: [], name: "root", superTypeIdx: -1 });
const child = (parent: number): StructTypeDef => ({ ...root(), superTypeIdx: parent, final: true });

it("preserves physical coordinates across recursive groups, signatures and self references", () => {
  const module = createEmptyModule();
  const tx = new PhysicalModuleReservations(module);
  for (let i = 0; i < 32; i++) {
    const position = indexPhysicalTypes(module.types).entries.length;
    expect(tx.reserveType("pair" + i, { kind: "rec", types: [root(), child(position)] }).typeIndex).toBe(position);
    const ref = { kind: "ref_null", typeIdx: position } as const;
    expect(tx.internFunctionType([ref], [])).toBe(position + 2);
    expect(tx.internFunctionType([ref], [])).toBe(position + 2);
    const self = tx.reserveSelfReferentialStructType("list" + i, {
      name: "list",
      fields: [{ name: "next", type: { kind: "ref_null", self: true }, mutable: true }],
    });
    expect(self.typeIndex).toBe(position + 3);
    expect(self.object).toMatchObject({ fields: [{ type: { typeIdx: position + 3 } }] });
  }
  tx.freezeReservations();
  expect(tx.seal().types).toBe(128);
});

it("rejects a deferred final parent inside a later group before publishing any of it", () => {
  const module = createEmptyModule();
  const tx = new PhysicalModuleReservations(module);
  tx.reserveType("one", child(5));
  tx.reserveType("two", child(5));
  tx.internFunctionType([], []);
  tx.reserveType("intervening", root());
  const before = structuredClone(module.types);
  expect(() => tx.reserveType("group", { kind: "rec", types: [root(), child(4)] })).toThrow("final parent type 5");
  expect(module.types).toStrictEqual(before);
  expect(tx.state).toBe("failed");
});

it("detects a pending parent filled by interning before the next explicit reservation", () => {
  const module = createEmptyModule();
  const tx = new PhysicalModuleReservations(module);
  tx.reserveType("child", child(1));
  tx.internFunctionType([], []);
  expect(() => tx.reserveType("next", root())).toThrow("final parent type 1");
  expect(module.types).toHaveLength(2);
});

it("checks nested body references at flattened member indices during fill and reads live types after sealing", () => {
  const module = createEmptyModule();
  const tx = new PhysicalModuleReservations(module);
  tx.reserveType("pair", { kind: "rec", types: [root(), child(0)] });
  const fn = tx.reserveFunction("run", "run", { params: [], results: [] });
  expect(fn.object.typeIdx).toBe(2);
  tx.freezeReservations();
  tx.fillFunction(fn, {
    locals: [],
    body: [
      {
        op: "block",
        blockType: { kind: "type", typeIdx: 2 },
        body: [{ op: "struct.new", typeIdx: 1 }, { op: "drop" }],
      },
    ],
  });
  tx.seal();
  expect(() => assertPhysicalModule(module)).not.toThrow();
  module.types[0] = { kind: "rec", types: [root(), { kind: "func", params: [], results: [] }] };
  expect(() => assertPhysicalModule(module)).toThrow("wrong resource kind for struct.new");
});

it("refuses a block signature that names a non-function member during fill", () => {
  const tx = new PhysicalModuleReservations(createEmptyModule());
  tx.reserveType("pair", { kind: "rec", types: [root(), child(0)] });
  const fn = tx.reserveFunction("run", "run", { params: [], results: [] });
  tx.freezeReservations();
  expect(() =>
    tx.fillFunction(fn, {
      locals: [],
      body: [{ op: "block", blockType: { kind: "type", typeIdx: 1 }, body: [] }],
    }),
  ).toThrow("type 1 is not a function signature");
  expect(tx.state).toBe("failed");
});
