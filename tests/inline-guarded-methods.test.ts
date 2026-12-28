// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { foldedBody } from "../src/backend/wasmgc/program/foldable-code.js";
import { inlineGuardedMethods, type InlinedGuardSites } from "../src/backend/wasmgc/program/inline-guarded-methods.js";
import type { ValType } from "../src/ir/types.js";
import { walkInstructions } from "../src/wasm/model/instruction-walk.js";
import { COMPARABLE_OBJECT } from "../src/wasm/model/neutral-instructions.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { type Packed, PackedCode, unpackModule } from "../src/wasm/physical/packed-code.js";
import { inColumns } from "./helpers/gc-module.js";
import { declines, emitGc, neutralModule, type NeutralModule, onColumns } from "./helpers/neutral-programs.js";

const i32: ValType = { kind: "i32" };
const any: ValType = { kind: "anyref" };
const number = (value: number): PlainInstr => ({ op: "i32.const", value });
const get = (index: number): PlainInstr => ({ op: "local.get", index });
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const direct = new Map([[2, { entry: 0, receiver: 0, call: 11 }]]);

function fixture() {
  const mod = neutralModule();
  mod.types.push(
    { kind: "struct", name: "tag", fields: [{ name: "tag", type: i32, mutable: false }] },
    { kind: "func", params: [i32], results: [i32] },
    { kind: "func", params: [any, any, i32], results: [i32] },
  );
  mod.globals.push({ name: "count", type: i32, mutable: true, init: [number(0)] });
  mod.exports.push({ name: "count", desc: { kind: "global", index: 0 } });
  function add(name: string, typeIdx: number, body: NeutralInstr[]) {
    mod.functions.push({ name, typeIdx, body, locals: [], exported: false });
  }
  add("selected", 1, [get(0), number(2), { op: "i32.mul" }]);
  add("fallback", 1, [get(0), number(10), { op: "i32.add" }]);
  add("arbitrary", 2, [
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        get(1),
        { op: "object.is", type: 0 },
        { op: "i32.eqz" },
        { op: "br_if", depth: 0 },
        get(1),
        { op: "object.as", type: 0 },
        { op: "record.get", type: 0, field: 0 },
        number(1),
        { op: "i32.ne" },
        { op: "br_if", depth: 0 },
        get(2),
        call(0),
        { op: "return" },
      ],
    },
    get(2),
    call(1),
  ]);
  add("effect", 1, [
    { op: "global.get", index: 0 },
    number(1),
    { op: "i32.add" },
    { op: "global.set", index: 0 },
    get(0),
  ]);
  add("caller", 1, [
    number(100),
    {
      op: "block",
      blockType: { kind: "val", type: i32 },
      body: [
        { op: "object.null", type: COMPARABLE_OBJECT },
        get(0),
        {
          op: "if",
          blockType: { kind: "val", type: any },
          then: [get(0), { op: "record.new", type: 0 }],
          else: [{ op: "object.null", type: COMPARABLE_OBJECT }],
        },
        number(3),
        call(3),
        call(2),
      ],
    },
    { op: "i32.add" },
  ]);
  mod.exports.push({ name: "caller", desc: { kind: "func", index: 4 } });
  return mod;
}

it("embeds the checked hit and both misses without replaying argument effects or returning from the caller", () => {
  const mod = fixture();
  const after = onColumns((packed) => inlineGuardedMethods(packed, direct), mod);
  const calls: number[] = [];
  walkInstructions(after.functions[4]!.body, (op) => {
    if (op.op === "call") calls.push(op.funcIdx);
  });
  expect(calls).toEqual([3, 0, 1]);
  expect(mod.functions[4]!.locals).toHaveLength(0);
  for (const current of [mod, after]) {
    const wasm = new WebAssembly.Module(Uint8Array.from(emitGc(current)));
    const e = new WebAssembly.Instance(wasm).exports;
    const run = e.caller as (tag: number) => number;
    expect([run(1), run(2), run(0)]).toEqual([106, 113, 113]);
    expect((e.count as WebAssembly.Global).value).toBe(3);
  }
});

