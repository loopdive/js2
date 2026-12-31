// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { liveDataKeys } from "../src/backend/wasmgc/program/live-data-keys.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { COMPARABLE_OBJECT } from "../src/wasm/model/neutral-instructions.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import type { Packed } from "../src/wasm/physical/packed-code.js";
import { declines, emitGc, type NeutralModule, neutralModule, onColumns } from "./helpers/neutral-programs.js";

const i32 = { kind: "i32" } as const;
const eq = { kind: "eqref" } as const;
const any = { kind: "anyref" } as const;
const entry = 0,
  string = 1;
const liveKeys = (mod: Packed<NeutralModule>) => liveDataKeys(mod, entry, string);
const n = (value: number): PlainInstr => ({ op: "i32.const", value });
const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const nil: NeutralInstr = { op: "object.null", type: COMPARABLE_OBJECT };
const load = (fieldIdx: number): NeutralInstr => ({ op: "record.get", type: entry, field: fieldIdx });
const make: NeutralInstr = { op: "record.new", type: entry };
const newKey: NeutralInstr[] = [n(12), { op: "record.new", type: string }];

function fixture(order: "key" | "flags" = "key", proof: "none" | "cast" | "overwritten" = "none") {
  const m = neutralModule();
  m.types.push(
    {
      kind: "struct",
      name: "$PropEntry",
      fields: [eq, any, i32, i32, any, any].map((type, i) => ({ type, mutable: i !== 0, name: "field" + i })),
    },
    { kind: "struct", name: "Key", fields: [{ type: i32, mutable: false, name: "hash" }] },
    { kind: "func", params: [i32, i32, i32], results: [i32] },
  );
  m.globals.push({
    name: "unresolved",
    type: { kind: "ref", typeIdx: entry },
    mutable: false,
    init: [nil, nil, n(136), n(0), nil, nil, make],
  });
  const byKey: NeutralInstr[] = [
    get(3),
    { op: "object.non_null" },
    load(0),
    get(4),
    { op: "object.as", type: COMPARABLE_OBJECT },
    { op: "object.same" },
    { op: "i32.eqz" },
    { op: "br_if", depth: 0 },
  ];
  const byFlags: NeutralInstr[] = [get(3), load(2), n(136), { op: "i32.and" }, { op: "br_if", depth: 0 }];
  const probe = (bit: number): NeutralInstr => ({
    op: "block",
    blockType: { kind: "empty" },
    body: [
      ...(proof === "overwritten" ? [...newKey, set(4)] : []),
      ...(proof === "none"
        ? []
        : [get(4), { op: "object.as", type: string } as NeutralInstr, { op: "drop" } as NeutralInstr]),
      ...(proof === "overwritten" ? [nil, set(4)] : []),
      ...(order === "key" ? [...byKey, ...byFlags] : [...byFlags, ...byKey]),
      get(5),
      n(bit),
      { op: "i32.or" },
      set(5),
    ],
  });
  // Equal hash, distinct identities. Null is a legal payload and an invalid lookup key.
  const body: NeutralInstr[] = [
    ...newKey,
    set(4),
    get(4),
    nil,
    get(0),
    n(0),
    nil,
    nil,
    make,
    set(3),
    get(2),
    n(1),
    { op: "i32.eq" },
    { op: "if", blockType: { kind: "empty" }, then: [...newKey, set(4)] },
    get(2),
    n(2),
    { op: "i32.eq" },
    { op: "if", blockType: { kind: "empty" }, then: [nil, set(4)] },
    get(2),
    n(3),
    { op: "i32.eq" },
    { op: "if", blockType: { kind: "empty" }, then: [{ op: "global.get", index: 0 }, set(3)] },
  ];
  body.push(probe(1), get(3), get(1), { op: "record.set", type: entry, field: 2 }, probe(2), get(5));
  m.functions.push({
    name: "probe",
    typeIdx: 2,
    exported: true,
    body,
    locals: [
      { name: "cell", type: { kind: "ref_null", typeIdx: entry } },
      { name: "query", type: eq },
      { name: "bits", type: i32 },
    ],
  });
  m.exports.push({ name: "probe", desc: { kind: "func", index: 0 } });
  return m;
}

