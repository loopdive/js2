// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { builtinReceiverAfterCopies } from "../src/backend/wasmgc/program/builtin-own-data.js";
import { PackedCode } from "../src/wasm/physical/packed-code.js";
import { ownDataProbe, guardsOrdinaryBase } from "../src/backend/wasmgc/program/inline-own-data-read.js";
import {
  markBuiltinReads,
  readBuiltinsInPlace,
  registerBuiltinSingletonReads,
  registeredBuiltinRealm,
} from "../src/backend/wasmgc/program/builtin-singleton-reads.js";
import { BUILTIN_REALM_INITIALIZED } from "../src/runtime/wasmgc/values/builtin-function-bodies.js";
import { i32Const as n, ifEmpty } from "../src/runtime/wasmgc/values/emit-idioms.js";
import { COMPARABLE_OBJECT, SMALL_INTEGER } from "../src/wasm/model/neutral-instructions.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { emitGc, neutralModule, type NeutralModule, onColumns } from "./helpers/neutral-programs.js";

const i32 = { kind: "i32" } as const;
const any = { kind: "anyref" } as const;
const eq = { kind: "eqref" } as const;
const global = (index: number): PlainInstr => ({ op: "global.get", index });
const setGlobal = (index: number): PlainInstr => ({ op: "global.set", index });
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const nil: NeutralInstr = { op: "object.null", type: COMPARABLE_OBJECT };
const refI31: NeutralInstr = { op: "integer.box" };
const unbox: NeutralInstr[] = [{ op: "object.as", type: SMALL_INTEGER }, { op: "integer.unbox" }];

function fixture() {
  const mod = neutralModule();
  mod.types.push(
    { kind: "func", params: [], results: [] },
    { kind: "func", params: [], results: [any] },
    { kind: "func", params: [], results: [i32] },
    { kind: "func", params: [i32], results: [] },
  );
  mod.tags.push({ name: "bootstrapError", typeIdx: 3 });
  mod.globals.push(
    { name: "state", type: i32, mutable: true, init: [n(0)] },
    { name: "first", type: eq, mutable: true, init: [nil] },
    { name: "second", type: eq, mutable: true, init: [nil] },
    { name: "initializations", type: i32, mutable: true, init: [n(0)] },
  );
  const fn = (name: string, typeIdx: number, body: NeutralInstr[]) => ({
    name,
    typeIdx,
    body,
    locals: [],
    exported: false,
  });
  const getter = (name: string, singleton: number) =>
    fn(name, 1, [
      global(0),
      n(BUILTIN_REALM_INITIALIZED),
      { op: "i32.ne" },
      ifEmpty([call(0)]),
      global(singleton),
      { op: "object.non_null" },
    ]);
  mod.functions.push(
    fn("initialize", 0, [
      global(3),
      n(1),
      { op: "i32.add" },
      setGlobal(3),
      global(0),
      n(-1),
      { op: "i32.eq" },
      ifEmpty([n(47), { op: "throw", tagIdx: 0 }]),
      global(0),
      ifEmpty([{ op: "return" }]),
      n(11),
      refI31,
      setGlobal(1),
      n(19),
      refI31,
      setGlobal(2),
      n(BUILTIN_REALM_INITIALIZED),
      setGlobal(0),
    ]),
    getter("getterOne", 1),
    getter("getterTwo", 2),
    fn("read", 2, [call(1), call(2), { op: "drop" }, ...unbox]),
    getter("lookalike", 1),
    fn("readLookalike", 2, [call(4), ...unbox]),
    fn("nativeRead", 2, [call(1), ...unbox]),
    fn("readAfterStateChange", 2, [call(1), { op: "drop" }, n(-1), setGlobal(0), call(2), ...unbox]),
  );
  mod.exports.push(
    { name: "read", desc: { kind: "func", index: 3 } },
    { name: "readAfterStateChange", desc: { kind: "func", index: 7 } },
    { name: "state", desc: { kind: "global", index: 0 } },
    { name: "initializations", desc: { kind: "global", index: 3 } },
    { name: "bootstrapError", desc: { kind: "tag", index: 0 } },
  );
  registerBuiltinSingletonReads(mod.types, {
    state: 0,
    initialize: 0,
    getters: new Map([
      [1, 1],
      [2, 2],
    ]),
    program: new Set([3, 5, 7]),
  });
  return mod;
}

function inPlace(mod: NeutralModule): NeutralModule {
  const realm = registeredBuiltinRealm(mod.types)!;
  return onColumns((packed) => readBuiltinsInPlace(packed, realm, mod.functions), markBuiltinReads(mod, realm));
}

function instantiate(mod: NeutralModule) {
  return new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(mod)))).exports as {
    read: () => number;
    readAfterStateChange: () => number;
    state: WebAssembly.Global;
    initializations: WebAssembly.Global;
    bootstrapError: WebAssembly.Tag;
  };
}

