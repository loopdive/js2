// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { outlineScannerDispatchMisses } from "../src/backend/wasmgc/program/outline-cursor-slice-miss.js";
import { outlineInlinedGuardMisses } from "../src/backend/wasmgc/program/outline-inlined-guard-miss.js";
import { i32Const as n, localGet as get, localSet as set } from "../src/runtime/wasmgc/values/emit-idioms.js";
import { SMALL_INTEGER } from "../src/wasm/model/neutral-instructions.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { unpackModule } from "../src/wasm/physical/packed-code.js";
import { inColumns } from "./helpers/gc-module.js";
import { emitGc, neutralModule, type NeutralModule, rowsOf } from "./helpers/neutral-programs.js";

const any = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
const empty = { kind: "empty" } as const;
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const ret: NeutralInstr = { op: "return" };
const refI31: NeutralInstr = { op: "integer.box" };
const drop: NeutralInstr = { op: "drop" };
const bump = (increment: number): NeutralInstr[] => [
  { op: "global.get", index: 0 },
  n(increment),
  { op: "i32.add" },
  { op: "global.set", index: 0 },
];
const value = (local: number): NeutralInstr[] => [
  get(local),
  { op: "object.as", type: SMALL_INTEGER },
  { op: "integer.unbox" },
];

function fixture(liveStack = false) {
  const mod = neutralModule();
  mod.types.push(
    { kind: "func", params: [any], results: [any] },
    { kind: "func", params: [any, any, any, i32], results: [i32] },
    { kind: "func", params: [i32, any, any], results: [any] },
    { kind: "func", params: [i32], results: [i32] },
    { kind: "func", params: [i32], results: [] },
  );
  mod.tags.push({ name: "contextError", typeIdx: 4 });
  mod.globals.push({ name: "log", type: i32, mutable: true, init: [n(0)] });
  const fn = (name: string, typeIdx: number, body: NeutralInstr[]) => ({
    name,
    typeIdx,
    body,
    locals: [],
    exported: false,
  });
  mod.functions.push(
    fn("readContext", 0, [...bump(1), n(10), refI31]),
    fn("dispatch", 1, [get(3)]),
    {
      ...fn("scanner", 2, [
        ...(liveStack ? [get(1)] : []),
        get(1),
        call(0),
        set(3),
        get(1),
        get(3),
        get(2),
        get(0),
        call(1),
        set(4),
        get(4),
        n(0),
        { op: "i32.ge_s" },
        { op: "if", blockType: empty, then: [get(3), ret] },
        ...(liveStack ? [drop] : []),
        ...bump(10),
        ...Array.from({ length: 44 }, () => [n(1), drop]).flat(),
        get(0),
        n(-2),
        { op: "i32.eq" },
        { op: "if", blockType: empty, then: [...value(3), { op: "throw", tagIdx: 0 }] },
        ...value(1),
        ...value(2),
        { op: "i32.add" },
        ...value(3),
        { op: "i32.add" },
        refI31,
        ret,
      ]),
      locals: [
        { name: "context", type: any },
        { name: "route", type: i32 },
      ],
    },
    fn("run", 3, [
      get(0),
      n(7),
      refI31,
      n(3),
      refI31,
      call(2),
      { op: "object.as", type: SMALL_INTEGER },
      { op: "integer.unbox" },
    ]),
  );
  mod.exports.push(
    { name: "run", desc: { kind: "func", index: 3 } },
    { name: "log", desc: { kind: "global", index: 0 } },
    { name: "contextError", desc: { kind: "tag", index: 0 } },
  );
  return mod;
}

function invoke(mod: NeutralModule) {
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(mod))));
  const run = exports.run as (mode: number) => number;
  const log = exports.log as WebAssembly.Global;
  expect(run(0)).toBe(10);
  expect(log.value).toBe(1);
  expect(run(-1)).toBe(20);
  expect(log.value).toBe(12);
  try {
    run(-2);
    throw new Error("Expected the original exception");
  } catch (error) {
    if (!(error instanceof WebAssembly.Exception)) throw error;
    const tag = exports.contextError as WebAssembly.Tag;
    expect(error.is(tag)).toBe(true);
    expect(error.getArg(tag, 0)).toBe(10);
    expect(log.value).toBe(23);
  }
}

it("outlines the scanner miss using its already evaluated context, receiver and vector", () => {
  const mod = fixture();
  const out = outlineScannerDispatchMisses(mod, [1]);
  expect(out.functions.length).toBe(mod.functions.length + 1);
  expect(out.functions[2]!.body.at(-1)).toEqual(call(4));
  expect(out.types.at(-1)).toMatchObject({ params: [i32, any, any, any], results: [any] });
  expect(out.functions[4]!.body).not.toContainEqual(call(0));
  invoke(mod);
  invoke(out);
});

