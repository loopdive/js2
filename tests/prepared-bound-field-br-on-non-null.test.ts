// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { projectClosedEqref } from "../src/backend/wasmgc/program/closed-eqref.js";
import { lowerBoundFieldReads } from "../src/backend/wasmgc/program/receiver-layout-bodies.js";
import { emitBinary } from "../src/emit/binary.js";
import { emitWat } from "../src/emit/wat.js";
import { createEmptyModule, type Instr, type WasmModule } from "../src/ir/types.js";
import {
  i32Const as n,
  localGet as get,
  localSet as set,
  localTee as tee,
} from "../src/runtime/wasmgc/values/emit-idioms.js";
import { EQ_HEAP_TYPE, I31_HEAP_TYPE } from "../src/runtime/wasmgc/values/prototype-receiver-bodies.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { buildStandardTryTable } from "../src/wasm/physical/exception-control.js";

const i32 = { kind: "i32" } as const;
const any = { kind: "anyref" } as const;
const eq = { kind: "eqref" } as const;
const valued = { kind: "val", type: any } as const;
const empty = { kind: "empty" } as const;
const refI31: Instr = { op: "ref.i31" };
const isNull: Instr = { op: "ref.is_null" };
const nil: Instr = { op: "ref.null.eq" };
const unbox: Instr[] = [{ op: "ref.cast", typeIdx: I31_HEAP_TYPE }, { op: "i31.get_s" }];

function fixture() {
  const mod = createEmptyModule();
  mod.types.push(
    {
      kind: "struct",
      name: "Entry",
      fields: [
        { name: "key", type: eq, mutable: false },
        { name: "value", type: any, mutable: true },
      ],
    },
    { kind: "array", name: "Map", element: { kind: "ref_null", typeIdx: 0 }, mutable: true },
    { kind: "func", params: [any, any, any, i32], results: [any] },
    { kind: "func", params: [i32, i32], results: [i32] },
    { kind: "func", params: [i32], results: [i32] },
  );
  mod.globals.push(
    { name: "key", type: eq, mutable: false, init: [n(1), refI31] },
    { name: "calls", type: i32, mutable: true, init: [n(0)] },
  );
  const fieldKey = { op: "global.get", index: 0 } as const;
  const fn = (name: string, typeIdx: number, body: Instr[]) => ({ name, typeIdx, body, locals: [], exported: false });
  mod.functions.push(
    fn("resolve", 2, [{ op: "global.get", index: 1 }, n(1), { op: "i32.add" }, { op: "global.set", index: 1 }, get(2)]),
    {
      ...fn("read", 3, [
        nil,
        get(0),
        { op: "if", blockType: valued, then: [n(17), refI31], else: [nil] },
        { op: "struct.new", typeIdx: 0 },
        { op: "array.new_fixed", typeIdx: 1, length: 1 },
        set(2),
        get(1),
        refI31,
        set(4),
        n(7),
        refI31,
        set(5),
        get(2),
        n(0),
        { op: "array.get", typeIdx: 1 },
        { op: "struct.get", typeIdx: 0, fieldIdx: 1 },
        tee(3),
        isNull,
        {
          op: "if",
          blockType: valued,
          then: [get(5), fieldKey, get(4), n(0), { op: "call", funcIdx: 0 }],
          else: [get(3)],
        },
        ...unbox,
        get(3),
        isNull,
        { op: "if", blockType: { kind: "val", type: i32 }, then: [n(0)], else: [n(100)] },
        { op: "i32.add" },
      ]),
      locals: [
        { name: "map", type: { kind: "ref_null", typeIdx: 1 } },
        { name: "scratch", type: any },
        { name: "receiver", type: any },
        { name: "base", type: any },
      ],
    },
    fn("aroundEh", 4, [
      {
        op: "block",
        blockType: valued,
        body: [
          buildStandardTryTable(
            empty,
            [
              get(0),
              { op: "if", blockType: valued, then: [n(59), refI31], else: [nil] },
              { op: "br_on_non_null", depth: 1 },
            ],
            [{ kind: "catch_all", body: [] }],
          ),
          n(61),
          refI31,
        ],
      },
      ...unbox,
    ]),
  );
  mod.exports.push(
    { name: "read", desc: { kind: "func", index: 1 } },
    { name: "aroundEh", desc: { kind: "func", index: 2 } },
    { name: "calls", desc: { kind: "global", index: 1 } },
  );
  return mod;
}

function instantiate(mod: WasmModule) {
  return new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitBinary(mod)))).exports as {
    read: (hit: number, receiver: number) => number;
    aroundEh: (hit: number) => number;
    calls: WebAssembly.Global;
  };
}