it("shares an initialized state check across native singleton reads and leaves unrelated getters alone", () => {
  const mod = fixture();
  const next = inPlace(mod);
  const read = next.functions[3]!;
  expect(read.body.filter((op) => op.op === "global.get" && op.index === 0)).toHaveLength(1);
  expect(read.locals.map((local) => local.name)).toEqual(["builtinRealmReady"]);
  expect(next.functions[5]).toEqual(mod.functions[5]);
  expect(next.functions[6]).toEqual(mod.functions[6]);
  const exports = instantiate(next);
  expect(exports.read()).toBe(11);
  expect(exports.initializations.value).toBe(1);
  expect(exports.read()).toBe(11);
  expect(exports.initializations.value).toBe(1);
  exports.state.value = 1;
  expect(exports.read()).toBe(11);
  expect(exports.initializations.value).toBe(3);
});

it("reads in place where another function has a copy of the program's code, but not in native code", () => {
  const mod = fixture();
  const realm = registeredBuiltinRealm(mod.types)!;
  const marked = markBuiltinReads(mod, realm);
  marked.functions.push({ ...marked.functions[3]!, name: "copy" });
  const next = onColumns((packed) => readBuiltinsInPlace(packed, realm, mod.functions), marked);
  expect(next.functions[8]!.body).toEqual(next.functions[3]!.body);
  expect(next.functions[6]!.body).toEqual(mod.functions[6]!.body);
});

it("reads in place wherever a function uses a list that it uses more than once", () => {
  const mod = fixture();
  const block = (body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: { kind: "empty" }, body });
  const shared = [call(1), { op: "drop" } as const];
  mod.functions[3]!.body = [block(shared), block([block(shared)]), nil];
  const [first, second] = inPlace(mod).functions[3]!.body as { body: NeutralInstr[] }[];
  expect(first!.body.map(({ op }) => op)).toEqual(["global.get", "i32.const", "i32.eq", "if", "drop"]);
  expect(second!.body).toEqual([first]);
});

it("uses the original initializer during reentry and after failure or a state write", () => {
  const mod = fixture();
  const next = inPlace(mod);
  const reentry = instantiate(next);
  reentry.state.value = 1;
  expect(() => reentry.read()).toThrow(WebAssembly.RuntimeError);
  expect(reentry.initializations.value).toBe(1);
  const failure = instantiate(next);
  failure.state.value = -1;
  const checkFailure = (call: () => unknown) => {
    try {
      call();
      throw new Error("Missing native bootstrap exception");
    } catch (error) {
      if (!(error instanceof WebAssembly.Exception)) throw error;
      expect(error.is(failure.bootstrapError)).toBe(true);
      expect(error.getArg(failure.bootstrapError, 0)).toBe(47);
    }
  };
  checkFailure(failure.read);
  expect(failure.initializations.value).toBe(1);
  failure.state.value = 0;
  checkFailure(failure.readAfterStateChange);
  expect(failure.initializations.value).toBe(3);
});

it("declines a mismatched object guard or a data probe reading scratch from a previous call", () => {
  const miss = { op: "br_if", depth: 0 } as const;
  const empty = { kind: "empty" } as const;
  const get = (index: number): NeutralInstr => ({ op: "local.get", index });
  const receiver = (index: number) => ({
    op: "block" as const,
    blockType: empty,
    body: [
      global(0),
      n(BUILTIN_REALM_INITIALIZED),
      { op: "i32.ne" },
      miss,
      get(0),
      { op: "local.tee", index: 3 },
      { op: "object.is", type: 11 },
      { op: "i32.eqz" },
      miss,
      { op: "block", blockType: empty, body: [get(index), { op: "return" }] },
    ] satisfies NeutralInstr[],
  });
  const getter = {
    ...fixture().functions[1]!,
    locals: [
      { name: "base", type: any },
      { name: "other", type: any },
    ],
  };
  expect(guardsOrdinaryBase(receiver(3), 11)).toBe(true);
  expect(guardsOrdinaryBase(receiver(3), 12)).toBe(false);
  expect(ownDataProbe(receiver(3), getter)?.scratches.size).toBe(1);
  expect(ownDataProbe(receiver(4), getter)).toBeUndefined();
  expect(ownDataProbe(receiver(2), getter)).toBeUndefined();
});

it("passes local copies without trusting a replaced singleton", () => {
  const code = new PackedCode(false, "neutral");
  const get = (index: number) => ({ op: "local.get", index }) as const;
  const set = (index: number) => ({ op: "local.set", index }) as const;
  const match = (...copies: PlainInstr[]) => {
    const list = code.pack([set(1), ...copies, get(1), global(2), get(1), call(3)]);
    return builtinReceiverAfterCopies(code, code.start(list), code.end(list));
  };
  expect(match(get(0), set(4), get(1), set(3))).toBeDefined();
  expect(match(get(0), set(1), get(1), set(3))).toBeUndefined();
  expect(match(call(2), set(3))).toBeUndefined();
});