function instantiate(m: ReturnType<typeof fixture>) {
  return new WebAssembly.Instance(new WebAssembly.Module(emitGc(m))).exports.probe as (
    before: number,
    after: number,
    key: number,
  ) => number;
}

it.each(["key", "flags"] as const)("preserves all descriptor transitions with %s checked first", (order) => {
  const before = fixture(order, order === "flags" ? "cast" : "none");
  const after = onColumns(liveKeys, before);
  const fields: number[] = [];
  walkInstructionDag(after.functions[0]!.body, (op) => {
    if (op.op === "record.get" && op.type === entry) fields.push(op.field);
  });
  expect(fields).toEqual([6, 6]);
  const original = instantiate(before),
    projected = instantiate(after);
  for (let a = 0; a < 256; a++)
    for (let b = 0; b < 256; b++) {
      const expected = (a & 136 ? 0 : 1) | (b & 136 ? 0 : 2);
      for (const run of [original, projected]) {
        if (run(a, b, 0) !== expected || run(a, b, 1) !== 0) throw new Error("descriptor transition " + a + " -> " + b);
      }
    }
  expect(projected(0, 0, 3)).toBe(0);
  for (const run of [original, projected]) expect(() => run(136, 136, 2)).toThrow(WebAssembly.RuntimeError);
});

it("never speculates a trapping key cast past a flags miss or an overwritten proof", () => {
  for (const proof of ["none", "overwritten"] as const) {
    const m = fixture("flags", proof);
    expect(declines(liveKeys, m)).toBe(true);
    expect(instantiate(m)(136, 136, proof === "none" ? 2 : 0)).toBe(0);
  }
});

it("declines an alias, an unsupported initializer or distinct miss targets", () => {
  const alias = fixture();
  alias.types.push(alias.types[0]!);
  const unknown = fixture();
  unknown.globals[0]!.init[2] = n(0);
  const exposed = fixture();
  exposed.tags.push({ name: "thrown", typeIdx: exposed.types.push({ kind: "func", params: [eq], results: [] }) - 1 });
  exposed.exports.push({ name: "thrown", desc: { kind: "tag", index: 0 } });
  const collision = fixture();
  const original = collision.types[entry]!;
  if (original.kind !== "struct") throw new Error("expected property entry");
  collision.types.push({
    ...original,
    name: "Other",
    fields: [...original.fields, { name: "other", type: eq, mutable: true }],
  });
  const depth = fixture();
  const body = depth.functions[0]!.body;
  // Both rejection targets are empty blocks and leave the function result intact.
  depth.functions[0]!.body = [{ op: "block", blockType: { kind: "empty" }, body: body.slice(0, -1) }, get(5)];
  for (const probe of body) {
    if (probe.op !== "block") continue;
    const branch = probe.body.find((op, i) => op.op === "br_if" && probe.body[i - 1]?.op === "i32.and");
    if (branch?.op !== "br_if") throw new Error("expected flags guard");
    branch.depth = 1;
  }
  for (const m of [alias, unknown, exposed, collision, depth]) {
    expect(instantiate(m)(0, 136, 0)).toBe(1);
    expect(declines(liveKeys, m)).toBe(true);
  }
});

it("keeps a nullable identity comparison and guards reading different cells intact", () => {
  const nullable = fixture();
  const other = fixture();
  for (const probe of nullable.functions[0]!.body) {
    if (probe.op === "block") probe.body = probe.body.filter((op) => op.op !== "object.as");
  }
  for (const probe of other.functions[0]!.body) {
    if (probe.op !== "block") continue;
    const i = probe.body.findIndex((op) => op.op === "record.get" && op.field === 2);
    probe.body[i - 1] = { op: "global.get", index: 0 };
  }
  expect(instantiate(nullable)(136, 136, 2)).toBe(0);
  expect(instantiate(other)(0, 0, 0)).toBe(0);
  expect(declines(liveKeys, nullable)).toBe(true);
  expect(declines(liveKeys, other)).toBe(true);
});