it("counts a shared buffer at each static site and refuses unproven exits and unrelated calls", () => {
  const mod = fixture();
  const caller = mod.functions[4]!;
  const shared = caller.body[1]!;
  const group: NeutralInstr = {
    op: "block",
    blockType: { kind: "val", type: i32 },
    body: [shared, { op: "drop" }, shared],
  };
  caller.body = [group, { op: "drop" }, group, { op: "drop" }, shared];
  expect(declines((packed) => inlineGuardedMethods(packed, direct), mod)).toBe(true);
  const other = fixture();
  expect(declines((packed) => inlineGuardedMethods(packed, new Map()), other)).toBe(true);
  const hit = other.functions[2]!.body[0]!;
  if (hit.op !== "block") throw new Error("Missing guard");
  hit.body.splice(12, 0, { op: "br", depth: 1 });
  expect(declines((packed) => inlineGuardedMethods(packed, direct), other)).toBe(true);
});

it("authenticates only the physical hit of a registered extended wrapper with matching guarded heat", () => {
  const mod = fixture();
  const guard = mod.functions[2]!.body[0];
  const caller = mod.functions[4]!.body[1];
  if (guard?.op !== "block" || caller?.op !== "block") throw new Error("Missing guard fixture");
  // The target's nominal tag is distinct from its private typed entry.
  const source = mod.functions.push({ ...mod.functions[0]!, name: "original" }) - 1;
  guard.body[7] = number(source);
  mod.functions[1]!.typeIdx = 2;
  mod.functions[1]!.body[0] = get(2);
  mod.functions[2]!.body.splice(1, 0, get(0), get(1));
  mod.invocationContext = {
    globals: [0, 0, 0],
    constructRecord: [],
    adapters: [],
    sourceMethods: {
      targets: [{ handle: source, unitId: "callee", arity: 1, allocation: 0, self: 0 }],
      dispatchers: [{ handle: 1, arity: 1 }],
      undefinedGlobal: 0,
    },
  };
  const profile = { unitId: "caller", value: 17 };
  caller.body[caller.body.length - 1] = { op: "call", funcIdx: 2, prototypeMethod: "test", callTargetProfile: profile };
  const normal = new Map([[3, { entry: 0, receiver: 0, call: 11 }]]);
  const rows = new Map([
    ["callee", { hits: 90000, inline: { arity: 1, irCost: 20, escapingParameters: 0, reusableEdgeDescriptors: 0 } }],
  ]);
  const heat = new Map([["caller", new Map([[17, rows]])]]);
  const variants = new Map([[2, 0]]);
  const proofs = new Map() as InlinedGuardSites;
  const run = () => inlineGuardedMethods(inColumns(mod), normal, proofs, variants, heat);
  const packed = run();
  const calls: number[] = [];
  packed.code.walk(packed.functions[4]!.list, (row) => {
    const callee = packed.code.callee(row);
    if (callee === undefined) return;
    calls.push(callee);
    expect(proofs.get(row)).toEqual(callee === 0 ? { source, typedEntry: 0, arity: 1, profile } : undefined);
  });
  expect(calls).toEqual([3, 0, 1]);
  expect(proofs.size).toBe(1);
  const selected = unpackModule<NeutralModule>(packed);
  for (const version of [mod, selected]) {
    const wasm = new WebAssembly.Module(Uint8Array.from(emitGc(version)));
    const e = new WebAssembly.Instance(wasm).exports;
    const invoke = e.caller as (tag: number) => number;
    expect([invoke(source), invoke(2), invoke(0)]).toEqual([106, 113, 113]);
    expect((e.count as WebAssembly.Global).value).toBe(3);
  }
  const unchanged = () => expect(unpackModule<NeutralModule>(run()).functions[4]).toEqual(mod.functions[4]);
  variants.set(2, 1);
  unchanged();
  variants.set(2, 0);
  rows.get("callee")!.inline.arity = 0;
  unchanged();
  rows.get("callee")!.inline.arity = 1;
  profile.value = 18;
  unchanged();
  profile.value = 17;
  guard.body[7] = number(2);
  unchanged();
});