it("branches with the live field or evaluates the original direct receiver on a null miss", () => {
  const base = fixture();
  const slots = { propEntry: 0, propMap: 1 };
  expect(lowerBoundFieldReads(base, slots, new Set([99]))).toBe(base);
  const lowered = lowerBoundFieldReads(base, slots, new Set([0]));
  const read = lowered.functions[1]!;
  expect(read.body).toContainEqual(
    expect.objectContaining({
      op: "block",
      body: expect.arrayContaining([{ op: "br_on_non_null", depth: 0 }]),
    }),
  );
  expect(emitWat(lowered, { onlyFunctions: new Set(["read"]) })).toContain("br_on_non_null 0");
  const exports = instantiate(lowered);
  expect(exports.read(1, 41)).toBe(117);
  expect(exports.calls.value).toBe(0);
  expect(exports.read(0, 43)).toBe(43);
  expect(exports.calls.value).toBe(1);
});

it("retargets a non-null branch across standardized EH handler blocks", () => {
  const mod = fixture();
  const branches: number[] = [];
  walkInstructionDag(mod.functions[2]!.body, (op) => {
    if (op.op === "br_on_non_null") branches.push(op.depth);
  });
  expect(branches).toEqual([3]);
  const exports = instantiate(mod);
  expect(exports.aroundEh(1)).toBe(59);
  expect(exports.aroundEh(0)).toBe(61);
});

it("uses a live object payload for identity and retains both evaluated values on a miss", () => {
  const base = fixture();
  const object = base.types.length;
  base.types.push({ kind: "struct", fields: [] }, { kind: "func", params: [any, any], results: [i32] });
  const helper = base.functions.length;
  const compareCalls = base.globals.length;
  base.globals.push({ name: "compareCalls", type: i32, mutable: true, init: [n(0)] });
  base.exports.push({ name: "compareCalls", desc: { kind: "global", index: compareCalls } });
  base.functions.push({
    name: "identity",
    typeIdx: object + 1,
    exported: false,
    locals: [],
    body: [
      { op: "global.get", index: compareCalls },
      n(1),
      { op: "i32.add" },
      { op: "global.set", index: compareCalls },
      get(0),
      { op: "ref.cast_null", typeIdx: EQ_HEAP_TYPE },
      get(1),
      { op: "ref.cast_null", typeIdx: EQ_HEAP_TYPE },
      { op: "ref.eq" },
    ],
  });
  const read = base.functions[1]!;
  const rawRead = read.body.slice(12, 19);
  read.body = [
    { op: "struct.new", typeIdx: object },
    set(5),
    get(1),
    { op: "if", blockType: valued, then: [get(5)], else: [n(17), refI31] },
    set(4),
    nil,
    get(0),
    n(2),
    { op: "i32.eq" },
    {
      op: "if",
      blockType: valued,
      then: [get(5)],
      else: [get(0), { op: "if", blockType: valued, then: [n(17), refI31], else: [nil] }],
    },
    { op: "struct.new", typeIdx: 0 },
    { op: "array.new_fixed", typeIdx: 1, length: 1 },
    set(2),
    // Force the arbitrary-expression case, where the LHS needs a scratch.
    { op: "block", blockType: valued, body: [get(4)] },
    ...rawRead,
    { op: "call", funcIdx: helper },
  ];
  const lowered = projectClosedEqref(
    lowerBoundFieldReads(base, { propEntry: 0, propMap: 1 }, new Set([0]), { helper, object }),
  );
  const body = lowered.functions[1]!.body;
  const compare = body.at(-1);
  expect(compare).toMatchObject({
    op: "if",
    then: [expect.objectContaining({ op: "local.get" }), get(3), { op: "ref.eq" }],
    else: [
      expect.objectContaining({ op: "local.get" }),
      expect.objectContaining({ op: "block" }),
      { op: "call", funcIdx: helper },
    ],
  });
  const exports = instantiate(lowered) as ReturnType<typeof instantiate> & { compareCalls: WebAssembly.Global };
  expect(exports.read(2, 1)).toBe(1);
  expect(exports.read(2, 0)).toBe(0);
  expect(exports.calls.value).toBe(0);
  expect(exports.compareCalls.value).toBe(0);
  expect(exports.read(1, 0)).toBe(1);
  expect(exports.read(1, 1)).toBe(0);
  expect(exports.calls.value).toBe(0);
  expect(exports.compareCalls.value).toBe(2);
  expect(exports.read(0, 0)).toBe(1);
  expect(exports.calls.value).toBe(1);
  expect(exports.compareCalls.value).toBe(3);
});
