// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import {
  lowerReceiverFieldStorage,
  type ReceiverFieldOwner,
} from "../src/backend/wasmgc/program/receiver-field-storage.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { declines, emitGc, neutralModule, type NeutralModule, onColumns } from "./helpers/neutral-programs.js";

const count = 383;
const cell = 0;
const view = 1;
const ordinary = 2;
const i32 = { kind: "i32" } as const;
const value = { kind: "ref_null", typeIdx: cell } as const;
const n = (value: number): PlainInstr => ({ op: "i32.const", value });
const global = (index: number): PlainInstr => ({ op: "global.get", index });
const local = (index: number): PlainInstr => ({ op: "local.get", index });
const sentinel = 0;
const storage = 1;
const table = 2;

function fixture() {
  const mod = neutralModule();
  mod.types.push(
    { kind: "struct", fields: [{ type: i32, mutable: true }] },
    { kind: "array", element: value, mutable: true },
    { kind: "array", element: value, mutable: true },
    { kind: "func", params: [i32], results: [i32] },
    { kind: "func", params: [i32, i32], results: [] },
    { kind: "func", params: [], results: [i32] },
    { kind: "func", params: [], results: [] },
  );
  mod.globals.push(
    {
      name: "unresolved",
      type: { kind: "ref", typeIdx: cell },
      mutable: false,
      init: [n(0), { op: "record.new", type: cell }],
    },
    {
      name: "view",
      type: { kind: "ref", typeIdx: view },
      mutable: false,
      init: [global(sentinel), n(count), { op: "sequence.new", type: view }],
    },
    {
      name: "map",
      type: { kind: "ref", typeIdx: ordinary },
      mutable: false,
      init: [global(sentinel), n(2), { op: "sequence.new", type: ordinary }],
    },
  );
  const field = { op: "record.get", type: cell, field: 0 } as const;
  function add(name: string, typeIdx: number, body: NeutralInstr[]) {
    const index = mod.functions.push({ name, typeIdx, body, locals: [], exported: true }) - 1;
    mod.exports.push({ name, desc: { kind: "func", index } });
  }
  add("read", 3, [global(storage), local(0), { op: "sequence.get", type: view }, field]);
  add("write", 4, [
    global(storage),
    local(0),
    local(1),
    { op: "record.new", type: cell },
    { op: "sequence.set", type: view },
  ]);
  add("direct", 5, [global(storage), n(count - 1), { op: "sequence.get", type: view }, field]);
  add("clear", 6, [global(storage), n(0), global(sentinel), n(count), { op: "sequence.fill", type: view }]);
  add("ordinary", 5, [global(table), n(1), { op: "sequence.get", type: ordinary }, field]);
  return mod;
}

const lowerFields = (input: NeutralModule, owner?: ReceiverFieldOwner) =>
  onColumns((mod) => lowerReceiverFieldStorage(mod, view, sentinel, count, undefined, 1, owner), input);

it("retains live fixed view writes, bounded dynamic dispatch and in-place sentinel retirement for 383 fields", () => {
  const input = fixture();
  const mod = lowerFields(input);
  expect(mod.types[view]).toMatchObject({ kind: "struct", name: "$ReceiverFields", fields: expect.any(Array) });
  const structure = mod.types[view];
  expect(structure?.kind === "struct" && structure.fields.every(({ type }) => type.kind === "ref")).toBe(true);
  expect(mod.types[ordinary]).toBe(input.types[ordinary]);
  expect(mod.functions[4]).toEqual(input.functions[4]);
  expect(mod.functions[2]!.body).toContainEqual({ op: "record.get", type: view, field: count - 1 });
  const helpers = mod.functions.filter((fn) => fn.name.startsWith("__receiver_fields_"));
  expect(helpers).toHaveLength(3);
  for (const fn of helpers)
    walkInstructionDag(fn.body, (op) => {
      if (op.op === "br_table") expect(op.targets.length).toBeLessThanOrEqual(32);
    });
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(emitGc(mod)));
  const read = exports.read as (index: number) => number;
  const write = exports.write as (index: number, value: number) => void;
  const direct = exports.direct as () => number;
  const clear = exports.clear as () => void;
  expect(read(0)).toBe(0);
  expect(direct()).toBe(0);
  for (const index of [0, 31, 32, 63, 64, 381, 382]) {
    write(index, index + 10);
    expect(read(index)).toBe(index + 10);
  }
  expect(direct()).toBe(392);
  for (const index of [-1, count, 512]) {
    expect(() => read(index)).toThrow(WebAssembly.RuntimeError);
    expect(() => write(index, 99)).toThrow(WebAssembly.RuntimeError);
  }
  clear();
  expect(read(0)).toBe(0);
  expect(read(32)).toBe(0);
  expect(direct()).toBe(0);
  expect((exports.ordinary as () => number)()).toBe(0);
});