it("keeps typed expansion bounded when ordinary guard capacity is saturated and ignores cold copies", () => {
  const mod = fixture();
  const wrapper = mod.functions[2]!;
  // A three-operand dispatcher makes the actual JS arity one.
  mod.functions[1]!.typeIdx = 2;
  mod.functions[1]!.body[0] = get(2);
  wrapper.body.splice(1, 0, get(0), get(1));
  mod.invocationContext = {
    globals: [0, 0, 0],
    constructRecord: [],
    adapters: [],
    sourceMethods: {
      targets: [{ handle: 1, unitId: "callee", arity: 1, allocation: 0, self: 0 }],
      dispatchers: [{ handle: 1, arity: 1 }],
      undefinedGlobal: 0,
    },
  };
  const callers = mod.functions[4]!.body;
  callers.length = 0;
  const normal = new Map<number, { entry: number; receiver: number; call: number }>();
  const typed = new Map<number, number>();
  const append = (funcIdx: number, value?: number) =>
    callers.push(
      { op: "object.null", type: COMPARABLE_OBJECT },
      get(0),
      { op: "record.new", type: 0 },
      number(3),
      {
        op: "call",
        funcIdx,
        ...(value === undefined ? {} : { prototypeMethod: "test", callTargetProfile: { unitId: "caller", value } }),
      },
      { op: "drop" },
    );
  // Each bridge costs 13 hit ops + 5 body ops + 3 operands = 21.
  // 195 ordinary expansions leave one unit, insufficient for another.
  for (let i = 0; i < 196; i++) {
    const id = mod.functions.push({ ...wrapper }) - 1;
    normal.set(id, { entry: 0, receiver: 0, call: 11 });
    append(id);
  }
  for (let i = 0; i < 8; i++) {
    const id = mod.functions.push({ ...wrapper }) - 1;
    typed.set(id, 0);
    // Cold copies alone exceed the fanout cap. None should be charged.
    for (let j = 0; j < 5; j++) append(id, 16);
    append(id, 17);
  }
  callers.push(number(9));
  const rows = (hits: number) =>
    new Map([
      ["callee", { hits, inline: { arity: 1, irCost: 20, escapingParameters: 0, reusableEdgeDescriptors: 0 } }],
    ]);
  const heat = new Map([
    [
      "caller",
      new Map([
        [16, rows(4095)],
        [17, rows(4096)],
      ]),
    ],
  ]);
  const proofs = new Map() as InlinedGuardSites;
  const packed = inlineGuardedMethods(inColumns(mod), normal, proofs, typed, heat);
  const remaining: number[] = [];
  let forwarded = 0;
  packed.code.walk(packed.functions[4]!.list, (row) => {
    const callee = packed.code.callee(row);
    if (callee === undefined) return;
    if (normal.has(callee) || typed.has(callee)) remaining.push(callee);
    if (proofs.has(row)) {
      expect(proofs.get(row)?.profile.value).toBe(17);
      forwarded++;
    }
  });
  const after = unpackModule<NeutralModule>(packed);
  expect(remaining.filter((id) => normal.has(id))).toEqual([[...normal.keys()].at(-1)]);
  expect(remaining.filter((id) => typed.has(id))).toHaveLength(8 * 5 + 1);
  expect(forwarded).toBe(7);
  const wasm = new WebAssembly.Module(Uint8Array.from(emitGc(after)));
  const e = new WebAssembly.Instance(wasm).exports;
  expect((e.caller as (tag: number) => number)(1)).toBe(9);
});

