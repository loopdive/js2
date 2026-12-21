// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { orderProfiledFields, type FieldOrderProfile } from "../src/backend/wasmgc/program/profiled-field-order.js";
import { emitBinary } from "../src/emit/binary.js";
import { createEmptyModule, type WasmModule } from "../src/ir/types.js";
import type { Instr } from "../src/wasm/model/instructions.js";
import type { StructTypeDef } from "../src/wasm/model/module-records.js";

const i32 = { kind: "i32" } as const;
const eq = { kind: "eqref" } as const;
const empty = { kind: "empty" } as const;
const cell = { kind: "ref_null", typeIdx: 0 } as const;
const layout = 1;
const ref = { kind: "ref", typeIdx: layout } as const;
const global = (index: number): Instr => ({ op: "global.get", index });
const n = (value: number): Instr => ({ op: "i32.const", value });
const record: Instr = { op: "struct.new", typeIdx: layout };
const field = (fieldIdx: number): Instr => ({ op: "struct.get", typeIdx: layout, fieldIdx });
const name = "$ReceiverFields";

function profile(layoutName = name, weights: readonly number[] = [0, 10, 10]): FieldOrderProfile {
  return { schema: "wasmgc-field-order-v1", layouts: [{ name: layoutName, weights }] };
}

function fixture(layoutName = name) {
  const mod = createEmptyModule();
  const def: StructTypeDef = {
    kind: "struct",
    name: layoutName,
    fields: [
      { name: "first", type: eq, mutable: true },
      { name: "owner", type: cell, mutable: true },
      { name: "last", type: eq, mutable: true },
    ],
    superTypeIdx: -1,
    final: true,
  };
  mod.types.push({ kind: "struct", name: "Cell", fields: [] }, def, {
    kind: "func",
    params: [i32],
    results: [i32],
  });
  mod.globals.push(
    { name: "first", type: eq, mutable: false, init: [n(11), { op: "ref.i31" }] },
    { name: "last", type: eq, mutable: false, init: [n(23), { op: "ref.i31" }] },
    { name: "view", type: ref, mutable: false, init: [global(0), { op: "ref.null", typeIdx: 0 }, global(1), record] },
  );
  const read = (index: number): Instr[] => [
    global(2),
    field(index),
    { op: "ref.cast", typeIdx: -20 },
    { op: "i31.get_s" },
    { op: "return" },
  ];
  mod.functions.push({
    name: "run",
    typeIdx: 2,
    exported: true,
    locals: [],
    body: [
      {
        op: "block",
        blockType: empty,
        body: [
          {
            op: "block",
            blockType: empty,
            body: [
              {
                op: "block",
                blockType: empty,
                body: [
                  { op: "local.get", index: 0 },
                  { op: "br_table", targets: [0, 1], defaultDepth: 2 },
                ],
              },
              ...read(0),
            ],
          },
          ...read(2),
        ],
      },
      global(2),
      global(0),
      { op: "struct.set", typeIdx: layout, fieldIdx: 2 },
      global(2),
      field(1),
      { op: "ref.is_null" },
    ],
  });
  mod.exports.push({ name: "run", desc: { kind: "func", index: 0 } });
  return { mod, def };
}

function run(mod: WasmModule): number[] {
  const instance = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitBinary(mod))));
  const get = instance.exports.run as (slot: number) => number;
  return [get(0), get(1), get(2), get(1)];
}

it.each([name, "$ModuleFieldStorage"])("reorders %s and retains logical br_table reads and stores", (layoutName) => {
  const { mod, def } = fixture(layoutName);
  const old = run(mod);
  const after = orderProfiledFields(mod, profile(layoutName));
  expect(after.types[layout]).toMatchObject({ fields: [def.fields[1], def.fields[2], def.fields[0]] });
  expect(after.globals[2]!.init).toEqual([{ op: "ref.null", typeIdx: 0 }, global(1), global(0), record]);
  expect(old).toEqual([11, 23, 1, 11]);
  expect(run(after)).toEqual(old);
});

it("preserves shared, deeply nested buffers", () => {
  const { mod } = fixture();
  let body: Instr[] = [global(2), field(0), { op: "drop" }];
  for (let i = 0; i < 10_000; i++) body = [n(1), { op: "if", blockType: empty, then: body, else: body }];
  mod.functions[0]!.body = body;
  let next = orderProfiledFields(mod, profile()).functions[0]!.body;
  for (let i = 0; i < 10_000; i++) {
    const branch = next[1] as Extract<Instr, { op: "if" }>;
    if (branch.then !== branch.else) throw new Error("Shared arm was split");
    next = branch.then;
  }
  expect(next[1]).toEqual(field(2));
});

it("declines an existing or introduced canonical type collision", () => {
  for (const order of [
    [0, 1, 2],
    [1, 2, 0],
  ]) {
    const { mod, def } = fixture();
    mod.types.push({ ...def, name: "AnotherLayout", fields: order.map((index) => def.fields[index]!) });
    expect(orderProfiledFields(mod, profile())).toBe(mod);
  }
});

it("declines unsupported constructors even when the same allocation instruction is valid elsewhere", () => {
  const { mod } = fixture();
  const fn = mod.functions[0]!;
  fn.body = [
    ...mod.globals[2]!.init,
    { op: "drop" },
    n(12),
    { op: "ref.i31" },
    { op: "ref.null", typeIdx: 0 },
    global(1),
    record,
    { op: "drop" },
    ...fn.body,
  ];
  expect(orderProfiledFields(mod, profile())).toBe(mod);
  expect(run(mod)).toEqual([11, 23, 1, 11]);
});

it("declines mutable seeds and fails closed at a reference boundary", () => {
  const { mod } = fixture();
  mod.globals[0]!.mutable = true;
  expect(orderProfiledFields(mod, profile())).toBe(mod);
  mod.globals[0]!.mutable = false;
  mod.exports.push({ name: "view", desc: { kind: "global", index: 2 } });
  expect(orderProfiledFields(mod, profile())).toBe(mod);
});

it("rejects recursive definitions, extensions, unrelated names and malformed profile rows", () => {
  const { mod, def } = fixture();
  mod.types[layout] = { kind: "rec", types: [def] };
  expect(orderProfiledFields(mod, profile())).toBe(mod);
  mod.types[layout] = def;
  mod.types.push({ ...def, name: "Extension", superTypeIdx: layout, final: true });
  expect(orderProfiledFields(mod, profile())).toBe(mod);
  mod.types.pop();
  expect(orderProfiledFields(mod, profile("$Cell"))).toBe(mod);
  expect(orderProfiledFields(mod, profile(name, [0, Number.NaN, 1]))).toBe(mod);
  expect(orderProfiledFields(mod, profile(name, [0, 1]))).toBe(mod);
  const duplicate = profile();
  expect(orderProfiledFields(mod, { ...duplicate, layouts: [...duplicate.layouts, ...duplicate.layouts] })).toBe(mod);
});
