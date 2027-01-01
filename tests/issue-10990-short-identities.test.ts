// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { DeclaredTypes } from "../src/backend/linear/declared-types.js";
import { Layouts } from "../src/backend/linear/record-layout.js";
import { OPTIONAL_OBJECT_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import type { StructTypeDef } from "../src/wasm/model/module-records.js";
import { NO_OBJECT, type NeutralInstr as Op } from "../src/wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { BACKENDS, constant, I32, INPUT, lower, nullable, reserveBodies, run } from "./helpers/neutral-programs.js";

const hash = { name: OPTIONAL_OBJECT_FIELD.identityHash, type: { kind: "eqref" }, mutable: true } as const;
const peer = { ...hash, name: "peer" };
const owner: StructTypeDef = {
  kind: "struct",
  name: "Owner",
  role: "js-object",
  superTypeIdx: -1,
  final: false,
  fields: [peer, hash],
};
const child: StructTypeDef = {
  kind: "struct",
  name: "Child",
  superTypeIdx: 0,
  fields: [...owner.fields, { name: "marker", type: I32, mutable: true }],
};

it("narrows only the inherited private identity and traces only the peer", () => {
  const layouts = new Layouts(new DeclaredTypes([owner, child], true, 0));
  expect(layouts.record(1).fields).toEqual([
    { storage: "i64", offset: 0 },
    { storage: "i31", offset: 8 },
    { storage: "i32", offset: 12 },
  ]);
  expect(layouts.references(1).map(({ at }) => at.offset)).toEqual([0]);
  const open = new Layouts(new DeclaredTypes([owner, child], false, 0));
  expect(open.record(1).fields[1]!.storage).toBe("i64");
  expect(open.record(1).fields[2]!.offset).toBe(16);
  expect(open.references(1)).toHaveLength(2);
});

it("keeps lookalike fields wide outside the mutable js-object eqref contract", () => {
  const types = new DeclaredTypes(
    [
      { ...owner, role: "object" },
      { ...owner, fields: [peer, { ...hash, mutable: false }] },
      { ...owner, fields: [peer, { ...hash, type: { kind: "anyref" } }] },
    ],
    true,
    0,
  );
  const layouts = new Layouts(types);
  for (const index of [0, 1, 2]) expect(layouts.record(index).fields[1]!.storage).toBe("i64");
});

it("keeps both references wide when canonical aliases disagree on the identity slot", () => {
  const types = new DeclaredTypes([owner, { ...owner, name: "Alias", fields: [hash, peer] }], true, 0);
  expect(types.range(0)).toEqual(types.range(1));
  const layouts = new Layouts(types);
  for (const index of [0, 1]) expect(layouts.record(index).fields.map((f) => f.storage)).toEqual(["i64", "i64"]);
});

it("rejects ambiguous field names and respects an empty intersection in either alias order", () => {
  const ordinary = { ...owner, fields: [peer, peer] };
  const duplicate = { ...owner, fields: [hash, hash] };
  for (const types of [[duplicate], [ordinary, owner, owner], [owner, ordinary, owner]]) {
    const layout = new Layouts(new DeclaredTypes(types, true, 0));
    for (const index of types.keys()) expect(layout.references(index)).toHaveLength(2);
  }
});

it("rejects an inherited identity with an incompatible carrier", () => {
  const other = { ...child, fields: [peer, { ...hash, type: nullable(0) }] };
  expect(() => new Layouts(new DeclaredTypes([owner, other], true, 0)).record(1)).toThrow(/i31/i);
});

function program(bad?: "static" | "new" | "set") {
  return (tx: PhysicalModuleReservations) => {
    const type = tx.reserveType("owner", owner).typeIndex;
    const sub = tx.reserveType("child", child).typeIndex;
    const held = tx.reserveGlobal("held", "held", nullable(sub), false);
    const global: Op = { op: "global.get", index: 0 };
    const nil: Op = { op: "object.null", type: NO_OBJECT };
    const get: Op = { op: "record.get", type, field: 1 };
    const set: Op = { op: "record.set", type: sub, field: 1 };
    const boxed: Op[] = [INPUT, { op: "integer.box" }];
    const same: Op[] = [get, ...boxed, { op: "object.same" }];
    const fill = reserveBodies(tx, {
      same: [global, ...same],
      copy: [nil, global, get, { op: "record.new", type }, ...same],
      missing: [{ op: "object.null", type: sub }, ...boxed, set, INPUT],
      fresh: [nil, ...(bad === "new" ? [global] : boxed), { op: "record.new", type }, ...same],
      update: [global, ...(bad === "set" ? [global] : boxed), set, global, ...same],
      clear: [global, nil, set, global, get, { op: "object.is_null" }],
      marker: [global, { op: "record.get", type: sub, field: 2 }],
    });
    tx.freezeReservations();
    const initial: Op[] =
      bad === "static" ? [nil, nil, { op: "record.new", type }] : [constant(-1), { op: "integer.box" }];
    tx.fillGlobal(held, [nil, ...initial, constant(-1), { op: "record.new", type: sub }]);
    fill();
  };
}

it.each(BACKENDS)("preserves the full boxed identity, null and the adjacent word on %s", (backend) => {
  const api = run(backend, program());
  expect(() => api.missing!(1)).toThrow(WebAssembly.RuntimeError);
  expect(api.same!(-1)).toBe(1);
  for (const value of [0, -1, 0x40000000, 0x3fffffff]) {
    expect(api.fresh!(value)).toBe(1);
    expect(api.update!(value)).toBe(1);
    expect(api.copy!(value)).toBe(1);
    expect(api.clear!(0)).toBe(1);
    expect(api.same!(0)).toBe(0);
    expect(api.marker!(0)).toBe(-1);
  }
});

it.each(["static", "new", "set"] as const)("rejects an object in a private identity slot during %s", (bad) => {
  expect(() => lower("linear", program(bad))).toThrow(/i31/i);
});
