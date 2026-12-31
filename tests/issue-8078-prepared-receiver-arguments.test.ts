// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { beforeAll, describe, expect, it } from "vitest";
import {
  inlineReceiverPredicates,
  passReceiverArguments,
  proveForwardedReceiverPairs,
  type ReceiverPairEntry,
  type ReceiverArgumentLayout,
} from "../src/backend/wasmgc/program/receiver-arguments.js";
import { savedCopyView } from "../src/backend/wasmgc/program/bound-four-copies.js";
import { nullableSuccessPrefix } from "../src/backend/wasmgc/program/ascii-word-proofs.js";
import { cursorLiteralArguments } from "../src/backend/wasmgc/program/cursor-literal-arguments.js";
import { contains, LOCAL_WRITES } from "../src/wasm/physical/code-columns.js";
import { asciiClassTables } from "../src/backend/wasmgc/program/ascii-class-table.js";
import { forwardI32SwitchCalls } from "../src/backend/wasmgc/program/i32-switch-calls.js";
import { inlineProfiledMethods } from "../src/backend/wasmgc/program/profiled-method-inlining.js";
import { inlineGuardedMethods, type InlinedGuardSites } from "../src/backend/wasmgc/program/inline-guarded-methods.js";
import { buildAdvanceAsciiPrefixDefinition } from "../src/runtime/wasmgc/values/advance-ascii-prefix-body.js";
import {
  ASCII_TOKEN_REGION_BITMAP,
  ASCII_TOKEN_REGION_PARAMETERS,
} from "../src/shared/contracts/ascii-token-region.js";
import { ASCII_WORD_ENTRY_BITMAP, ASCII_WORD_ENTRY_PARAMETERS } from "../src/shared/contracts/ascii-word-entry.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import type { FuncTypeDef, ValType, WasmFunction } from "../src/ir/types.js";
import {
  COMPARABLE_OBJECT,
  type NeutralInstr,
  type PlainInstr,
  SMALL_INTEGER,
} from "../src/wasm/model/neutral-instructions.js";
import { type Packed, unpackModule } from "../src/wasm/physical/packed-code.js";
import { inColumns } from "./helpers/gc-module.js";
import {
  declines,
  emitGc,
  type NeutralModule,
  neutralModule,
  onColumns,
  rowsOf,
  withNewBodies,
} from "./helpers/neutral-programs.js";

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

type InlinedGuardSite = InlinedGuardSites extends Map<number, infer Site> ? Site : never;
type Heat = Parameters<typeof inlineProfiledMethods>[2];
type Direct = Parameters<typeof inlineProfiledMethods>[1];
/** `mod` behind `inlineProfiledMethods`, or `mod` itself where that changes nothing. `proof` is by instruction. */
function inlineProfiled(
  mod: NeutralModule,
  direct: Direct,
  heat: Heat,
  proof: Iterable<readonly [NeutralInstr, InlinedGuardSite]> = [],
): NeutralModule {
  const packed = inColumns(mod);
  const rows = rowsOf(mod, packed);
  const sites = new Map(Array.from(proof, ([op, site]) => [rows.get(op)!, site]));
  const inlined = inlineProfiledMethods(packed, direct, heat, sites);
  return inlined === packed ? mod : unpackModule<NeutralModule>(inlined);
}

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

it("uses the current four-copy marker only on a stable receiver and its authenticated view", () => {
  const match = (prefix: NeutralInstr[], owner = 2, saved: ValType = view) =>
    savedCopyView([...prefix, get(owner)], prefix.length, layout, (index) => (index === 3 ? saved : undefined));
  expect(match([...init(), call(7)])).toBe(3);
  // A correctly typed projection may have been widened at its destination.
  expect(match(init(), 2, anyref)).toBeUndefined();
  expect(match(init(), 2, { kind: "ref_null", typeIdx: propMap + 1 })).toBeUndefined();
  expect(match([...init().slice(0, -1), set(4)])).toBeUndefined();
  expect(match(init(), 1)).toBeUndefined();
  expect(match(init([globalGet(layout.misses + 1)]))).toBeUndefined();
  expect(match(init([{ op: "object.null", type: propMap }]))).toBeUndefined();
  expect(match([...init(), get(1), set(2)])).toBeUndefined();
  expect(match([...init(), globalGet(layout.misses), { op: "local.tee", index: 3 }, { op: "drop" }])).toBeUndefined();
  const arm: NeutralInstr[] = [get(1), set(2)];
  const branch: NeutralInstr = { op: "if", blockType: { kind: "empty" }, then: arm, else: arm };
  expect(match([...init(), num(1), branch])).toBeUndefined();
  expect(match([num(1), { ...branch, then: init(), else: [] }])).toBeUndefined();
});

const read: NeutralInstr[] = [get(3), num(0), { op: "sequence.get", type: propMap }];
const direct = [get(2), get(0)];
const conditional: NeutralInstr = {
  op: "if",
  blockType: { kind: "val", type: anyref },
  then: [get(0)],
  else: [get(2)],
};
const alias = 5;
const aliasArgs = [get(alias), get(0)];
const valueBlock = { kind: "val", type: i32 } as const;
const aliasBody = [...aliasArgs, call(2)];
interface Probe {
  name: string;
  args: NeutralInstr[];
  object?: NeutralInstr[];
  result: number | "trap";
  entries: number;
  forwards: number;
  effects?: number;
  complete?: boolean;
}
const probes: Probe[] = [
  { name: "direct", args: direct, result: 12, entries: 1, forwards: 1 },
  { name: "receiverCopy", args: [get(2), set(alias), ...aliasArgs], result: 12, entries: 1, forwards: 1 },
  { name: "receiverArgument", args: [get(1), get(0)], result: 12, entries: 1, forwards: 1 },
  {
    name: "dominatedCopy",
    args: [get(2), set(alias), num(1), { op: "if", blockType: valueBlock, then: aliasBody, else: [num(0)] }],
    complete: true,
    result: 12,
    entries: 1,
    forwards: 1,
  },
  {
    name: "possiblyUnassigned",
    args: [num(0), { op: "if", blockType: { kind: "empty" }, then: [get(2), set(alias)] }, ...aliasArgs],
    result: 51,
    entries: 1,
    forwards: 0,
  },
  {
    name: "multiplyAssigned",
    args: [get(2), set(alias), ...receiver(22), set(alias), ...aliasArgs],
    result: 22,
    entries: 1,
    forwards: 0,
  },
  {
    name: "sharedAliasBranch",
    args: [
      num(1),
      {
        op: "if",
        blockType: valueBlock,
        then: [get(2), set(alias), { op: "block", blockType: valueBlock, body: aliasBody }],
        else: [{ op: "block", blockType: valueBlock, body: aliasBody }],
      },
    ],
    complete: true,
    result: 12,
    entries: 1,
    forwards: 0,
  },
  {
    name: "copyAfterReceiverLoad",
    args: [get(alias), get(2), { op: "local.tee", index: alias }],
    result: 45,
    entries: 0,
    forwards: 0,
  },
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
    name: "boxedArgument",
    args: [get(2), num(17), { op: "integer.box" }, { op: "object.is_null" }, { op: "i32.eqz" }, conditional],
    result: 12,
    entries: 1,
    forwards: 1,
  },
  {
    name: "boxedReceiver",
    args: [num(17), { op: "integer.box" }, get(0)],
    result: 51,
    entries: 1,
    forwards: 0,
  },
  {
    name: "multiplyProducer",
    args: [get(2), num(1), num(1), { op: "i32.mul" }, conditional],
    result: 12,
    entries: 1,
    forwards: 1,
  },
  {
    name: "unknownProducer",
    args: [get(2), num(1), num(1), { op: "i32.div_s" }, conditional],
    result: 12,
    entries: 1,
    forwards: 0,
  },
  {
    name: "assignmentImmediatelyAboveReceiver",
    args: [get(2), get(2), call(4), set(alias), get(alias)],
    result: 77,
    entries: 2,
    forwards: 1,
    effects: 1,
  },
  {
    name: "aliasAssignedAfterItsLoad",
    args: [get(alias), get(2), set(alias), get(0)],
    result: 51,
    entries: 1,
    forwards: 0,
  },
  {
    name: "viewAssignedAfterReceiverLoad",
    args: [get(2), globalGet(0), set(3), get(0)],
    result: 12,
    entries: 1,
    forwards: 0,
  },
  {
    name: "abruptSavedArgument",
    args: [get(2), get(2), call(5), set(alias), get(alias)],
    result: "trap",
    entries: 0,
    forwards: 0,
    effects: 1,
  },
];