it("asks about each nested instruction once, and keeps a shared list of a copied body shared", () => {
  const code = new PackedCode(false, "neutral");
  let nest: NeutralInstr[] = [{ op: "local.get", index: 1 }];
  for (let depth = 0; depth < 12; depth++) nest = [{ op: "block", blockType: { kind: "empty" }, body: nest }];
  let visits = 0;
  code.someBelow(code.rowsOf(code.pack(nest)), () => ++visits < 0);
  expect(visits).toBe(13);

  const copyOfTwice = (arm: NeutralInstr[]) => {
    // The second use stands one block deeper.
    const inner: NeutralInstr = { op: "block", blockType: { kind: "empty" }, body: arm };
    const list = code.pack([{ op: "if", blockType: { kind: "empty" }, then: arm, else: [inner] }]);
    const copy = foldedBody(code, list, 5, () => false);
    return code.instruction(code.start(copy)) as Extract<NeutralInstr, { op: "if" }>;
  };
  const armsOf = ({ then, else: other }: ReturnType<typeof copyOfTwice>) => {
    const block = other![0]!;
    if (block.op !== "block") throw new Error("Missing block");
    return [then, block.body] as const;
  };
  const [first, second] = armsOf(copyOfTwice([{ op: "local.get", index: 1 }, { op: "drop" }]));
  expect(first).toEqual([{ op: "local.get", index: 6 }, { op: "drop" }]);
  expect(second).toBe(first);
  expect(armsOf(copyOfTwice([{ op: "return" }]))).toEqual([[{ op: "br", depth: 1 }], [{ op: "br", depth: 2 }]]);
});

it("copies only hot edges of a commonly used guard, counting each occurrence of a shared arm", () => {
  const mod = fixture();
  const caller = mod.functions[4]!;
  const block = caller.body[1];
  if (block?.op !== "block") throw new Error("Missing caller");
  mod.functions[1]!.typeIdx = 2;
  mod.functions[1]!.body[0] = get(2);
  mod.functions[2]!.body.splice(1, 0, get(0), get(1));
  mod.invocationContext = {
    globals: [0, 0, 0],
    constructRecord: [],
    adapters: [],
    sourceMethods: {
      targets: [{ handle: 1, unitId: "callee", arity: 1, allocation: 0, self: 0 }],
      dispatchers: [{ handle: 1, arity: 1 }],
      undefinedGlobal: 0,
    },
  };
  const site = (value: number): NeutralInstr => ({
    ...block,
    body: [
      ...block.body.slice(0, -1),
      { op: "call", funcIdx: 2, prototypeMethod: "key", callTargetProfile: { unitId: "caller", value } },
    ],
  });
  const hot = site(11);
  const cold = site(12);
  const sequence = (arms: NeutralInstr[]) =>
    arms.flatMap<NeutralInstr>((arm, i) => (i === 0 ? [arm] : [{ op: "drop" }, arm]));
  caller.body = sequence([cold, cold, cold, hot, hot]);
  const facts = { arity: 1, irCost: 30, escapingParameters: 0, reusableEdgeDescriptors: 0 };
  const rows = new Map([["callee", { hits: 5000, inline: facts }]]);
  const heat = new Map([["caller", new Map([[11, rows]])]]);
  const run = (packed: Packed<NeutralModule>) => inlineGuardedMethods(packed, direct, undefined, undefined, heat);
  expect(declines((packed) => inlineGuardedMethods(packed, direct), mod)).toBe(true);
  const after = onColumns(run, mod);
  const calls: number[] = [];
  walkInstructions(after.functions[4]!.body, (op) => {
    if (op.op === "call") calls.push(op.funcIdx);
  });
  expect(calls.filter((i) => i === 2)).toHaveLength(3);
  expect(calls.filter((i) => i === 0)).toHaveLength(2);
  for (const candidate of [mod, after]) {
    const e = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(candidate)))).exports;
    const run = e.caller as (tag: number) => number;
    expect([run(1), run(2), run(0)]).toEqual([6, 13, 13]);
    expect((e.count as WebAssembly.Global).value).toBe(15);
  }
  facts.arity = 0;
  expect(declines(run, mod)).toBe(true);
  facts.arity = 1;
  caller.body = sequence([hot, hot, hot, hot, hot, cold]);
  expect(declines(run, mod)).toBe(true);
});
