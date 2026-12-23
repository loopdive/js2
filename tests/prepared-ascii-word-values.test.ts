// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { forwardAsciiWordValues } from "../src/backend/wasmgc/program/ascii-word-values.js";
import type { NativeReceiverSlots } from "../src/backend/wasmgc/program/receiver-layout-bodies.js";
import {
  i32Const as n,
  localGet as get,
  localSet as set,
  localTee as tee,
} from "../src/runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import { ASCII_WORD_ENTRY_METHOD_PROOF } from "../src/shared/contracts/ascii-word-entry.js";
import { SMALL_INTEGER } from "../src/wasm/model/neutral-instructions.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { emitGc, neutralModule, type NeutralModule } from "./helpers/neutral-programs.js";

const i32 = { kind: "i32" } as const;
const flat = { kind: "ref_null", typeIdx: 0 } as const;
const descriptor = { kind: "ref_null", typeIdx: 1 } as const;
const empty = { kind: "empty" } as const;
const ret: NeutralInstr = { op: "return" };
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const field = (typeIdx: number, fieldIdx: number): NeutralInstr => ({
  op: "record.get",
  type: typeIdx,
  field: fieldIdx,
});
const newString = (length: number): NeutralInstr[] => [n(length), { op: "record.new", type: 0 }];
const proof = ASCII_WORD_ENTRY_METHOD_PROOF;
const leafArity = proof + 1;

function fixture() {
  const mod = neutralModule();
  mod.types.push(
    { kind: "struct", name: "FlatString", fields: [{ name: "length", type: i32, mutable: false }] },
    {
      kind: "struct",
      name: "LiveDescriptor",
      fields: [
        { name: "flags", type: i32, mutable: false },
        { name: "value", type: { kind: "eqref" }, mutable: true },
      ],
    },
    { kind: "func", params: [], results: [i32] },
    { kind: "func", params: [i32], results: [i32] },
    { kind: "func", params: Array.from({ length: leafArity }, () => i32), results: [i32] },
    { kind: "func", params: [flat], results: [flat] },
  );
  mod.globals.push(
    { name: "positionLookups", type: i32, mutable: true, init: [n(0)] },
    { name: "dispatchedPosition", type: descriptor, mutable: true, init: [{ op: "object.null", type: 1 }] },
  );
  const fn = (name: string, typeIdx: number, body: NeutralInstr[]) => ({
    name,
    typeIdx,
    body,
    locals: [],
    exported: false,
  });
  const position = leafArity,
    cursor = position + 1,
    start = cursor + 1,
    input = start + 1,
    length = input + 1,
    localFlat = length + 1;
  mod.functions.push(
    {
      ...fn("dispatch", 2, [
        {
          op: "block",
          blockType: empty,
          body: [
            ...newString(13),
            set(0),
            n(7),
            set(1),
            n(0),
            n(7),
            { op: "integer.box" },
            { op: "record.new", type: 1 },
            tee(2),
            { op: "global.set", index: 1 },
            n(128),
            ret,
          ],
        },
        n(-1),
      ]),
      locals: [
        { name: "flatString", type: flat },
        { name: "cursor", type: i32 },
        { name: "positionDescriptor", type: descriptor },
      ],
    },
    {
      ...fn("run", 3, [
        call(0),
        set(1),
        get(1),
        n(0),
        { op: "i32.ge_s" },
        { op: "if", blockType: empty, then: [get(0), call(2), ret] },
        n(-1),
      ]),
      locals: [{ name: "route", type: i32 }],
    },
    fn("wordWrapper", 3, [get(0), call(3)]),
    fn("word", 3, [get(0), call(4)]),
    fn("coreWrapper", 3, [...Array.from({ length: proof }, () => n(0)), get(0), call(5)]),
    {
      ...fn("core", 4, [
        {
          op: "block",
          blockType: empty,
          body: [
            get(proof),
            {
              op: "if",
              blockType: empty,
              then: [
                { op: "global.get", index: 0 },
                n(1),
                { op: "i32.add" },
                { op: "global.set", index: 0 },
                n(0),
                n(4),
                { op: "integer.box" },
                { op: "record.new", type: 1 },
                tee(position),
                { op: "object.is_null" },
                { op: "br_if", depth: 1 },
                get(position),
                field(1, 1),
                { op: "object.as", type: SMALL_INTEGER },
                { op: "integer.unbox" },
                tee(start),
                set(cursor),
                ...newString(2),
                set(input),
              ],
              else: [...newString(5), set(input), n(3), set(cursor)],
            },
            get(input),
            { op: "object.non_null" },
            call(6),
            set(localFlat),
            get(proof),
            {
              op: "if",
              blockType: empty,
              then: [get(position), n(42), { op: "integer.box" }, { op: "record.set", type: 1, field: 1 }],
            },
            get(localFlat),
            field(0, 0),
            get(cursor),
            { op: "i32.add" },
            ret,
          ],
        },
        n(-1),
      ]),
      locals: [
        { name: "positionDescriptor", type: descriptor },
        { name: "cursor", type: i32 },
        { name: "start", type: i32 },
        { name: "inputString", type: flat },
        { name: "length", type: i32 },
        { name: "flatString", type: flat },
      ],
    },
    fn("flatten", 5, [get(0)]),
    fn("independentWord", 3, [get(0), call(2)]),
    fn("independentDispatch", 2, [call(0)]),
    fn("publishedPosition", 2, [
      { op: "global.get", index: 1 },
      field(1, 1),
      { op: "object.as", type: SMALL_INTEGER },
      { op: "integer.unbox" },
    ]),
  );
  mod.exports.push(
    { name: "run", desc: { kind: "func", index: 1 } },
    { name: "independentWord", desc: { kind: "func", index: 7 } },
    { name: "independentDispatch", desc: { kind: "func", index: 8 } },
    { name: "publishedPosition", desc: { kind: "func", index: 9 } },
    { name: "positionLookups", desc: { kind: "global", index: 0 } },
  );
  return mod;
}