function fixture(selected = probes) {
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
  for (const { name, args, object, complete } of selected) {
    const idx = mod.functions.length;
    const body: NeutralInstr[] = [...init(), ...read, { op: "drop" }, ...args];
    if (!complete) body.push(call(2));
    mod.functions.push(
      fn("source" + idx, 4, body, [...locals, anyref]),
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
    expect(moved).toEqual({
      entries: new Map([[1, mod.functions.indexOf(entry)]]),
      direct: new Map([
        [mod.functions.indexOf(bridge), { entry: mod.functions.indexOf(entry), receiver: 1, call: 13 }],
      ]),
      adapted: new Map(),
      cursors: new Map(),
      profiledCalls: expect.any(Function),
      pairTransfers: { inherit: expect.any(Function), forward: expect.any(Function), redirect: expect.any(Function) },
      receiverPairs: expect.any(Function),
    });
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

it("keeps a receiver saved by a tee when no sloppy normalizer exists", () => {
  const { mod, leaf } = fixture([probes.find(({ name }) => name === "direct")!]);
  const caller = mod.functions.find(({ name }) => name.startsWith("source"))!;
  // Both prologues pass the receiver through a tee instead of a call.
  // Removing the callee prologue would leave its saved receiver null.
  caller.body[1] = { op: "local.tee", index: alias };
  leaf.locals.push({ name: "savedReceiver", type: anyref });
  leaf.body[1] = { op: "local.tee", index: alias };
  leaf.body.push(
    get(1),
    { op: "object.is_null" },
    get(alias),
    { op: "object.is_null" },
    { op: "i32.ne" },
    { op: "i32.add" },
  );
  const run = () => {
    const { direct } = new WebAssembly.Instance(compile(structuredClone(mod))).exports;
    if (typeof direct !== "function") throw new Error("Missing driver");
    return direct();
  };
  expect(run()).toBe(12);
  const moved = passReceiverArguments(mod, layout);
  expect(run()).toBe(12);
  expect(moved).toBeUndefined();
});

it("forwards the receiver past a saved argument without losing the live local or repeating its effects", () => {
  const { mod, hit } = fixture();
  const name = "__guarded_method_1_2__input";
  const typed = mod.types.push({ kind: "func", params: [anyref, anyref, i32, i32], results: [i32] }) - 1;
  const body: NeutralInstr[] = [
    ...hit.slice(0, 10),
    get(2),
    get(3),
    { op: "i32.eq" },
    { op: "br_if", depth: 0 },
    ...hit.slice(10),
  ];
  const target =
    mod.functions.push(fn(name, typed, [{ op: "block", blockType: { kind: "empty" }, body }, num(45)])) - 1;
  // The method and receiver are already on the stack. The argument
  // reenters, mutates the receiver's vector and leaves a live object.
  const caller = fn(
    "typedCaller",
    4,
    [
      ...init(),
      ...read,
      { op: "drop" },
      get(2),
      get(0),
      get(2),
      call(4),
      set(alias),
      num(0),
      num(1),
      call(target),
      get(alias),
      { op: "object.is", type: tagType },
      { op: "i32.add" },
    ],
    [anyref, view, i32, anyref],
  );
  const source = mod.functions.push(caller) - 1;
  for (const [label, tag] of [
    ["accept", 1],
    ["replace", 4],
  ] as const) {
    const index = mod.functions.push(fn(label, 5, [num(tag), make(tagType), ...receiver(12), call(source)])) - 1;
    mod.exports.push({ name: label, desc: { kind: "func", index } });
  }
  const before = compile(structuredClone(mod));
  const moved = passReceiverArguments(mod, layout);
  const wrapper = mod.functions.findIndex((f) => f.name === name + "__views");
  expect(moved?.direct.get(wrapper)?.entry).toBe(moved?.entries.get(1));
  expect(mod.functions[source]!.body.slice(-5)).toEqual([
    get(3),
    call(wrapper),
    get(alias),
    { op: "object.is", type: tagType },
    { op: "i32.add" },
  ]);
  mod.functions[wrapper]!.body.unshift(...increment(4));
  const after = compile(mod);
  for (const module of [before, after]) {
    for (const [label, result] of [
      ["accept", 78],
      ["replace", 46],
    ] as const) {
      const { exports } = new WebAssembly.Instance(module);
      expect((exports[label] as () => number)()).toBe(result);
      expect(counter(exports, "effects")).toBe(1);
      if (module === after) expect(counter(exports, "forwards")).toBe(1);
    }
  }
});

it("keeps a projected predicate edge until folding and uses its current body", () => {
  const { mod, leaf, hit } = fixture();
  hit.splice(11, 0, { op: "object.as", type: tagType });
  leaf.body.push({ op: "return" });
  const { direct } = passReceiverArguments(mod, layout)!;
  expect(direct.size).toBe(1);
  const [wrapper, { entry }] = [...direct][0]!;
  mod.functions[entry]!.body.unshift(...increment(2));
  expect(inlineReceiverPredicates(mod, direct)).toEqual(new Map([[wrapper, entry]]));
  expect(direct.size).toBe(0);
  const { exports } = new WebAssembly.Instance(compile(mod));
  expect((exports.direct as () => number)()).toBe(12);
  expect(counter(exports, "effects")).toBe(1);
  expect((exports.wrongTarget as () => number)()).toBe(45);
  expect(counter(exports, "effects")).toBe(1);
});

function withClosureAdapter(selected = probes) {
  const subject = fixture(selected);
  const { mod, hit } = subject;
  const typeIdx =
    mod.types.push({
      kind: "func",
      params: [{ kind: "ref", typeIdx: tagType }, anyref, anyref],
      results: [i32],
    }) - 1;
  const adapter = mod.functions.push(fn("leaf__value", typeIdx, [get(1), get(2), call(1), { op: "return" }])) - 1;
  hit.splice(10, 3, get(1), { op: "object.as", type: tagType }, get(1), get(0), call(adapter));
  return { ...subject, adapter };
}

it("projects an unused closure through the checked hit without replaying argument effects or changing a miss", () => {
  for (const cases of [
    ["direct", "mutatedDuringArgument", "reentrantMutation", "wrongTarget"],
    ["missingLayout", "wrongKind", "abruptArgument", "differentReceiver"],
  ]) {
    const selected = probes.filter(({ name }) => cases.includes(name));
    const { mod } = withClosureAdapter(selected);
    const before = compile(structuredClone(mod));
    const moved = passReceiverArguments(mod, layout)!;
    expect(moved.adapted.size).toBe(1);
    const [wrapper, { entry, adapter }] = [...moved.adapted][0]!;
    const optimized = onColumns(
      (packed) => inlineGuardedMethods(packed, moved.direct, undefined, undefined, undefined, moved.adapted),
      mod,
    );
    const binary = compile(optimized);
    for (const [i, probe] of selected.entries()) {
      const calls: number[] = [];
      let tagCasts = 0;
      walkInstructionDag(optimized.functions[6 + i * 2]!.body, (op) => {
        if (op.op === "call") calls.push(op.funcIdx);
        if (op.op === "object.as" && op.type === tagType) tagCasts++;
      });
      if (probe.name !== "differentReceiver") {
        expect(calls).toContain(entry);
        expect(tagCasts).toBe(1); // The original guard still reads the immutable method tag.
      }
      expect(calls).not.toContain(wrapper);
      expect(calls).not.toContain(adapter);
      for (const wasm of [before, binary]) {
        const e = new WebAssembly.Instance(wasm).exports;
        const invoke = e[probe.name] as () => number;
        if (probe.result === "trap") expect(invoke).toThrow(WebAssembly.RuntimeError);
        else expect(invoke()).toBe(probe.result);
        expect(counter(e, "effects")).toBe(probe.effects ?? 0);
      }
    }
  }
});

it("rechecks the current adapter and ignores changed or shared projections", () => {
  for (const cause of ["effect", "order", "shared", "otherLocal", "unrelatedCast"] as const) {
    const { mod } = withClosureAdapter(cause === "shared" ? probes : probes.slice(0, 1));
    const moved = passReceiverArguments(mod, layout)!;
    const [wrapper, { adapter }] = [...moved.adapted][0]!;
    const guard = mod.functions[wrapper]!.body[0];
    if (guard?.op !== "block") throw new Error("Missing guarded hit");
    if (cause === "otherLocal") guard.body[10] = get(0);
    if (cause === "unrelatedCast") guard.body[11] = { op: "object.as", type: receiverType };
    const body = mod.functions[adapter]!.body;
    if (cause === "effect") body.unshift(...increment(2));
    if (cause === "order") [body[0], body[1]] = [get(2), get(1)];
    expect(
      declines(
        (packed) => inlineGuardedMethods(packed, moved.direct, undefined, undefined, undefined, moved.adapted),
        mod,
      ),
    ).toBe(true);
  }
});

it("forwards the same view through a guarded closure-value adapter after argument evaluation", () => {
  const { mod, adapter } = withClosureAdapter();
  const before = compile(structuredClone(mod));
  const result = passReceiverArguments(mod, layout);
  const target = result?.entries.get(1);
  expect(target).toBeDefined();
  const adapted = mod.functions.findIndex((f) => f.name === "leaf__value__views");
  expect(mod.functions[adapted]?.body).toEqual([get(1), get(2), get(3), call(target!), { op: "return" }]);
  expect(mod.functions[adapter]?.body).toEqual([get(1), get(2), call(1), { op: "return" }]);
  const guarded = mod.functions.find((f) => f.name === bridgeName + "__views");
  const block = guarded?.body[0];
  expect(block?.op === "block" && block.body.slice(10)).toEqual([
    get(1),
    { op: "object.as", type: tagType },
    get(1),
    get(0),
    get(2),
    call(adapted),
    { op: "return" },
  ]);
  guarded!.body.unshift(...increment(4));
  const after = compile(mod);
  for (const name of ["direct", "mutatedDuringArgument", "wrongTarget", "differentReceiver"] as const) {
    const probe = probes.find((p) => p.name === name)!;
    for (const binary of [before, after]) {
      const e = new WebAssembly.Instance(binary).exports;
      expect((e[name] as () => number)()).toBe(probe.result);
      expect(counter(e, "effects")).toBe(probe.effects ?? 0);
      if (binary === after) expect(counter(e, "forwards")).toBe(probe.forwards);
    }
  }
});

it("leaves an effectful closure-value adapter or distinct projected receiver on the original path", () => {
  for (const cause of ["effect", "receiver"] as const) {
    const { mod, adapter } = withClosureAdapter();
    const body = mod.functions[adapter]!.body;
    if (cause === "effect") body.unshift(...increment(2));
    else body[1] = get(1);
    const original = structuredClone(mod);
    passReceiverArguments(mod, layout);
    expect(mod).toStrictEqual(original);
  }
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

it("outlines only a parameter-fed native early return with a default-null miss local", () => {
  const sig: FuncTypeDef = { kind: "func", params: [anyref], results: [anyref] };
  const branch: NeutralInstr = {
    op: "if",
    blockType: { kind: "empty" },
    then: [get(1), { op: "return" }],
  };
  const tail = [...Array.from({ length: 12 }, () => [num(1), { op: "drop" } as const]).flat(), get(1)];
  const head: NeutralInstr[] = [get(0), call(0), set(1), get(1), { op: "object.is_null" }, { op: "i32.eqz" }, branch];
  const subject = fn("scanner", 0, [...head, ...tail], [anyref]);
  expect(nullableSuccessPrefix(subject, sig, 1)).toEqual({ head, tail, saved: 1 });
  for (const [index, replacement] of [
    [0, get(1)],
    [0, { op: "local.tee", index: 1 }],
    [2, set(0)],
    [3, get(0)],
    [6, { ...branch, else: [get(1), { op: "drop" }] }],
    [6, { ...branch, then: [get(0), { op: "return" }] }],
  ] as const) {
    const body = [...subject.body];
    body[index] = replacement as NeutralInstr;
    expect(nullableSuccessPrefix({ ...subject, body }, sig, 1)).toBeUndefined();
  }
});

it("proves cursor literals through both direct entry points, excluding changed or escaping parameters", () => {
  const mod = neutralModule();
  mod.types.push(
    { kind: "func", params: [anyref, anyref, anyref, i32], results: [] },
    { kind: "func", params: [anyref, anyref, anyref, i32, view], results: [] },
  );
  for (const [name, mutable] of [
    ["first", false],
    ["second", false],
    ["mutable", true],
  ] as const)
    mod.globals.push({ name, mutable, type: anyref, init: [make(tagType)] });
  const bitmap = num(-2147483648);
  const incoming = [get(0), globalGet(0), globalGet(1), bitmap];
  mod.functions.push(
    fn("cursor", 0, [get(0), get(1), get(2), get(3), { op: "object.null", type: propMap }, call(1)]),
    fn("cursor__views", 1, [get(2), set(2)]),
    fn("useProjected", 0, [...incoming, { op: "object.null", type: propMap }, call(1)]),
    fn("useOriginal", 0, [...incoming, { op: "return_call", funcIdx: 0 }]),
  );
  const pairs = new Map([[0, 1]]);
  const prove = () => cursorLiteralArguments(withNewBodies(mod), pairs, tagType);
  expect(prove()).toEqual(
    new Map([
      [
        1,
        new Map([
          [1, globalGet(0)],
          [3, bitmap],
        ]),
      ],
    ]),
  );
  // The columns move into larger room while the helper is written down.
  const moving = withNewBodies(mod);
  contains(Array<NeutralInstr>(4096).fill({ op: "nop" }), LOCAL_WRITES);
  expect(cursorLiteralArguments(moving, pairs, tagType)).toEqual(prove());
  mod.functions[3]!.body[3] = num(1);
  expect(prove()).toEqual(new Map([[1, new Map([[1, globalGet(0)]])]]));
  mod.functions[3]!.body[3] = bitmap;
  mod.functions[3]!.body[1] = globalGet(1);
  expect(prove()).toEqual(new Map([[1, new Map([[3, bitmap]])]]));
  mod.functions.pop();
  expect(prove()).toEqual(
    new Map([
      [
        1,
        new Map([
          [1, globalGet(0)],
          [3, bitmap],
        ]),
      ],
    ]),
  );
  mod.functions[2]!.body[1] = globalGet(2);
  expect(prove()).toEqual(new Map([[1, new Map([[3, bitmap]])]]));
  mod.functions[2]!.body[1] = globalGet(0);
  mod.declaredFuncRefs.push(0);
  expect(prove().size).toBe(0);
  mod.declaredFuncRefs.pop();
  mod.functions[2]!.body.unshift({ op: "function.value", function: 1 }, { op: "drop" });
  expect(prove().size).toBe(0);
});

it("emits and reuses a compact class table only for a complete scanner bitmap proof", () => {
  // Resource numbers distinguish the native code-unit loads from the new table loads.
  // This examines the emitter's instruction shape without linking the rest of the realm.
  type Operands = Parameters<typeof buildAdvanceAsciiPrefixDefinition>[0];
  const operands: Operands = {
    kernel: {
      objectTypeIdx: 1,
      entryTypeIdx: 2,
      rootTypeIdx: 3,
      state: 4,
      findOrdinary: 5,
      sameValue: 6,
    } as Operands["kernel"],
    strings: { anyStrTypeIdx: 7, nativeStrTypeIdx: 8, nativeStrDataTypeIdx: 9 } as Operands["strings"],
    stringPrototype: 10,
    guardedStringMethods: false,
    charCodeAt: 11,
    charCodeAtKey: [globalGet(12)],
    flatten: 13,
  };
  const mod = neutralModule();
  const specialize = asciiClassTables(mod);
  const modes = [
    {
      mode: { kind: "dispatch", methodBag: 14, boxedBoolean: 15, toBoolean: 16, undefinedGlobal: 17 },
      bitmap: ASCII_TOKEN_REGION_BITMAP,
      arity: ASCII_TOKEN_REGION_PARAMETERS,
      words: 16,
      reads: 2,
      expected: { 31: 128 | 8, 32: 4 | 8, 92: 0, 127: 1 | 2 },
    },
    {
      mode: { kind: "word-entry", methodBag: 14, slice: 18, sliceKey: [globalGet(19)], falseValue: [globalGet(20)] },
      bitmap: ASCII_WORD_ENTRY_BITMAP,
      arity: ASCII_WORD_ENTRY_PARAMETERS,
      words: 8,
      reads: 3,
      expected: { 31: 0, 127: 1 },
    },
  ] as const;
  for (const [typeIdx, { mode, bitmap, arity, words, reads, expected }] of modes.entries()) {
    const original = {
      ...buildAdvanceAsciiPrefixDefinition(operands, mode),
      name: mode.kind,
      typeIdx: 20,
      exported: false,
    };
    const modeName = mode.kind === "dispatch" ? "dispatch" : "word";
    const constants = new Map(Array.from({ length: words }, (_, i) => [bitmap + i, num(0)]));
    constants.set(bitmap, num(-2147483648));
    constants.set(bitmap + words - 1, num(-2147483648));
    if (mode.kind === "dispatch") {
      constants.set(bitmap + 5, num(1));
      constants.set(bitmap + 10, num(1 << (92 % 32)));
      // In dispatch, an exit wins even if a unit can also be consumed.
      constants.set(bitmap + 11, num(-2147483648));
      const ambiguous = new Map(constants);
      ambiguous.set(bitmap + 8, num(-2147483648));
      expect(specialize(original, arity, modeName, ambiguous)).toBe(original);
    } else {
      // Inside a word, consuming wins over the same unit's exit bit.
      constants.set(bitmap + 4, num(-2147483648));
    }
    const last = constants.get(bitmap + words - 1)!;
    constants.delete(bitmap + words - 1);
    expect(specialize(original, arity, modeName, constants)).toBe(original);
    expect(mod.globals).toHaveLength(typeIdx);
    constants.set(bitmap + words - 1, last);
    // A changed leaf under a bitmap branch must invalidate the entire template.
    const changed = structuredClone(original);
    let modified = false;
    walkInstructionDag(changed.body, (op) => {
      if (op.op !== "if" || op.then.length !== 1 || op.else?.length !== 1) return;
      const leaf = op.then[0];
      if (leaf?.op === "local.get" && leaf.index >= bitmap && leaf.index < bitmap + words) {
        op.then[0] = get(bitmap);
        modified = true;
      }
    });
    expect(modified).toBe(true);
    expect(specialize(changed, arity, modeName, constants)).toBe(changed);
    expect(mod.globals).toHaveLength(typeIdx);
    const optimized = specialize(original, arity, modeName, constants);
    expect(optimized).not.toBe(original);
    let loadCount = 0;
    walkInstructionDag(optimized.body, (op) => {
      if (op.op === "sequence.get_unsigned" && op.type === 0) loadCount++;
    });
    expect(loadCount).toBe(reads);
    if (mode.kind === "word-entry") {
      const pairs: NeutralInstr[][] = [];
      walkInstructionDag(optimized.body, (op) => {
        if (
          op.op === "loop" &&
          op.body.filter((instr) => instr.op === "sequence.get_unsigned" && instr.type === 9).length === 2
        )
          pairs.push(op.body);
      });
      expect(pairs).toHaveLength(1);
      expect(pairs[0]!.filter((op) => op.op === "br_if").map((op) => op.depth)).toEqual([1, 3, 2, 3, 2]);
      const limit = arity + optimized.locals.length - 1;
      expect(pairs[0]!.slice(1, 4)).toEqual([get(limit), { op: "i32.ge_s" }, { op: "br_if", depth: 1 }]);
      let initializations = 0;
      walkInstructionDag(optimized.body, (op) => {
        if (op.op !== "block" || !op.body.some((child) => child.op === "loop" && child.body === pairs[0])) return;
        expect(op.body.slice(1, 4)).toEqual([num(1), { op: "i32.sub" }, set(limit)]);
        initializations++;
      });
      expect(initializations).toBe(1);
      // The early non-ASCII miss cannot skip an altered terminal check.
      const changedExit = structuredClone(original);
      const root = changedExit.body[0];
      if (root?.op !== "block") throw new Error("Missing word guard");
      const at = root.body.findIndex((op) => op.op === "block" && op.body[0]?.op === "loop");
      expect(at).toBeGreaterThan(0);
      expect(root.body[at + 8]?.op).toBe("i32.lt_u");
      root.body[at + 8] = { op: "i32.le_u" };
      expect(specialize(changedExit, arity, modeName, constants)).toBe(changedExit);
    }
    const broken = structuredClone(original);
    const probe = neutralModule();
    probe.types.push(...mod.types, { kind: "func", params: [i32], results: [i32] });
    probe.globals.push(...mod.globals);
    let loopTests = 0;
    walkInstructionDag(broken.body, (op) => {
      if (op.op === "loop" && op.body[3]?.op === "br_if") op.body[3] = { op: "br_if", depth: 0 };
    });
    expect(specialize(broken, arity, modeName, constants)).toBe(broken);
    const shared = structuredClone(original);
    shared.body.push(shared.body[0]!);
    expect(specialize(shared, arity, modeName, constants)).toBe(shared);
    walkInstructionDag(optimized.body, (op) => {
      if (op.op !== "loop") return;
      for (const [i, test] of op.body.entries()) {
        if (test.op !== "sequence.get_unsigned" || test.type !== 0) continue;
        expect(op.body[i + 1]?.op).toBe("local.tee");
        expect(op.body[i + 2]?.op).toBe("br_if");
        // Run each emitted classifier, including both halves of a word pair,
        // with the character local as its only argument.
        const read = op.body[i - 1];
        if (read?.op !== "local.get") throw new Error("Missing guarded character");
        const depth = op.body.filter((x) => x.op === "sequence.get_unsigned" && x.type === 9).length === 2 ? 3 : 2;
        expect(op.body.slice(i - 6, i - 2)).toEqual([
          { op: "local.tee", index: read.index },
          num(128),
          { op: "i32.ge_u" },
          { op: "br_if", depth },
        ]);
        // Rebase the Unicode miss to a single rejection block. A missing
        // guard would index the 128-entry table out of bounds.
        const code: NeutralInstr[] = [
          {
            op: "block",
            blockType: { kind: "empty" },
            body: [
              get(0),
              ...op.body.slice(i - 5, i - 3),
              { op: "br_if", depth: 0 },
              op.body[i - 2]!,
              get(0),
              test,
              { op: "return" },
            ],
          },
          num(8),
        ];
        const name = "class" + loopTests;
        probe.functions.push(fn(name, mod.types.length, code));
        probe.exports.push({ name, desc: { kind: "func", index: loopTests } });
        loopTests++;
      }
    });
    expect(loopTests).toBe(reads - Number(mode.kind === "dispatch"));
    const bytes = Array.from({ length: 128 }, () => num(8));
    for (const [character, value] of Object.entries(expected)) bytes[Number(character)] = num(value);
    expect(mod.globals[typeIdx]?.init).toEqual([...bytes, { op: "sequence.new_fixed", type: 0, length: 128 }]);
    const actions = new WebAssembly.Instance(new WebAssembly.Module(emitGc(probe) as BufferSource)).exports;
    for (const action of Object.values(actions)) {
      const classify = action as (code: number) => number;
      const units = [...Array.from({ length: 129 }, (_, code) => code), 159, 220, 255, 0xd800, 0xdc00, 0xffff];
      expect(units.map(classify)).toEqual(units.map((code) => (expected as Record<number, number>)[code] ?? 8));
    }
    specialize(original, arity, modeName, constants);
    expect(mod.globals).toHaveLength(typeIdx + 1);
  }
  expect(mod.types).toHaveLength(1);
});

it("forwards the live view only to a profiled call with the same evaluated receiver", () => {
  const { mod } = fixture();
  const targetType = mod.types.push({ kind: "func", params: [anyref, anyref], results: [i32] }) - 1;
  const target = mod.functions.push(fn("profileTarget", targetType, [...init(), ...read], [anyref, view])) - 1;
  const getter = mod.functions.push(fn("getOtherReceiver", 3, [get(0), call(3), { op: "drop" }, ...receiver(83)])) - 1;
  const moved = passReceiverArguments(mod, layout);
  const caller = moved?.entries.get(1);
  if (!moved || caller === undefined) throw new Error("Missing caller view");
  const source = mod.functions[caller]!;
  // Written-value variants keep the original view parameter before their extra arguments.
  const signature = mod.types[source.typeIdx];
  if (signature?.kind !== "func") throw new Error("Missing projected signature");
  const writtenType = mod.types.push({ ...signature, params: [...signature.params, anyref, i32] }) - 1;
  const written = mod.functions.push({ ...source, name: "profileSource__written_value", typeIdx: writtenType }) - 1;
  const projected = mod.functions[written]!;
  const alias = signature.params.length + 2;
  projected.locals = [{ name: "evaluated", type: anyref }];
  const same: NeutralInstr[] = [get(alias), call(3), { op: "drop" }, get(0), get(alias), call(target)];
  const other: NeutralInstr[] = [get(alias), call(getter), set(alias), get(0), get(alias), call(target)];
  // Distinct local slots model independently prepared conditional arms.
  projected.locals.push({ name: "fromGetter", type: anyref });
  const copied = alias;
  const replaced = alias + 1;
  other[2] = set(replaced);
  other[4] = get(replaced);
  projected.body = [get(1), set(copied), get(4), { op: "if", blockType: valueBlock, then: same, else: other }];
  const entry =
    mod.functions.push(
      fn("profileWitness", 5, [
        num(1),
        make(tagType),
        ...receiver(12),
        globalGet(layout.misses),
        { op: "object.null", type: COMPARABLE_OBJECT },
        num(1),
        call(written),
      ]),
    ) - 1;
  const bad =
    mod.functions.push(
      fn("profileOther", 5, [
        num(1),
        make(tagType),
        ...receiver(12),
        globalGet(layout.misses),
        { op: "object.null", type: COMPARABLE_OBJECT },
        num(0),
        call(written),
      ]),
    ) - 1;
  mod.exports.push(
    { name: "profileWitness", desc: { kind: "func", index: entry } },
    { name: "profileOther", desc: { kind: "func", index: bad } },
  );
  // Feed the private entry the actual receiver's vector, not the miss sentinel.
  for (const index of [entry, bad]) {
    const body = mod.functions[index]!.body;
    const temp = mod.functions[index]!;
    temp.locals.push({ name: "owner", type: anyref });
    body.splice(6, 1, { op: "local.tee", index: 0 }, get(0), { op: "object.as", type: receiverType }, readView);
  }
  const baseline = compile(structuredClone(mod));
  const forwarding = moved.profiledCalls(new Map([[caller, written]]));
  const hit = forwarding.call(written, same, copied, target, 1);
  expect(hit?.layout).toBe(2);
  expect(forwarding.call(written, other, replaced, target, 1)).toBeUndefined();
  expect(forwarding.call(written, same, copied, target, 0)).toBeUndefined();
  if (!hit) throw new Error("Missing profiled receiver view");
  same.splice(-1, 1, get(hit.layout), call(hit.entry));
  // Another emitter may extend the type table before the late View entry.
  const unrelated = mod.types.push({ kind: "func", params: [i32], results: [] }) - 1;
  forwarding.finish();
  expect(mod.functions[hit.entry]?.typeIdx).toBeGreaterThan(unrelated);
  expect(mod.functions[target]?.body.at(-1)).toEqual(call(hit.entry));
  for (const wasm of [baseline, compile(mod)]) {
    for (const [name, expected] of [
      ["profileWitness", 77],
      ["profileOther", 83],
    ] as const) {
      const { exports } = new WebAssembly.Instance(wasm);
      expect((exports[name] as () => number)()).toBe(expected);
      expect(counter(exports, "effects")).toBe(1);
    }
  }
});

it("shares an i32 switch body across guarded scalar hits and ordinary calls", () => {
  const mod = neutralModule();
  const f64: ValType = { kind: "f64" };
  const empty = { kind: "empty" } as const;
  const guard = (body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: empty, body });
  mod.types.push(
    { kind: "struct", name: "method", fields: [{ name: "method", type: i32, mutable: false }] },
    { kind: "func", params: [anyref], results: [i32, f64] },
    { kind: "func", params: [anyref, anyref, anyref, anyref], results: [i32] },
    { kind: "func", params: [i32, i32], results: [i32] },
    { kind: "func", params: [f64], results: [i32] },
    { kind: "struct", name: "number", fields: [{ name: "value", type: f64, mutable: false }] },
  );
  for (const [index, name] of ["projected", "missed"].entries()) {
    mod.globals.push({ name, type: i32, mutable: true, init: [num(0)] });
    mod.exports.push({ name, desc: { kind: "global", index } });
  }
  const i31Value: NeutralInstr[] = [{ op: "object.as", type: SMALL_INTEGER }, { op: "integer.unbox" }];
  const project: NeutralInstr[] = [
    ...increment(0),
    get(0),
    { op: "object.is", type: SMALL_INTEGER },
    { op: "if", blockType: empty, then: [num(1), get(0), ...i31Value, { op: "f64.convert_i32_s" }, { op: "return" }] },
    num(1),
    get(0),
    { op: "object.as", type: 5 },
    { op: "record.get", type: 5, field: 0 },
  ];
  const selector: NeutralInstr[] = [
    get(1),
    set(4),
    num(-3),
    set(5),
    get(4),
    call(0),
    set(6),
    {
      op: "if",
      blockType: empty,
      then: [
        get(6),
        set(7),
        get(7),
        { op: "i32.trunc_sat_f64_s" },
        set(8),
        get(8),
        num(-3),
        get(7),
        get(8),
        { op: "f64.convert_i32_s" },
        { op: "f64.eq" },
        { op: "select" },
        set(5),
      ],
    },
    get(5),
    set(9),
  ];
  const table: NeutralInstr[] = [
    get(9),
    num(-2),
    { op: "i32.sub" },
    { op: "br_table", targets: [0, 1, 2, 3], defaultDepth: 4 },
  ];
  let cases = guard(table);
  // One arm rereads the source carrier after consuming the scalar key.
  for (const answer of [[num(12)], [num(13)], [get(1), ...i31Value], [num(15)]]) {
    cases = guard([cases, ...answer, { op: "return" }]);
  }
  const carrier = [{ op: "object.null", type: COMPARABLE_OBJECT } as const];
  const hit = guard([
    get(1),
    { op: "object.is", type: 0 },
    { op: "i32.eqz" },
    { op: "br_if", depth: 0 },
    get(1),
    { op: "object.as", type: 0 },
    { op: "record.get", type: 0, field: 0 },
    num(29),
    { op: "i32.ne" },
    { op: "br_if", depth: 0 },
    get(1),
    { op: "object.as", type: 0 },
    get(2),
    get(0),
    get(3),
    call(1),
    { op: "return" },
  ]);
  const boxed: NeutralInstr[] = [...carrier, get(1), make(0), get(0), { op: "integer.box" }, get(2), call(2)];
  mod.functions.push(
    fn("project", 1, project),
    fn("switch", 2, [...selector, cases, num(99)], [anyref, i32, f64, f64, i32, i32]),
    fn("guard", 2, [hit, ...increment(1), get(2), ...i31Value]),
    fn("boxedCaller", 3, boxed, [anyref]),
    fn("dynamicCaller", 4, [num(29), make(0), get(0), make(5), ...carrier, ...carrier, call(1)]),
  );
  mod.exports.push(
    { name: "boxedCaller", desc: { kind: "func", index: 3 } },
    { name: "dynamicCaller", desc: { kind: "func", index: 4 } },
  );
  const proofs = new Map([[2, { entry: 1, call: 15, receiver: 2 }]]);
  const forward = (packed: Packed<NeutralModule>) => forwardI32SwitchCalls(packed, proofs, 0);
  const rewritten = onColumns(forward, mod);
  expect(rewritten.functions).toHaveLength(mod.functions.length + 2);
  const switchEntry = rewritten.functions.find((fn) => fn.name === "switch__switch_i32");
  expect(switchEntry?.body).toHaveLength(4);
  expect(rewritten.functions[1]!.body.some((op) => op.op === "block")).toBe(false);
  expect(rewritten.functions[3]!.body.at(-2)?.op).toBe("i32.shr_s");
  for (const [optimized, module] of [mod, rewritten].map((mod, i) => [Boolean(i), compile(mod)] as const)) {
    const { exports } = new WebAssembly.Instance(module);
    const boxedCaller = exports.boxedCaller as (x: number, tag: number) => number;
    const dynamicCaller = exports.dynamicCaller as (x: number) => number;
    expect(boxedCaller(-2, 29)).toBe(12);
    expect(boxedCaller(0x7fffffff, 29)).toBe(13);
    expect(boxedCaller(-0x80000000, 29)).toBe(0);
    expect(boxedCaller(1, 29)).toBe(15);
    expect(boxedCaller(2, 29)).toBe(99);
    expect(counter(exports, "projected")).toBe(optimized ? 0 : 5);
    expect(boxedCaller(0x7fffffff, 11)).toBe(-1);
    expect(counter(exports, "missed")).toBe(1);
    expect(dynamicCaller(1)).toBe(15);
    expect(dynamicCaller(1.25)).toBe(99);
    expect(dynamicCaller(NaN)).toBe(99);
    expect(counter(exports, "projected")).toBe(optimized ? 3 : 8);
  }

  const original = mod.functions[1]!.body;
  mod.functions[1]!.body = [...original.slice(0, -1), get(6), { op: "drop" }, original.at(-1)!];
  expect(declines(forward, mod)).toBe(true);
});

it("uses the trained method body without changing the existing guard or its argument evaluation", () => {
  const mod = neutralModule();
  const empty = { kind: "empty" } as const;
  const nil: NeutralInstr = { op: "object.null", type: COMPARABLE_OBJECT };
  mod.types.push(
    { kind: "struct", name: "method", fields: [{ name: "method", type: i32, mutable: false }] },
    { kind: "func", params: [anyref, anyref, anyref], results: [i32] },
    { kind: "func", params: [i32], results: [i32] },
  );
  for (const [index, name] of ["arguments", "hits", "misses"].entries()) {
    mod.globals.push({ name, type: i32, mutable: true, init: [num(0)] });
    mod.exports.push({ name, desc: { kind: "global", index } });
  }
  const method: NeutralInstr[] = [
    ...increment(1),
    get(3),
    num(1),
    { op: "i32.add" },
    set(3),
    get(3),
    num(1),
    { op: "i32.eq" },
    { op: "if", blockType: empty, then: [num(5), { op: "return" }] },
    num(6),
  ];
  const checked: NeutralInstr = {
    op: "block",
    blockType: empty,
    body: [
      get(1),
      { op: "object.is", type: 0 },
      { op: "i32.eqz" },
      { op: "br_if", depth: 0 },
      get(1),
      { op: "object.as", type: 0 },
      { op: "record.get", type: 0, field: 0 },
      num(1),
      { op: "i32.ne" },
      { op: "br_if", depth: 0 },
      get(1),
      get(2),
      get(0),
      call(1),
      { op: "return" },
    ],
  };
  const site: NeutralInstr = {
    op: "call",
    funcIdx: 2,
    prototypeMethod: "method",
    callTargetProfile: { unitId: "caller", value: 17 },
  };
  mod.functions.push(
    fn("dispatch", 1, [...increment(2), num(-7)]),
    fn("method", 1, method, [i32]),
    fn("guard", 1, [checked, get(0), get(1), get(2), call(0)]),
    fn(
      "caller",
      2,
      [
        num(2),
        set(1),
        {
          op: "loop",
          blockType: empty,
          body: [
            get(2),
            nil,
            get(0),
            make(0),
            ...increment(0),
            nil,
            site,
            { op: "i32.add" },
            set(2),
            get(1),
            num(1),
            { op: "i32.sub" },
            { op: "local.tee", index: 1 },
            { op: "br_if", depth: 0 },
          ],
        },
        get(2),
      ],
      [i32, i32],
    ),
  );
  mod.invocationContext = {
    constructRecord: [],
    globals: [0, 1, 2],
    adapters: [],
    sourceMethods: {
      undefinedGlobal: 0,
      dispatchers: [{ handle: 0, arity: 1 }],
      targets: [{ handle: 1, allocation: 0, self: 0, arity: 1, unitId: "callee" }],
    },
  };
  mod.exports.push({ name: "caller", desc: { kind: "func", index: 3 } });

  const direct = new Map([[2, { entry: 1, receiver: 2, call: 13 }]]);
  const rows = new Map([
    ["callee", { hits: 800, inline: { irCost: 16, arity: 1, escapingParameters: 0, reusableEdgeDescriptors: 0 } }],
  ]);
  const heat = new Map([["caller", new Map([[17, rows]])]]);
  const verified: InlinedGuardSites = new Map();
  const guarded = inlineGuardedMethods(inColumns(mod), direct, verified);
  const small = unpackModule<NeutralModule>(guarded);
  const large = inlineProfiled(mod, direct, heat);
  const combined = unpackModule<NeutralModule>(inlineProfiledMethods(guarded, direct, heat, verified));
  const readPairOnly = new Map([
    ["caller", new Map([[17, new Map([["callee", { hits: 800, readPairKeys: ["a", "b"] as const }]])]])],
  ]);
  expect(inlineProfiled(mod, direct, readPairOnly)).toBe(mod);
  expect(inlineProfiledMethods(guarded, direct, readPairOnly, verified)).toBe(guarded);
  expect(large.functions[3]!.locals.length).toBeGreaterThan(mod.functions[3]!.locals.length);
  expect(combined.functions[3]!.locals.length).toBeGreaterThan(small.functions[3]!.locals.length);
  function callsIn(module: NeutralModule) {
    const calls: number[] = [];
    walkInstructionDag(module.functions[3]!.body, (op) => {
      if (op.op === "call") calls.push(op.funcIdx);
    });
    return calls;
  }
  expect(callsIn(mod)).toEqual([2]);
  expect(callsIn(small)).toEqual([1, 0]);
  expect(callsIn(large)).toEqual([0]);
  expect(callsIn(combined)).toEqual([0]);
  for (const item of [mod, small, large, combined]) {
    const wasm = compile(item);
    for (const tag of [1, 2]) {
      const { exports } = new WebAssembly.Instance(wasm);
      expect((exports.caller as (tag: number) => number)(tag)).toBe(tag === 1 ? 10 : -14);
      expect(counter(exports, "arguments")).toBe(2);
      expect(counter(exports, "hits")).toBe(tag === 1 ? 2 : 0);
      expect(counter(exports, "misses")).toBe(tag === 1 ? 0 : 2);
    }
  }
  expect(inlineProfiled(mod, direct, new Map())).toBe(mod);
  rows.get("callee")!.inline.arity = 2;
  expect(inlineProfiled(mod, direct, heat)).toBe(mod);
  rows.get("callee")!.inline.arity = 1;

  const helper =
    mod.functions.push(fn("largeOnce", 2, [...Array.from({ length: 90 }, (): PlainInstr => ({ op: "nop" })), get(0)])) -
    1;
  mod.functions[1]!.body = [...method.slice(0, -1), num(6), call(helper)];
  expect(inlineProfiled(mod, direct, heat)).toBe(mod);
  // A second static use already removes Binaryen's single-use opportunity.
  mod.functions[1]!.body.unshift(num(0), call(helper), { op: "drop" });
  expect(inlineProfiled(mod, direct, heat)).not.toBe(mod);
});

it("spends the typed-edge budget only on authenticated hot direct calls and resets re-entered locals", () => {
  const mod = neutralModule();
  mod.types.push({ kind: "func", params: [i32], results: [i32] });
  mod.globals.push({ name: "arguments", type: i32, mutable: true, init: [num(0)] });
  const plain: Extract<NeutralInstr, { op: "call" }> = { op: "call", funcIdx: 0 };
  const repeated: Extract<NeutralInstr, { op: "call" }> = { op: "call", funcIdx: 0 };
  mod.functions.push(
    fn(
      "typedTarget",
      0,
      [
        ...Array.from({ length: 1320 }, (): PlainInstr => ({ op: "nop" })),
        get(1),
        get(0),
        set(1),
        get(1),
        { op: "i32.add" },
      ],
      [i32],
    ),
    fn("plain", 0, [...increment(0), get(0), plain]),
    fn(
      "repeated",
      0,
      [
        num(2),
        set(1),
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            get(2),
            ...increment(0),
            get(0),
            repeated,
            { op: "i32.add" },
            set(2),
            get(1),
            num(1),
            { op: "i32.sub" },
            { op: "local.tee", index: 1 },
            { op: "br_if", depth: 0 },
          ],
        },
        get(2),
      ],
      [i32, i32],
    ),
  );
  mod.exports.push(
    { name: "plain", desc: { kind: "func", index: 1 } },
    { name: "repeated", desc: { kind: "func", index: 2 } },
    { name: "arguments", desc: { kind: "global", index: 0 } },
  );
  mod.invocationContext = {
    constructRecord: [],
    globals: [0, 0, 0],
    adapters: [],
    sourceMethods: {
      undefinedGlobal: 0,
      dispatchers: [],
      targets: [{ handle: 0, allocation: 0, self: 0, arity: 1, unitId: "target" }],
    },
  };
  const heat = new Map([
    [
      "source",
      new Map([
        [
          1,
          new Map([
            [
              "target",
              { hits: 8000, inline: { arity: 1, irCost: 2000, escapingParameters: 0, reusableEdgeDescriptors: 0 } },
            ],
          ]),
        ],
        [
          2,
          new Map([
            [
              "target",
              { hits: 8000, inline: { arity: 1, irCost: 2000, escapingParameters: 0, reusableEdgeDescriptors: 0 } },
            ],
          ]),
        ],
      ]),
    ],
  ]);
  const row = (value: number, entry = 0): InlinedGuardSite => ({
    source: 0,
    typedEntry: entry,
    arity: 1,
    profile: { unitId: "source", value },
  });
  const proof = new Map<NeutralInstr, InlinedGuardSite>([
    [plain, row(1)],
    [repeated, row(2)],
  ]);
  const lowered = inlineProfiled(mod, undefined, heat, proof);
  expect(lowered).not.toBe(mod);
  expect(lowered.functions[1]!.body.filter(({ op }) => op === "i32.const")).toHaveLength(1);
  const loop = lowered.functions[2]!.body[2];
  if (loop?.op !== "loop") throw new Error("Missing repeated call");
  expect(loop.body.some((op) => op.op === "i32.const" && op.value === 0)).toBe(true);
  for (const [module, optimized] of [
    [mod, false],
    [lowered, true],
  ] as const) {
    let direct = 0;
    for (const caller of module.functions.slice(1))
      walkInstructionDag(caller.body, (op) => {
        if (op.op === "call") direct++;
      });
    expect(direct).toBe(optimized ? 0 : 2);
    const { exports } = new WebAssembly.Instance(compile(module));
    expect((exports.plain as (n: number) => number)(7)).toBe(7);
    expect((exports.repeated as (n: number) => number)(9)).toBe(18);
    expect(counter(exports, "arguments")).toBe(3);
  }
  expect(inlineProfiled(mod, undefined, heat)).toBe(mod);
  proof.set(plain, row(1, 1));
  heat.get("source")!.get(2)!.get("target")!.hits = 4000;
  expect(inlineProfiled(mod, undefined, heat, proof)).toBe(mod);
});

it("composes only one selected typed child into a guarded hit and propagates loop resets", () => {
  const mod = neutralModule();
  const empty = { kind: "empty" } as const;
  const nil: NeutralInstr = { op: "object.null", type: COMPARABLE_OBJECT };
  const [dispatch, outer, wrapper, oneShot, inner, leaf, repeated] = [0, 1, 2, 3, 4, 5, 6];
  mod.types.push(
    { kind: "struct", name: "method", fields: [{ name: "method", type: i32, mutable: false }] },
    { kind: "func", params: [anyref, anyref, anyref], results: [i32] },
    { kind: "func", params: [i32], results: [i32] },
  );
  mod.globals.push({ name: "effects", type: i32, mutable: true, init: [num(0)] });
  const guard: NeutralInstr = {
    op: "block",
    blockType: empty,
    body: [
      get(1),
      { op: "object.is", type: 0 },
      { op: "i32.eqz" },
      { op: "br_if", depth: 0 },
      get(1),
      { op: "object.as", type: 0 },
      { op: "record.get", type: 0, field: 0 },
      num(outer),
      { op: "i32.ne" },
      { op: "br_if", depth: 0 },
      get(0),
      get(1),
      get(2),
      call(outer),
      { op: "return" },
    ],
  };
  const guarded = (value: number): PlainInstr => ({
    op: "call",
    funcIdx: wrapper,
    prototypeMethod: "method",
    callTargetProfile: { unitId: "sites", value },
  });
  const innerCall: NeutralInstr = { op: "call", funcIdx: inner };
  const leafCall: NeutralInstr = { op: "call", funcIdx: leaf };
  const operands = [nil, get(0), make(0), nil];
  mod.functions.push(
    fn("dispatch", 1, [num(-7)]),
    fn("outer", 1, [get(3), num(1), set(3), num(9), innerCall, { op: "i32.add" }], [i32]),
    fn("wrapper", 1, [guard, get(0), get(1), get(2), call(dispatch)]),
    fn("oneShot", 2, [...operands, guarded(0)]),
    fn("inner", 2, [get(1), get(0), set(1), get(1), { op: "i32.add" }, leafCall], [i32]),
    fn("leaf", 2, [...increment(0), get(0)]),
    fn(
      "repeated",
      2,
      [
        num(2),
        set(1),
        {
          op: "loop",
          blockType: empty,
          body: [
            get(2),
            ...operands,
            guarded(1),
            { op: "i32.add" },
            set(2),
            get(1),
            num(1),
            { op: "i32.sub" },
            { op: "local.tee", index: 1 },
            { op: "br_if", depth: 0 },
          ],
        },
        get(2),
      ],
      [i32, i32],
    ),
    // These physical calls keep both entries multi-use during selection.
    fn("other", 2, [get(0), call(inner), call(leaf)]),
  );
  mod.invocationContext = {
    constructRecord: [],
    globals: [0, 0, 0],
    adapters: [],
    sourceMethods: {
      undefinedGlobal: 0,
      dispatchers: [],
      targets: [
        { handle: outer, allocation: 0, self: 0, arity: 1, unitId: "outer" },
        { handle: inner, allocation: 0, self: 0, arity: 1, unitId: "inner" },
        { handle: leaf, allocation: 0, self: 0, arity: 1, unitId: "leaf" },
      ],
    },
  };
  mod.exports.push(
    { name: "oneShot", desc: { kind: "func", index: oneShot } },
    { name: "repeated", desc: { kind: "func", index: repeated } },
    { name: "effects", desc: { kind: "global", index: 0 } },
  );
  const proof = new Map<NeutralInstr, InlinedGuardSite>([
    [innerCall, { source: inner, typedEntry: inner, arity: 1, profile: { unitId: "sites", value: 2 } }],
    [leafCall, { source: leaf, typedEntry: leaf, arity: 1, profile: { unitId: "sites", value: 3 } }],
  ]);
  const inline = { arity: 1, irCost: 12, escapingParameters: 0, reusableEdgeDescriptors: 0 };
  const heat = new Map([
    [
      "sites",
      new Map(["outer", "outer", "inner", "leaf"].map((name, i) => [i, new Map([[name, { hits: 8000, inline }]])])),
    ],
  ]);
  const lowered = inlineProfiled(mod, undefined, heat, proof);
  const calls = (index: number) => {
    const found: number[] = [];
    walkInstructionDag(lowered.functions[index]!.body, (op) => {
      if (op.op === "call") found.push(op.funcIdx);
    });
    return found;
  };
  expect(calls(oneShot)).toEqual([leaf, dispatch]);
  expect(calls(repeated)).toEqual([leaf, dispatch]);
  expect(calls(outer)).toEqual([]);
  const resets = (index: number) => {
    let zeros = 0;
    walkInstructionDag(lowered.functions[index]!.body, (op) => {
      if (op.op === "i32.const" && op.value === 0) zeros++;
    });
    return zeros;
  };
  expect(resets(oneShot)).toBe(0);
  expect(resets(repeated)).toBe(2);
  for (const candidate of [mod, lowered]) {
    const { exports } = new WebAssembly.Instance(compile(candidate));
    expect((exports.oneShot as (tag: number) => number)(outer)).toBe(9);
    expect((exports.repeated as (tag: number) => number)(outer)).toBe(18);
    expect((exports.oneShot as (tag: number) => number)(17)).toBe(-7);
    expect((exports.repeated as (tag: number) => number)(17)).toBe(-14);
    expect(counter(exports, "effects")).toBe(3);
  }
});

it("retains private helper inlining opportunities without copying cold or external callees", () => {
  const mod = neutralModule();
  const [untyped, method, adapter, child, grandchild, cold, dead, main] = [0, 1, 2, 3, 4, 5, 6, 7];
  mod.types.push({ kind: "func", params: [i32], results: [i32] }, { kind: "func", params: [i32], results: [i32, i32] });
  mod.globals.push({ name: "effects", type: i32, mutable: true, init: [num(0)] });
  const pad = (size: number) => Array.from({ length: size }, (): PlainInstr => ({ op: "nop" }));
  const site: NeutralInstr = { op: "call", funcIdx: method };
  mod.functions.push(
    fn("source", 0, [get(0)]),
    fn("method", 0, [get(0), call(adapter), { op: "i32.add" }, call(cold)]),
    fn("twoUse", 1, [...pad(100), get(0), call(child), num(2)]),
    fn("child", 0, [...pad(75), get(0), call(grandchild)]),
    fn("grandchild", 0, [get(0), ...increment(0), num(3), { op: "i32.add" }]),
    fn("__module_cold_chunk_test", 0, [...pad(100), get(0)]),
    fn("deadAdapter", 0, [get(0), call(adapter), { op: "drop" }]),
    fn("main", 0, [...increment(0), get(0), site]),
  );
  mod.exports.push(
    { name: "main", desc: { kind: "func", index: main } },
    { name: "effects", desc: { kind: "global", index: 0 } },
  );
  mod.invocationContext = {
    constructRecord: [],
    globals: [0, 0, 0],
    adapters: [],
    sourceMethods: {
      undefinedGlobal: 0,
      dispatchers: [],
      targets: [{ handle: untyped, allocation: 0, self: 0, arity: 1, unitId: "source" }],
    },
  };
  const heat = new Map([
    [
      "main",
      new Map([
        [
          3,
          new Map([
            [
              "source",
              {
                hits: 8000,
                inline: { arity: 1, irCost: 20, escapingParameters: 0, reusableEdgeDescriptors: 0 },
              },
            ],
          ]),
        ],
      ]),
    ],
  ]);
  const proof = new Map<NeutralInstr, InlinedGuardSite>([
    [site, { source: untyped, typedEntry: method, arity: 1, profile: { unitId: "main", value: 3 } }],
  ]);
  const calls = (fn: WasmFunction<NeutralInstr>) => {
    const result: number[] = [];
    walkInstructionDag(fn.body, (op) => {
      if (op.op === "call") result.push(op.funcIdx);
    });
    return result;
  };
  const lowered = inlineProfiled(mod, undefined, heat, proof);
  const freshChild = lowered.functions.findIndex((fn) => fn.name.startsWith("child__inline_copy_"));
  const freshGrandchild = lowered.functions.findIndex((fn) => fn.name.startsWith("grandchild__inline_copy_"));
  expect(freshChild).toBeGreaterThan(main);
  expect(freshGrandchild).toBeGreaterThan(freshChild);
  expect(calls(lowered.functions[main]!)).toEqual([freshChild, cold]);
  expect(calls(lowered.functions[freshChild]!)).toEqual([freshGrandchild]);
  expect(calls(lowered.functions[child]!)).toEqual([grandchild]);
  expect(lowered.types.at(-1)).toMatchObject({ params: [], results: [i32, i32] });
  for (const candidate of [mod, lowered]) {
    const { exports } = new WebAssembly.Instance(compile(candidate));
    expect((exports.main as (n: number) => number)(7)).toBe(12);
    expect(counter(exports, "effects")).toBe(2);
  }
  mod.declaredFuncRefs.push(child);
  const external = inlineProfiled(mod, undefined, heat, proof);
  expect(calls(external.functions[main]!)).toEqual([child, cold]);
  expect(external.functions).toHaveLength(mod.functions.length);
  mod.declaredFuncRefs.pop();
  mod.functions[grandchild]!.body.push(call(method));
  expect(inlineProfiled(mod, undefined, heat, proof)).toBe(mod);
  mod.functions[grandchild]!.body.pop();
  const recursive =
    mod.functions.push(
      fn("guardedRecursiveCall", 0, [
        get(0),
        num(-1),
        { op: "i32.eq" },
        {
          op: "if",
          blockType: { kind: "val", type: i32 },
          then: [get(0), call(method)],
          else: [get(0)],
        },
      ]),
    ) - 1;
  mod.functions[method]!.body.push(call(recursive));
  const prefix = inlineProfiled(mod, undefined, heat, proof);
  expect(prefix.functions.some((fn) => fn.name.startsWith("guardedRecursiveCall__inline_copy_"))).toBe(false);
  expect(calls(prefix.functions[main]!).at(-1)).toBe(recursive);
  const { exports } = new WebAssembly.Instance(compile(prefix));
  expect((exports.main as (n: number) => number)(7)).toBe(12);
  heat.get("main")!.get(3)!.get("source")!.hits = 4000;
  expect(inlineProfiled(mod, undefined, heat, proof)).toBe(mod);
});

const pairLayout = 12;
const leadingPair = { receiver: 0, view: 1 };
const reorderedPair = { receiver: 2, view: 0 };
const projectedPair = { kind: "projected", layoutId: pairLayout, pair: leadingPair } as const;
const forwardedPair = (source: number, sourcePair = leadingPair, pair = leadingPair) =>
  ({ kind: "forwarded", layoutId: pairLayout, source, sourcePair, pair }) as const;
const pairEntry = (incoming: ReceiverPairEntry["incoming"], pair = leadingPair): ReceiverPairEntry => ({
  arity: 3,
  layoutId: pairLayout,
  pair,
  incoming,
});

it("grounds recursive receiver forwarding in an authentic projection and rejects seedless dependencies", () => {
  const actual = proveForwardedReceiverPairs([
    pairEntry([projectedPair, forwardedPair(1, reorderedPair), forwardedPair(0)]),
    pairEntry([forwardedPair(0, leadingPair, reorderedPair)], reorderedPair),
    pairEntry([forwardedPair(1, reorderedPair)]),
    pairEntry([forwardedPair(4)]),
    pairEntry([forwardedPair(3)]),
    pairEntry([projectedPair, forwardedPair(3)]),
    pairEntry([forwardedPair(5)]),
    pairEntry([]),
    pairEntry([forwardedPair(8)]),
  ]);
  expect(actual).toEqual(new Set([0, 1, 2]));
});

it("invalidates projected receiver facts on an unknown export, indirect call, or malformed incoming pair", () => {
  const cases: readonly ReceiverPairEntry[] = [
    { ...pairEntry([projectedPair]), unknownEntry: true },
    pairEntry([projectedPair, { kind: "unknown" }]),
    pairEntry([projectedPair, forwardedPair(0, reorderedPair)]),
    pairEntry([projectedPair, forwardedPair(0, leadingPair, reorderedPair)]),
    pairEntry([projectedPair, forwardedPair(0, leadingPair, { receiver: 3, view: 1 })]),
    pairEntry([projectedPair, { ...forwardedPair(0), layoutId: pairLayout + 1 }]),
    pairEntry([projectedPair, forwardedPair(-1)]),
    pairEntry([projectedPair, forwardedPair(0.5)]),
    pairEntry([projectedPair, forwardedPair(99)]),
    pairEntry([projectedPair, forwardedPair(3)]),
    { ...pairEntry([projectedPair]), arity: 1 },
    pairEntry([projectedPair], { receiver: 0, view: 0 }),
  ];
  for (const bad of cases) {
    const actual = proveForwardedReceiverPairs([
      pairEntry([projectedPair]),
      bad,
      pairEntry([projectedPair, forwardedPair(1)]),
      undefined,
    ]);
    expect(actual).toEqual(new Set([0]));
  }
  expect(
    proveForwardedReceiverPairs([
      { ...pairEntry([{ ...projectedPair, layoutId: pairLayout + 1 }]), layoutId: pairLayout + 1 },
      pairEntry([projectedPair, forwardedPair(0)]),
    ]),
  ).toEqual(new Set([0]));
});

it("proves constructed entry pairs and rejects a live unknown caller or exposed entry", () => {
  const { mod } = fixture();
  const moved = passReceiverArguments(mod, layout)!;
  const entry = moved.entries.get(1)!;
  const wrapper = [...moved.direct.keys()][0]!;
  expect(moved.receiverPairs(mod).get(entry)).toEqual({ receiver: 1, view: 2 });
  expect(moved.receiverPairs(mod).get(wrapper)).toEqual({ receiver: 0, view: 2 });
  const body: NeutralInstr[] = [
    { op: "object.null", type: COMPARABLE_OBJECT },
    ...receiver(12),
    globalGet(0),
    call(entry),
  ];
  const unknown = mod.functions.push(fn("unproved", 5, body)) - 1;
  expect(moved.receiverPairs(mod).has(entry)).toBe(true);
  mod.exports.push({ name: "unproved", desc: { kind: "func", index: unknown } });
  expect(moved.receiverPairs(mod).has(entry)).toBe(false);
  expect((new WebAssembly.Instance(compile(mod)).exports.unproved as () => number)()).toBe(99);
  mod.exports.pop();
  mod.declaredFuncRefs.push(wrapper);
  expect(moved.receiverPairs(mod).has(wrapper)).toBe(false);
  expect(moved.receiverPairs(mod).has(entry)).toBe(false);
});

it("retains pair proofs in authenticated same-ABI clones and rejects an unregistered copy", () => {
  for (const transfer of ["exact", "mapped", "mismatch", "unknown"] as const) {
    const authenticated = transfer === "exact" || transfer === "mapped";
    const { mod } = fixture();
    const moved = passReceiverArguments(mod, layout)!;
    const entry = moved.entries.get(1)!;
    const wrapper = [...moved.direct.keys()][0]!;
    const caller = mod.functions.find(({ body }) => body.some((op) => op.op === "call" && op.funcIdx === wrapper))!;
    const at = caller.body.findIndex((op) => op.op === "call" && op.funcIdx === wrapper);
    const original = mod.functions[wrapper]!;
    const clone = mod.functions.push({ ...original, name: "adaptedReceiverEntry" }) - 1;
    const redirected = call(clone);
    if (transfer !== "unknown") {
      moved.pairTransfers.inherit(wrapper, clone);
      const parameters = transfer === "mapped" ? [0, 1, 2] : transfer === "mismatch" ? [2, 1, 0] : undefined;
      moved.pairTransfers.redirect(caller.body[at], redirected, parameters);
    }
    caller.body[at] = redirected;
    expect(moved.receiverPairs(mod).has(entry)).toBe(authenticated);
    expect(moved.receiverPairs(mod).has(clone)).toBe(authenticated);
    const run = new WebAssembly.Instance(compile(mod)).exports.direct as () => number;
    expect(run()).toBe(12);
  }
});
