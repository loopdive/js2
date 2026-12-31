// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { createEmptyModule } from "../src/ir/types.js";
import { neutralProgram } from "../src/wasm/physical/neutral-program.js";
import { reserveOwnDataRow, startupProjection } from "../src/backend/wasmgc/startup/own-data-rows.js";
import { LiveHeap } from "../src/backend/linear/live-heap.js";
import { DeclaredTypes } from "../src/backend/linear/declared-types.js";
import { Layouts, HEADER_TYPE, HEADER_COUNT } from "../src/backend/linear/record-layout.js";
import { jsValue } from "../src/shared/contracts/quickjs-layout.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as bits } from "../src/runtime/wasmgc/values/ordinary-object-descriptor-common.js";

function fixture(closed: boolean, flags = 0, alias = false) {
  const mod = neutralProgram(createEmptyModule());
  const any = { kind: "anyref" } as const;
  const word = { kind: "i32" } as const;
  mod.types.push(
    {
      kind: "struct",
      name: "Entry",
      fields: [any, any, word].map((type, i) => ({
        name: "f" + i,
        type,
        mutable: true,
      })),
    },
    {
      kind: "array",
      name: "Properties",
      element: { kind: "ref_null", typeIdx: 0 },
      mutable: true,
    },
    {
      kind: "struct",
      name: "Owner",
      role: "js-object",
      final: false,
      fields: [
        { name: "proto", type: any, mutable: true },
        {
          name: "props",
          type: { kind: "ref_null", typeIdx: 1 },
          mutable: true,
        },
      ],
    },
    { kind: "func", params: [any], results: [] },
    {
      kind: "struct",
      name: "Key",
      fields: [{ name: "k", type: word, mutable: false }],
    },
  );
  mod.functions.push({
    name: "hook",
    typeIdx: 3,
    body: [],
    locals: [],
    exported: false,
  });
  mod.globals.push({
    name: "key",
    type: { kind: "ref", typeIdx: 4 },
    mutable: false,
    init: [
      { op: "i32.const", value: 0 },
      { op: "record.new", type: 4 },
    ],
  });
  const row = reserveOwnDataRow(mod, 2, 0, [0], {
    target: 0,
    owners: new Map(),
  })!;
  expect(row.retired).toBe(2);
  const types = new DeclaredTypes(mod.types, closed, 0);
  const layouts = new Layouts(types);
  const memory = new ArrayBuffer(512);
  const m = new DataView(memory);
  const header = (address: number, type: number) => {
    m.setInt32(address + HEADER_TYPE.offset, types.range(type).first, true);
    m.setInt32(address + HEADER_COUNT.offset, 1, true);
  };
  const key = 40,
    owner = 128,
    table = 176,
    entry = 208,
    second = 264;
  header(key, 4);
  header(owner, 2);
  header(table, 1);
  header(entry, 0);
  header(second, 2);
  const ownerField = layouts.record(2).fields[1]!.offset;
  m.setInt32(owner + ownerField, table, true);
  m.setInt32(second + ownerField, table, true);
  m.setInt32(table, entry, true);
  m.setBigInt64(owner, jsValue(types.tags(2).first, owner), true);
  m.setBigInt64(second, types.encoding.nil, true);
  m.setBigInt64(entry, jsValue(types.tags(4).first, key), true);
  m.setBigInt64(entry + 8, jsValue(types.tags(2).first, owner), true);
  m.setInt32(entry + 16, flags, true);
  const trace = (heap: LiveHeap, limit = 512) => {
    const boxed = heap.value(any, jsValue(types.tags(2).first, owner));
    const ptr = Number(heap.value({ kind: "ref", typeIdx: 2 }, owner));
    if (alias) heap.value({ kind: "ref", typeIdx: 2 }, second);
    const image = heap.image(limit);
    return { image, ptr, boxed };
  };
  const bounds = { start: 32, textEnd: 32, end: 48 };
  const heap = new LiveHeap(types, layouts, memory, bounds);
  const original = trace(heap);
  const project = startupProjection(mod)!;
  const coincident = jsValue(0, key);
  expect(heap.project(project, () => heap.referenceAddress(coincident)).size).toBe(0);
  const changes = heap.project(project, () => heap.referenceAddress(jsValue(types.tags(4).first, key)));
  const replay = (limit?: number) => trace(new LiveHeap(types, layouts, memory, bounds, changes), limit);
  return { types, layouts, ownerField, row, changes, original, replay };
}

it.each([true, false])("retags every alias and keeps the original descriptor, private encoding %s", (closed) => {
  const { types, layouts, ownerField, row, changes, replay } = fixture(closed);
  expect(changes.size).toBe(1);
  const { image, ptr, boxed } = replay();
  const view = new DataView(image!.buffer);
  expect(view.getInt32(ptr + HEADER_TYPE.offset, true)).toBe(types.range(row.type).first);
  expect(boxed).toBe(jsValue(types.tags(row.type).first, ptr));
  expect(view.getBigInt64(ptr, true)).toBe(boxed);
  const table = view.getInt32(ptr + ownerField, true);
  const descriptor = view.getInt32(table, true);
  const fields = layouts.record(row.type).fields;
  expect(view.getInt32(ptr + fields[row.retired!]!.offset, true)).toBe(0);
  expect(view.getInt32(ptr + fields[row.offset]!.offset, true)).toBe(descriptor);
  expect(view.getBigInt64(descriptor + 8, true)).toBe(boxed);
});
it("refuses accessors, tombstones and descriptors exposed through a second owner", () => {
  for (const flags of [bits.accessor, bits.tombstone]) expect(fixture(true, flags).changes.size).toBe(0);
  expect(fixture(true, 0, true).changes.size).toBe(0);
});
it("keeps the original traced image available when an extension exceeds the budget", () => {
  const { original, replay } = fixture(true);
  const before = original.image!.slice();
  expect(replay(before.length - 48).image).toBeUndefined();
  expect(original.image).toEqual(before);
});