function instantiate(mod: NeutralModule) {
  return new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(mod)))).exports as {
    run: (proof: number) => number;
    independentWord: (proof: number) => number;
    independentDispatch: () => number;
    publishedPosition: () => number;
    positionLookups: WebAssembly.Global;
  };
}

it("forwards the flat input, committed cursor and writable position descriptor on the checked word edge", () => {
  const mod = fixture();
  const baseline = instantiate(mod);
  expect(baseline.run(1)).toBe(6);
  expect(baseline.run(0)).toBe(8);
  const sites = [{ caller: 1, chain: [2, 3, 4, 5] }];
  const forwarded = forwardAsciiWordValues(mod, sites, [0]);
  expect(forwarded.functions.at(-1)?.name).toBe("dispatch__word_values");
  const actual = instantiate(forwarded);
  expect(actual.run(1)).toBe(20);
  expect(actual.publishedPosition()).toBe(42);
  expect(actual.positionLookups.value).toBe(0);
  expect(actual.run(0)).toBe(8);
  expect(actual.publishedPosition()).toBe(7);
  expect(actual.positionLookups.value).toBe(0);
  expect(actual.independentWord(1)).toBe(6);
  expect(actual.positionLookups.value).toBe(1);
  expect(actual.independentDispatch()).toBe(128);
});

it("retains the original ABI when a word-chain callee has a callable reference", () => {
  const mod = fixture();
  mod.declaredFuncRefs.push(3);
  expect(forwardAsciiWordValues(mod, [{ caller: 1, chain: [2, 3, 4, 5] }], [0])).toBe(mod);
});

it("declines a bridge call reused through two shared instruction arrays", () => {
  const mod = fixture();
  const shared = [get(0), call(3)];
  mod.functions[2]!.body = [n(1), { op: "if", blockType: { kind: "val", type: i32 }, then: shared, else: shared }];
  expect(forwardAsciiWordValues(mod, [{ caller: 1, chain: [2, 3, 4, 5] }], [0])).toBe(mod);
});

it("uses the dispatch owner proof only when a live checked chain supplies it", () => {
  const mod = fixture();
  const object = mod.types.length;
  const anyref = { kind: "anyref" } as const;
  const objectRef = { kind: "ref_null", typeIdx: object } as const;
  const count = OBJECT_FIELD.flags + 1;
  mod.types.push({
    kind: "struct",
    fields: Array.from({ length: count }, (_, i) => ({
      name: "field" + i,
      type: i32,
      mutable: false,
    })),
  });
  const state = mod.globals.length;
  const owner = state + 1;
  mod.globals.push(
    { name: "state", type: i32, mutable: true, init: [n(2)] },
    {
      name: "owner",
      type: objectRef,
      mutable: false,
      init: [
        ...Array.from({ length: count }, () => n(0)),
        {
          op: "record.new",
          type: object,
        },
      ],
    },
  );
  mod.exports.push({ name: "state", desc: { kind: "global", index: state } });
  const leaf = mod.functions[5]!;
  const body = leaf.body[0];
  const sig = mod.types[leaf.typeIdx];
  if (body?.op !== "block" || sig?.kind !== "func") throw new Error("Missing leaf");
  sig.params[0] = anyref;
  mod.functions[4]!.body[0] = { op: "global.get", index: owner };
  const raw = sig.params.length + leaf.locals.length;
  const receiver = raw + 1;
  leaf.locals.push({ name: "rawOwner", type: anyref }, { name: "provedOwner", type: objectRef });
  const exit: NeutralInstr = { op: "br_if", depth: 0 };
  body.body.unshift(
    { op: "global.get", index: state },
    n(2),
    { op: "i32.ne" },
    exit,
    get(0),
    tee(raw),
    { op: "object.is", type: object },
    { op: "i32.eqz" },
    exit,
    get(raw),
    { op: "object.as", type: object },
    tee(receiver),
    field(object, OBJECT_FIELD.flags),
    exit,
  );
  const site = [{ caller: 1, chain: [2, 3, 4, 5] }];
  const lowered = forwardAsciiWordValues(mod, site, [0], { state, object } as NativeReceiverSlots);
  const proofBlock = lowered.functions[5]!.body[0];
  if (proofBlock?.op !== "block" || proofBlock.body[5]?.op !== "if") throw new Error("Missing owner proof");
  const proofCheck = proofBlock.body[5];
  expect(proofCheck.then.map(({ op }) => op)).toEqual(["local.get", "local.tee", "object.as", "local.set"]);
  expect(proofCheck.else?.filter(({ op }) => op === "br_if")).toEqual(Array(3).fill({ op: "br_if", depth: 1 }));
  const exports = instantiate(lowered);
  expect(exports.run(1)).toBe(20);
  expect(exports.independentWord(1)).toBe(6);
  const realm = exports as typeof exports & { state: WebAssembly.Global };
  realm.state.value = 0;
  expect(exports.independentWord(1)).toBe(-1);
  expect(exports.run(0)).toBe(-1);
});