it("retains scanner suffixes with operand-stack inputs or an unregistered probe", () => {
  const live = fixture(true);
  invoke(live);
  expect(outlineScannerDispatchMisses(live, [1])).toBe(live);
  const mod = fixture();
  expect(outlineScannerDispatchMisses(mod, [0])).toBe(mod);
});

it("shares a copied guarded miss with two live outputs and keeps effects and exceptions in order", () => {
  const mod = neutralModule();
  mod.types.push({ kind: "func", params: [i32], results: [i32] }, { kind: "func", params: [i32], results: [] });
  mod.tags.push({ name: "missError", typeIdx: 1 });
  mod.globals.push(
    { name: "log", type: i32, mutable: true, init: [n(0)] },
    { name: "state", type: i32, mutable: true, init: [n(2)] },
  );
  const fail: NeutralInstr = { op: "br_if", depth: 0 };
  const coldOnly = n(4);
  const guard: NeutralInstr = {
    op: "block",
    blockType: empty,
    body: [
      { op: "global.get", index: 1 },
      n(2),
      { op: "i32.ne" },
      fail,
      get(0),
      fail,
      get(0),
      fail,
      ...bump(1),
      n(10),
      set(1),
      n(12),
      set(2),
      { op: "br", depth: 1 },
    ],
  };
  const region: Extract<NeutralInstr, { op: "block" }> = {
    op: "block",
    blockType: empty,
    body: [
      guard,
      ...bump(10),
      ...Array.from({ length: 42 }, (): NeutralInstr[] => [coldOnly, drop]).flat(),
      n(3),
      set(3),
      get(0),
      n(1),
      { op: "i32.eq" },
      { op: "if", blockType: empty, then: [n(17), set(1)] },
      get(0),
      n(2),
      { op: "i32.eq" },
      { op: "if", blockType: empty, then: [get(1), { op: "throw", tagIdx: 0 }] },
      get(3),
      n(4),
      { op: "i32.add" },
      set(2),
      ...bump(100),
    ],
  };
  mod.functions.push({
    name: "run",
    typeIdx: 0,
    exported: false,
    locals: ["first", "second", "scratch"].map((name) => ({ name, type: i32 })),
    body: [n(5), set(1), region, get(1), get(2), { op: "i32.add" }],
  });
  mod.exports.push(
    { name: "run", desc: { kind: "func", index: 0 } },
    { name: "log", desc: { kind: "global", index: 0 } },
    { name: "missError", desc: { kind: "tag", index: 0 } },
  );
  const chosen = new Set([0]);
  const packed = inColumns(mod);
  const outlined = outlineInlinedGuardMisses(packed, chosen, () => false);
  const out = unpackModule<NeutralModule>(outlined.module);
  const rows = rowsOf(out, outlined.module);
  const [oldRows, newBody] = [rowsOf(mod, packed), out.functions[0]!.body];
  expect(newBody.slice(3).map((op) => outlined.origins.get(rows.get(op)!))).toEqual(
    mod.functions[0]!.body.slice(3).map((op) => oldRows.get(op)),
  );
  expect(out.functions[1]!.name).toMatch(/^__module_cold_chunk_inline_miss_/);
  expect(out.functions[0]!.locals.map(({ name }) => name)).toEqual(["first", "second"]);
  expect(out.functions[1]!.locals.map(({ name }) => name)).toEqual(["scratch", "second"]);
  expect(out.types.at(-1)).toMatchObject({ params: [i32, i32], results: [i32, i32] });
  for (const candidate of [mod, out]) {
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(candidate))));
    const run = exports.run as (mode: number) => number;
    const log = exports.log as WebAssembly.Global;
    const tag = exports.missError as WebAssembly.Tag;
    expect(run(0)).toBe(22);
    expect(log.value).toBe(1);
    expect(run(1)).toBe(24);
    expect(log.value).toBe(111);
    try {
      run(2);
      throw new Error("Expected the original exception");
    } catch (error) {
      if (!(error instanceof WebAssembly.Exception)) throw error;
      expect(error.is(tag)).toBe(true);
      expect(error.getArg(tag, 0)).toBe(5);
      expect(log.value).toBe(121);
    }
  }
  const isCold = (_owner: number, row: number) => row === oldRows.get(coldOnly);
  expect(outlineInlinedGuardMisses(packed, chosen, isCold).module).toBe(packed);
  region.body.splice(1, 0, { op: "br", depth: 0 });
  const leaving = inColumns(mod);
  expect(outlineInlinedGuardMisses(leaving, chosen, () => false).module).toBe(leaving);
});
