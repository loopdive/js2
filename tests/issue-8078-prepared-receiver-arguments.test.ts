// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { beforeAll, describe, expect, it } from "vitest";
import {
  passReceiverArguments,
  type ReceiverArgumentLayout,
} from "../src/backend/wasmgc/program/receiver-arguments.js";
import type { FuncTypeDef, ValType, WasmFunction } from "../src/ir/types.js";
import { COMPARABLE_OBJECT, type NeutralInstr, type PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { emitGc, type NeutralModule, neutralModule } from "./helpers/neutral-programs.js";

const layout: ReceiverArgumentLayout = { receiver: 0, receiverType: 1, field: 1, misses: 1, propMap: 0 };
const { receiverType, propMap } = layout;
const tagType = 2;
const bridgeName = "__guarded_method_1_0";
const i32: ValType = { kind: "i32" };
const anyref: ValType = { kind: "anyref" };
const view: ValType = { kind: "ref_null", typeIdx: propMap };
const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const globalGet = (index: number): PlainInstr => ({ op: "global.get", index });
const num = (value: number): PlainInstr => ({ op: "i32.const", value });
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const make = (typeIdx: number): NeutralInstr => ({ op: "record.new", type: typeIdx });
const readView: NeutralInstr = { op: "record.get", type: receiverType, field: layout.field };
const vector = (n: number): NeutralInstr[] => [num(n), { op: "sequence.new_fixed", type: propMap, length: 1 }];
const receiver = (n: number): NeutralInstr[] => [num(9), ...vector(n), make(receiverType)];
const increment = (index: number): NeutralInstr[] => [
  globalGet(index),
  num(1),
  { op: "i32.add" },
  { op: "global.set", index },
];

function fn(name: string, typeIdx: number, body: NeutralInstr[], types: ValType[] = []): WasmFunction<NeutralInstr> {
  return { name, typeIdx, body, exported: false, locals: types.map((type, i) => ({ name: "l" + i, type })) };
}

// The array reference is permanent; its contents can change while an argument runs.
function init(miss: NeutralInstr[] = [globalGet(layout.misses)]): NeutralInstr[] {
  return [
    get(1),
    call(layout.receiver),
    set(2),
    get(2),
    { op: "object.is", type: receiverType },
    {
      op: "if",
      blockType: { kind: "val", type: view },
      then: [get(2), { op: "object.as", type: receiverType }, readView],
      else: miss,
    },
    set(3),
  ];
}

const read: NeutralInstr[] = [get(3), num(0), { op: "sequence.get", type: propMap }];
const direct = [get(2), get(0)];
const conditional: NeutralInstr = {
  op: "if",
  blockType: { kind: "val", type: anyref },
  then: [get(0)],
  else: [get(2)],
};
interface Probe {
  name: string;
  args: NeutralInstr[];
  object?: NeutralInstr[];
  result: number | "trap";
  entries: number;
  forwards: number;
  effects?: number;
}
const probes: Probe[] = [
  { name: "direct", args: direct, result: 12, entries: 1, forwards: 1 },
  { name: "missingLayout", object: [num(6), make(tagType)], args: direct, result: 51, entries: 1, forwards: 1 },
  {
    name: "nullReceiver",
    object: [{ op: "object.null", type: COMPARABLE_OBJECT }],
    args: direct,
    result: 51,
    entries: 1,
    forwards: 1,
  },
  { name: "mutatedDuringArgument", args: [get(2), get(2), call(3)], result: 77, entries: 1, forwards: 1, effects: 1 },
  { name: "reentrantMutation", args: [get(2), get(2), call(4)], result: 77, entries: 2, forwards: 1, effects: 1 },
  { name: "abruptArgument", args: [get(2), get(2), call(5)], result: "trap", entries: 0, forwards: 0, effects: 1 },
  { name: "wrongKind", args: [get(2), get(2)], result: 45, entries: 0, forwards: 1 },
  { name: "wrongTarget", args: [num(4), make(tagType), set(0), ...direct], result: 45, entries: 0, forwards: 1 },
  { name: "differentReceiver", args: [...receiver(74), get(0)], result: 74, entries: 1, forwards: 0 },
  { name: "setOwner", args: [...receiver(22), set(2), ...direct], result: 22, entries: 1, forwards: 0 },
  {
    name: "teeOwner",
    args: [...receiver(26), { op: "local.tee", index: 2 }, { op: "drop" }, ...direct],
    result: 26,
    entries: 1,
    forwards: 0,
  },
  {
    name: "lateTeeOwner",
    args: [get(2), get(0), { op: "local.tee", index: 2 }],
    result: 12,
    entries: 1,
    forwards: 0,
  },
  {
    name: "loopTeeOwner",
    args: [
      {
        op: "loop",
        blockType: { kind: "empty" },
        body: [...receiver(68), { op: "local.tee", index: 2 }, { op: "drop" }],
      },
      ...direct,
    ],
    result: 68,
    entries: 1,
    forwards: 0,
  },
  { name: "setLayout", args: [globalGet(0), set(3), ...direct], result: 12, entries: 1, forwards: 0 },
  { name: "setInput", args: [...receiver(99), set(1), ...direct], result: 12, entries: 1, forwards: 0 },
  { name: "conditional", args: [get(2), num(1), conditional], result: 12, entries: 1, forwards: 1 },
  {
    name: "unknownProducer",
    args: [get(2), num(1), num(1), { op: "i32.mul" }, conditional],
    result: 12,
    entries: 1,
    forwards: 0,
  },
];

function fixture() {
  const mod = neutralModule();
  const slot = { name: "resolved", type: view, mutable: false };
  const tag = { name: "method", type: i32, mutable: false };
  const identity: FuncTypeDef = { kind: "func", params: [anyref], results: [anyref] };
  mod.types.push(
    { kind: "array", name: "layout", element: i32, mutable: true },
    {
      kind: "struct",
      name: "$MethodReceiver",
      fields: [{ name: "seq", type: i32, mutable: true }, slot],
      superTypeIdx: -1,
      final: true,
    },
    { kind: "struct", name: "closure", fields: [tag] },
    identity,
    { kind: "func", params: [anyref, anyref], results: [i32] },
    { kind: "func", params: [], results: [i32] },
  );
  for (const [name, value] of [
    ["otherLayout", 99],
    ["unresolvedLayout", 51],
  ] as const) {
    mod.globals.push({ name, type: { kind: "ref", typeIdx: propMap }, mutable: false, init: vector(value) });
  }
  for (const name of ["effects", "entries", "forwards"]) {
    const index = mod.globals.length;
    mod.globals.push({ name, type: i32, mutable: true, init: [num(0)] });
    mod.exports.push({ name, desc: { kind: "global", index } });
  }
  const miss: NeutralInstr[] = [globalGet(layout.misses)];
  const locals = [anyref, view, i32];
  const normalizer = fn("__closure_receiver", 3, [get(0)]);
  const leaf = fn("leaf", 4, [...init(miss), ...read, set(4), get(4)], locals);
  const hit: NeutralInstr[] = [
    get(1),
    { op: "object.is", type: tagType },
    { op: "i32.eqz" },
    { op: "br_if", depth: 0 },
    get(1),
    { op: "object.as", type: tagType },
    { op: "record.get", type: tagType, field: 0 },
    num(1),
    { op: "i32.ne" },
    { op: "br_if", depth: 0 },
    get(1),
    get(0),
    call(1),
    { op: "return" },
  ];
  const bridge = fn(bridgeName, 4, [{ op: "block", blockType: { kind: "empty" }, body: hit }, num(45)]);
  mod.functions.push(
    normalizer,
    leaf,
    bridge,
    fn("mutate", 3, [
      ...increment(2),
      get(0),
      { op: "object.as", type: receiverType },
      readView,
      num(0),
      num(77),
      { op: "sequence.set", type: propMap },
      num(1),
      make(tagType),
    ]),
    fn("reenter", 3, [
      get(0),
      get(0),
      call(3),
      call(2),
      num(77),
      { op: "i32.ne" },
      { op: "if", blockType: { kind: "empty" }, then: [{ op: "unreachable" }] },
      num(1),
      make(tagType),
    ]),
    fn("abrupt", 3, [...increment(2), { op: "unreachable" }]),
  );
  for (const { name, args, object } of probes) {
    const idx = mod.functions.length;
    const body: NeutralInstr[] = [...init(), ...read, { op: "drop" }, ...args, call(2)];
    mod.functions.push(
      fn("source" + idx, 4, body, locals),
      fn(name, 5, [num(1), make(tagType), ...(object ?? receiver(12)), call(idx)]),
    );
    mod.exports.push({ name, desc: { kind: "func", index: idx + 1 } });
  }
  return { mod, slot, tag, identity, normalizer, leaf, bridge, hit, miss };
}

type Fixture = ReturnType<typeof fixture>;
const reject: [string, (subject: Fixture) => void][] = [
  [
    "mutable layout reference",
    ({ slot }) => {
      slot.mutable = true;
    },
  ],
  [
    "mutable miss global",
    ({ mod }) => {
      mod.globals[layout.misses]!.mutable = true;
    },
  ],
  ["unknown normalizer", ({ normalizer }) => normalizer.body.push({ op: "return" })],
  ["unexpected ABI", ({ identity }) => identity.params.push(anyref)],
  ["overwritten layout", ({ leaf }) => leaf.body.push(globalGet(0), set(3))],
  [
    "distinct bridge receiver",
    ({ hit }) => {
      hit[11] = get(1);
    },
  ],
  ["tail call", ({ leaf }) => leaf.body.push({ op: "return_call", funcIdx: 1 })],
  [
    "different miss vector",
    ({ miss }) => {
      miss[0] = globalGet(0);
    },
  ],
  ["overwritten owner", ({ leaf }) => leaf.body.push(get(0), set(2))],
  [
    "mutable method tag",
    ({ tag }) => {
      tag.mutable = true;
    },
  ],
  [
    "missing guard",
    ({ hit }) => {
      hit[3] = { op: "drop" };
    },
  ],
  [
    "exported bridge",
    ({ bridge }) => {
      bridge.exported = true;
    },
  ],
  ["overwritten bridge receiver", ({ bridge }) => bridge.body.push(get(1), set(0))],
  [
    "import",
    ({ mod }) =>
      mod.imports.push({ module: "test", name: "value", desc: { kind: "global", type: i32, mutable: true } }),
  ],
];

function compile(mod: NeutralModule): WebAssembly.Module {
  const wasm = new WebAssembly.Module(Uint8Array.from(emitGc(mod)));
  expect(WebAssembly.Module.imports(wasm)).toHaveLength(0);
  return wasm;
}

function counter(e: WebAssembly.Exports, key: string): number {
  const value = e[key];
  if (!(value instanceof WebAssembly.Global)) throw new Error("Missing counter " + key);
  return Number(value.value);
}

describe("MethodReceiver layout arguments", () => {
  let original: WebAssembly.Module;
  let optimized: WebAssembly.Module;

  beforeAll(() => {
    const { mod } = fixture();
    original = compile(structuredClone(mod));
    const { length: count } = mod.functions;
    const moved = passReceiverArguments(mod, layout);
    expect(mod.functions).toHaveLength(count + 2);
    // A public adapter reaches the private body as well. Count the forwarded
    // bridge separately to distinguish a real hit from a public call.
    const entry = mod.functions.find((f) => f.name === "leaf__views");
    const bridge = mod.functions.find((f) => f.name === bridgeName + "__views");
    if (!entry || !bridge) throw new Error("No private receiver path");
    expect(moved).toEqual({ entries: new Map([[1, mod.functions.indexOf(entry)]]), inlined: new Map() });
    entry.body.unshift(...increment(3));
    bridge.body.unshift(...increment(4));
    optimized = compile(mod);
  });

  it.each(probes)("preserves observable behavior for $name", ({ name, result, effects, entries, forwards }) => {
    for (const module of [original, optimized]) {
      const e = new WebAssembly.Instance(module).exports;
      const run = e[name];
      if (typeof run !== "function") throw new Error("Missing driver " + name);
      if (result === "trap") expect(() => run()).toThrow(WebAssembly.RuntimeError);
      else expect(run()).toBe(result);
      expect(counter(e, "effects")).toBe(effects ?? 0);
      if (module === optimized) {
        expect(counter(e, "entries")).toBe(entries);
        expect(counter(e, "forwards")).toBe(forwards);
      }
    }
  });
});

// These tests vary compiler input shapes, including invalid ABIs. They must
// be rejected without appending types, adapters or dead private functions.
it.each(reject)("leaves the module intact for %s", (_, change) => {
  const subject = fixture();
  change(subject);
  const original = structuredClone(subject.mod);
  passReceiverArguments(subject.mod, layout);
  expect(subject.mod).toStrictEqual(original);
});

it("rewrites a deeply nested shared body without flattening its branches", () => {
  const { mod, leaf } = fixture();
  const arm = leaf.body.slice(7);
  let body: NeutralInstr[] = [num(1), { op: "if", blockType: { kind: "val", type: i32 }, then: arm, else: arm }];
  const depth = 8192;
  for (let i = 0; i < depth; i++) body = [{ op: "block", blockType: { kind: "val", type: i32 }, body }];
  leaf.body = [...leaf.body.slice(0, 7), ...body];
  passReceiverArguments(mod, layout);
  const target = mod.functions.find((f) => f.name === "leaf__views");
  let nested = target?.body;
  let blocks = 0;
  while (nested?.[0]?.op === "block") {
    blocks++;
    nested = nested[0].body;
  }
  expect(blocks).toBe(depth);
  expect(nested?.[0]).toEqual(num(1));
  const op = nested?.[1];
  if (op?.op !== "if") throw new Error("Missing shared conditional");
  expect(op.then).toBe(op.else);
  expect(op.then).toEqual([get(2), num(0), { op: "sequence.get", type: propMap }, set(5), get(5)]);
});