it("retains array storage when a view uses an unhandled operation", () => {
  const input = fixture();
  input.functions[3]!.body.push(n(1), { op: "sequence.new_default", type: view }, { op: "drop" });
  expect(declines((mod) => lowerReceiverFieldStorage(mod, view, sentinel, count), input)).toBe(true);
});

it("only separates an owner field if dynamic reads and writes provably exclude it", () => {
  const marker = 7;
  function candidate() {
    const mod = fixture();
    const [read, write, direct] = mod.functions;
    for (const f of [read!, write!]) f.exported = false;
    mod.exports = mod.exports.filter((e) => e.desc.index >= 2);
    // A private read and write both use a constant slot sent by a caller.
    write!.body = [global(storage), local(0), global(sentinel), { op: "sequence.set", type: view }];
    direct!.body = [n(4), n(1), { op: "call", funcIdx: 1 }, n(4), { op: "call", funcIdx: 0 }];
    return mod;
  }
  function lower(input: ReturnType<typeof candidate>) {
    const mod = lowerFields(input, { marker, object: cell, stores: [], guards: [] });
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(emitGc(mod)));
    expect((exports.direct as () => number)()).toBe(0);
    return mod.globals[storage]!.init[marker];
  }
  expect(lower(candidate())).toMatchObject({ op: "object.null", type: cell });
  for (const param of [0, 3]) {
    const mod = candidate();
    mod.functions[2]!.body[param] = n(marker);
    expect(lower(mod)).toEqual(global(sentinel));
  }
  const changed = candidate();
  changed.functions[0]!.body.unshift(n(marker), { op: "local.set", index: 0 });
  expect(lower(changed)).toEqual(global(sentinel));
  const open = candidate();
  open.exports.push({ name: "read", desc: { kind: "func", index: 0 } });
  open.functions[0]!.exported = true;
  expect(lower(open)).toEqual(global(sentinel));
  const alias = candidate();
  alias.functions[2]!.body.unshift(global(storage), n(marker), { op: "sequence.get", type: view }, { op: "drop" });
  expect(lower(alias)).toEqual(global(sentinel));
});

it("keeps nullable descriptor stores at their proven slots and declines for an exposed dynamic index", () => {
  const slot = 7;
  const input = fixture();
  const write = input.functions[1]!;
  write.body = [global(storage), local(0), { op: "object.null", type: cell }, { op: "sequence.set", type: view }];
  input.functions[2]!.body = [
    n(slot),
    n(0),
    { op: "call", funcIdx: 1 },
    global(storage),
    n(slot),
    { op: "sequence.get", type: view },
    { op: "object.is_null" },
  ];
  const open = lowerFields(input);
  const exposed = open.types[view];
  expect(exposed?.kind === "struct" && exposed.fields.every(({ type }) => type.kind === "ref_null")).toBe(true);
  write.exported = false;
  input.exports = input.exports.filter(({ name }) => name !== "write");
  const closed = lowerFields(input);
  const structure = closed.types[view];
  if (structure?.kind !== "struct") throw new Error("Missing private receiver fields");
  expect(structure.fields[slot]?.type.kind).toBe("ref_null");
  expect(structure.fields.filter(({ type }) => type.kind === "ref")).toHaveLength(count - 1);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(emitGc(closed)));
  expect((exports.direct as () => number)()).toBe(1);
  (exports.clear as () => void)();
  expect((exports.read as (index: number) => number)(slot)).toBe(0);
});
