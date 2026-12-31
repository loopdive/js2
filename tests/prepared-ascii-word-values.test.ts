// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { wordEdgeProof } from "../src/backend/wasmgc/program/ascii-word-proofs.js";
import { forwardAsciiWordValues } from "../src/backend/wasmgc/program/ascii-word-values.js";
import type { NativeReceiverSlots } from "../src/backend/wasmgc/program/receiver-layout-bodies.js";
import {
  i32Const as n,
  localGet as get,
  localSet as set,
  localTee as tee,
} from "../src/runtime/wasmgc/values/emit-idioms.js";
import { BUILTIN_GUARDED_FLAG } from "../src/runtime/wasmgc/values/builtin-function-layouts.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { OBJECT_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import {
  ASCII_TOKEN_REGION_BITMAP,
  ASCII_TOKEN_REGION_BITMAP_WORDS,
  ASCII_TOKEN_REGION_PUNCTUATION,
  ASCII_TOKEN_REGION_WORD,
  asciiTokenRegionOperand as operand,
} from "../src/shared/contracts/ascii-token-region.js";
import {
  ASCII_WORD_ENTRY_BITMAP,
  ASCII_WORD_ENTRY_OPTIONS,
  ASCII_WORD_ENTRY_VERSION,
  ASCII_WORD_ENTRY_METHOD_PROOF,
} from "../src/shared/contracts/ascii-word-entry.js";
import { STABLE_FUNC_BASE } from "../src/wasm/physical/function-handles.js";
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

function viewFixture(mode: "flat" | "cold" | "mutable" | "overwrite" | "extraRead" | "sharedWrite") {
  const mod = fixture();
  const data = mod.types.push({ kind: "array", name: "Units", element: { kind: "i16" }, mutable: true }) - 1;
  const units = { kind: "ref_null", typeIdx: data } as const;
  const viewType = mod.types.length;
  const view = { kind: "ref_null", typeIdx: viewType } as const;
  mod.types.push(
    {
      kind: "struct",
      name: "Slice",
      role: "flat-string",
      fields: [
        { name: "length", type: i32, mutable: false },
        { name: "offset", type: i32, mutable: mode === "mutable" },
        { name: "data", type: units, mutable: false },
      ],
    },
    { kind: "func", params: [flat], results: [view] },
  );
  // Give the direct and materialized inputs different backing data and slice offsets.
  const slice = (offset: number, marker: number): NeutralInstr[] => [
    n(offset),
    ...Array.from({ length: 16 }, (_, i) => n(i === offset ? marker : 0)),
    { op: "sequence.new_fixed", type: data, length: 16 },
    { op: "record.new", type: viewType },
  ];
  const flatten = mod.functions[6]!;
  flatten.typeIdx = viewType + 1;
  flatten.body = [get(0), field(0, 0), ...slice(3, 90)];
  const dispatch = mod.functions[0]!,
    leaf = mod.functions[5]!;
  const root = dispatch.body[0],
    core = leaf.body[0];
  if (root?.op !== "block" || core?.op !== "block") throw Error("Missing scanner blocks");
  const guard = core.body[1];
  if (guard?.op !== "if" || !guard.else) throw Error("Missing word guard");
  const load = (input: number, data: number, offset: number) => [
    get(input),
    field(viewType, 2),
    set(data),
    get(input),
    field(viewType, 1),
    set(offset),
  ];
  dispatch.locals[0]!.type = view;
  dispatch.locals.push(
    { name: "source", type: flat },
    { name: "codeUnits", type: units },
    { name: "offset", type: i32 },
  );
  const save = tee(0);
  root.body.splice(
    0,
    3,
    ...newString(13),
    set(3),
    n(Number(mode !== "cold")),
    {
      op: "if",
      blockType: empty,
      then: [n(13), ...slice(2, 65), save, field(viewType, 0), { op: "drop" }],
      // The same write instruction in a second array must have its own length read.
      else: mode === "sharedWrite" ? [n(13), ...slice(2, 65), save, { op: "drop" }] : [],
    },
    get(0),
    { op: "object.is_null" },
    { op: "if", blockType: empty, then: [get(3), { op: "object.non_null" }, call(6), set(0)] },
    ...load(0, 4, 5),
  );
  if (mode === "overwrite") root.body.splice(-2, 0, n(0), set(5));
  const cursor = leafArity + 1,
    length = leafArity + 4,
    localFlat = length + 1;
  const code = localFlat + 1,
    offset = code + 1;
  leaf.locals[localFlat - leafArity]!.type = view;
  leaf.locals.push({ name: "codeUnits", type: units }, { name: "offset", type: i32 });
  guard.then.push(n(2), set(length));
  guard.else.push(n(5), set(length));
  const saved = core.body.findIndex((op) => op.op === "local.set" && op.index === localFlat);
  core.body.splice(saved + 1, 0, ...load(localFlat, code, offset));
  if (mode === "extraRead") core.body.splice(-5, 0, get(localFlat), { op: "drop" });
  core.body.splice(
    -5,
    5,
    get(code),
    get(offset),
    { op: "sequence.get_unsigned", type: data },
    get(length),
    { op: "i32.add" },
    get(cursor),
    { op: "i32.add" },
    ret,
  );
  const lowered = forwardAsciiWordValues(mod, [{ caller: 1, chain: [2, 3, 4, 5] }], [0]);
  const clone = lowered.functions.at(-1)!;
  expect(clone.name).toBe("dispatch__word_values");
  const signature = lowered.types[clone.typeIdx];
  if (signature?.kind !== "func") throw Error("Missing dispatch signature");
  return { actual: instantiate(lowered), results: signature.results, units, view };
}

it("forwards the exact slice and length only while the live word proof holds", () => {
  for (const mode of ["flat", "cold"] as const) {
    const { actual, results, units } = viewFixture(mode);
    expect(results).toEqual([i32, units, i32, descriptor, i32, i32]);
    expect(actual.run(1)).toBe((mode === "flat" ? 65 : 90) + 13 + 7);
    expect(actual.publishedPosition()).toBe(42);
    expect(actual.positionLookups.value).toBe(0);
    // A getter cleared the proof even though the forwarded data argument is non-null.
    expect(actual.run(0)).toBe(90 + 5 + 3);
    expect(actual.publishedPosition()).toBe(7);
    expect(actual.independentWord(1)).toBe(90 + 2 + 4);
    expect(actual.positionLookups.value).toBe(1);
    expect(actual.independentDispatch()).toBe(128);
  }
});

it("keeps the original flat reference when projecting its fields is unsafe", () => {
  for (const mode of ["mutable", "overwrite", "extraRead", "sharedWrite"] as const) {
    const { actual, results, view } = viewFixture(mode);
    expect(results).toEqual([i32, view, i32, descriptor]);
    expect(actual.run(1)).toBe(65 + 13 + 7);
    expect(actual.run(0)).toBe(90 + 5 + 3);
  }
});

it("extends direct and tail calls from independent callers with a wrapped function type", () => {
  for (const op of ["call", "return_call"] as const) {
    const mod = fixture();
    const independent = mod.functions[7]!;
    const type = mod.types[independent.typeIdx];
    if (type?.kind !== "func") throw new Error("Missing independent signature");
    independent.typeIdx = mod.types.push({ kind: "sub", name: "$Independent", type, superType: null, final: true }) - 1;
    independent.body = [get(0), { op, funcIdx: 2 }];
    const forwarded = forwardAsciiWordValues(mod, [{ caller: 1, chain: [2, 3, 4, 5], firstUnitFrom: 0 }], [0]);
    expect(forwarded).not.toBe(mod);
    const actual = instantiate(forwarded);
    expect(actual.run(1)).toBe(21);
    expect(actual.independentWord(1)).toBe(6);
    expect(actual.positionLookups.value).toBe(1);
    expect(actual.independentWord(0)).toBe(8);
  }
});

it("declines the entire change when an affected caller has no function signature", () => {
  for (const typeIdx of [0, 999]) {
    const mod = fixture();
    mod.functions[7]!.typeIdx = typeIdx;
    expect(forwardAsciiWordValues(mod, [{ caller: 1, chain: [2, 3, 4, 5] }], [0])).toBe(mod);
  }
});

it("preserves the ABI of an entry exported by stable handle", () => {
  const mod = fixture();
  mod.funcOrdinalToPosition.push(3);
  mod.exports.push({ name: "word", desc: { kind: "func", index: STABLE_FUNC_BASE } });
  expect(forwardAsciiWordValues(mod, [{ caller: 1, chain: [2, 3, 4, 5] }], [0])).toBe(mod);
});

it("declines a dispatch clone containing a call to a changing entry", () => {
  const mod = fixture();
  const dispatch = mod.functions[0]!.body[0];
  if (dispatch?.op !== "block") throw new Error("Missing dispatch fixture");
  dispatch.body.unshift(n(0), call(2), { op: "drop" });
  expect(forwardAsciiWordValues(mod, [{ caller: 1, chain: [2, 3, 4, 5] }], [0])).toBe(mod);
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
    name: "ScannerOwner",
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

it("shares only a stable matching String guard on both live lookup edges", () => {
  for (const change of ["stable", "writer", "different", "unproved", "changedMask", "leafWriter", "leafCall"]) {
    const mod = fixture();
    const object = mod.types.length;
    mod.types.push({
      kind: "struct",
      name: "Prototype",
      fields: Array.from({ length: OBJECT_FIELD.flags + 1 }, (_, index) => ({
        name: "f" + index,
        type: index === OBJECT_FIELD.proto ? { kind: "eqref" as const } : i32,
        mutable: true,
      })),
    });
    const read = (index: number): NeutralInstr => ({ op: "global.get", index });
    const state = mod.globals.length;
    const parent = state + 1,
      base = parent + 1,
      hits = base + 1;
    const type = { kind: "ref" as const, typeIdx: object };
    const make = (proto: NeutralInstr): NeutralInstr[] => [
      proto,
      n(0),
      n(0),
      n(0),
      n(BUILTIN_GUARDED_FLAG),
      { op: "record.new", type: object },
    ];
    mod.globals.push(
      { name: "state", type: i32, mutable: true, init: [n(2)] },
      { name: "parent", type, mutable: false, init: make({ op: "object.null", type: object }) },
      { name: "prototype", type, mutable: false, init: make(read(parent)) },
      { name: "checks", type: i32, mutable: true, init: [n(0)] },
    );
    mod.exports.push({ name: "checks", desc: { kind: "global", index: hits } });
    const cast: NeutralInstr = { op: "object.as", type: object };
    for (const id of [0, 5]) {
      const fn = mod.functions[id]!;
      const top = fn.body[0];
      if (top?.op !== "block") throw Error("missing scanner body");
      const index = (id ? leafArity : 0) + fn.locals.length;
      fn.locals.push({ name: "originalStringMethods", type: i32 });
      top.body.splice(
        id ? 2 : 0,
        0,
        read(state),
        n(2),
        { op: "i32.eq" },
        {
          op: "if",
          blockType: { kind: "val", type: i32 },
          then: [
            read(base),
            cast,
            field(object, OBJECT_FIELD.flags),
            n(change === "changedMask" && id ? 1 : BUILTIN_GUARDED_FLAG),
            { op: "i32.and" },
            { op: "i32.eqz" },
            { op: "i32.eqz" },
            read(base),
            cast,
            field(object, OBJECT_FIELD.proto),
            read(change === "different" && id ? base : parent),
            cast,
            { op: "object.same" },
            { op: "i32.and" },
          ],
          else: [n(0)],
        },
        set(index),
      );
    }
    const invalidate =
      mod.functions.push({
        name: "invalidate",
        typeIdx: 2,
        exported: false,
        locals: [],
        body: [read(base), n(0), { op: "record.set", type: object, field: OBJECT_FIELD.flags }, n(0)],
      }) - 1;
    mod.exports.push({ name: "invalidate", desc: { kind: "func", index: invalidate } });
    if (change === "leafWriter" || change === "leafCall") {
      const leaf = mod.functions[5]!.body[0];
      if (leaf?.op !== "block") throw Error("missing word entry");
      const effect: NeutralInstr[] =
        change === "leafCall"
          ? [call(invalidate), { op: "drop" }]
          : [read(base), n(0), { op: "record.set", type: object, field: OBJECT_FIELD.flags }];
      leaf.body.splice(2, 0, ...effect);
    }
    const writes = new Set(change === "writer" ? [base] : []);
    const realm = change === "unproved" ? undefined : { dispatch: 0, writes };
    const site = [{ caller: 1, chain: [2, 3, 4, 5], realm }];
    const lowered = forwardAsciiWordValues(mod, site, [0], { state, object } as NativeReceiverSlots);
    // Instrument the leaf after selection. Each general path must still
    // execute its own prototype guard, even when dispatch supplied a value.
    walkInstructionDag(lowered.functions[5]!.body, (op) => {
      if (op.op === "if" && op.then[0]?.op === "global.get" && op.then[0].index === base)
        op.then.unshift(read(hits), n(1), { op: "i32.add" }, { op: "global.set", index: hits });
    });
    const actual = instantiate(lowered) as ReturnType<typeof instantiate> & {
      checks: WebAssembly.Global;
      invalidate: () => number;
    };
    expect(actual.run(1)).toBe(20);
    const first = change === "stable" ? 0 : 1;
    expect(actual.checks.value).toBe(first);
    expect(actual.run(0)).toBe(8);
    expect(actual.independentWord(1)).toBe(6);
    expect(actual.checks.value).toBe(first + 2);
    actual.invalidate();
    expect(actual.run(1)).toBe(change === "stable" ? 6 : 20);
    expect(actual.checks.value).toBe(first + 3);
  }
});

function wordEdge(routes: number[], accepted: number[]) {
  const dispatch: NeutralInstr[] = Array.from({ length: ASCII_TOKEN_REGION_BITMAP }, (_, index) => ({
    op: "global.get",
    index,
  }));
  const leaf = dispatch.slice(0, ASCII_WORD_ENTRY_BITMAP);
  leaf[ASCII_WORD_ENTRY_OPTIONS] = dispatch[operand("options")]!;
  leaf[ASCII_WORD_ENTRY_VERSION] = dispatch[operand("version")]!;
  const bitmap = (units: number[]) => {
    const words = Array<number>(ASCII_TOKEN_REGION_BITMAP_WORDS).fill(0);
    for (const c of units) words[c >>> 5] |= 1 << (c & 31);
    return words.map(n);
  };
  dispatch.push(...bitmap(routes));
  leaf.push(...bitmap(accepted));
  const edge = { cached: 2, result: 1, methods: [operand("forward"), operand("reader")] as const };
  const plan = (hash: (id: number) => number | undefined = (id) => id) =>
    wordEdgeProof(dispatch, leaf, edge, (op) => (op?.op === "global.get" ? op.index : undefined), hash);
  return { dispatch, leaf, plan };
}

it("proves the word entry masks, including an exception in any of the 128 positions", () => {
  for (let c = 0; c < 128; c++) {
    const accepted = c ^ 1;
    const edge = wordEdge([accepted, c], [accepted]).plan();
    expect(edge?.firstUnit?.exception).toBe(c);
    expect(edge?.body).toContainEqual(n(ASCII_TOKEN_REGION_WORD | c));
  }
  expect(wordEdge([65], [65, 66]).plan()?.firstUnit).toEqual({ exception: undefined });
  for (const routes of [[], [1], [1, 2, 65], [1, 65, 127]])
    expect(wordEdge(routes, [65]).plan()?.firstUnit).toBeUndefined();
  const { dispatch, leaf, plan } = wordEdge([65], [65]);
  leaf[ASCII_WORD_ENTRY_BITMAP] = get(0);
  expect(plan()?.firstUnit).toBeUndefined();
  leaf[ASCII_WORD_ENTRY_BITMAP] = n(0);
  dispatch.pop();
  expect(plan()?.firstUnit).toBeUndefined();
});

it("requires the same input and position keys and rejects writes that can alias them or the methods", () => {
  for (const field of ["input", "position"] as const) {
    const { leaf, plan } = wordEdge([65], [65]);
    leaf[operand(field)] = { op: "global.get", index: 99 };
    expect(plan()).toBeUndefined();
  }
  const { plan } = wordEdge([65], [65]);
  for (const write of ["position", "start"] as const)
    for (const read of ["input", "forward", "reader"] as const)
      expect(plan((id) => (id === operand(read) ? operand(write) : id))).toBeUndefined();
  expect(plan((id) => (id === operand("input") ? undefined : id))).toBeUndefined();
  const alias = plan((id) => (id === operand("version") ? operand("start") : id));
  expect(alias?.firstUnit).toBeDefined();
  expect(alias?.body).not.toContainEqual({ op: "i32.mul" });
});

it("advances only the private cursor on a live, accepted dispatch and leaves independent callers alone", () => {
  const plan = wordEdge([65, 127], [65]).plan()!;
  for (const route of [
    65,
    ASCII_TOKEN_REGION_WORD | 65,
    ASCII_TOKEN_REGION_WORD | 127,
    ASCII_TOKEN_REGION_PUNCTUATION,
  ]) {
    const mod = fixture();
    const dispatch = mod.functions[0]!.body[0],
      run = mod.functions[1]!,
      branch = run.body[5];
    if (dispatch?.op !== "block" || branch?.op !== "if") throw new Error("Missing word fixture");
    dispatch.body[dispatch.body.length - 2] = n(route);
    run.locals.push({ name: "cache", type: { kind: "eqref" } });
    branch.then.splice(
      0,
      1,
      get(0),
      { op: "if", blockType: empty, then: [n(1), { op: "integer.box" }, set(2)] },
      ...plan.body,
    );
    // The upper-bound check in the proof is dominated by the word branch.
    branch.then = [
      get(1),
      n(ASCII_TOKEN_REGION_WORD),
      { op: "i32.ge_u" },
      { op: "if", blockType: empty, then: branch.then },
    ];
    const site = { caller: 1, chain: [2, 3, 4, 5], firstUnitFrom: 0 };
    const actual = instantiate(forwardAsciiWordValues(mod, [site], [0]));
    if (route < ASCII_TOKEN_REGION_WORD) {
      expect(actual.run(1)).toBe(-1);
      expect(actual.publishedPosition()).toBe(7);
      continue;
    }
    expect(actual.run(1)).toBe(route === (ASCII_TOKEN_REGION_WORD | 65) ? 21 : 8);
    expect(actual.publishedPosition()).toBe(route === (ASCII_TOKEN_REGION_WORD | 65) ? 42 : 7);
    expect(actual.run(0)).toBe(8);
    expect(actual.publishedPosition()).toBe(7);
    expect(actual.independentWord(1)).toBe(6);
  }
});

it("requires every incoming dispatch to prove the first unit for a shared leaf", () => {
  for (const firstUnitFrom of [undefined, 8, 0]) {
    const mod = fixture();
    const other = mod.functions.push({ ...mod.functions[1]!, name: "other" }) - 1;
    const chain = [2, 3, 4, 5];
    const sites = [
      { caller: 1, chain, firstUnitFrom: 0 },
      { caller: other, chain, firstUnitFrom },
    ];
    const actual = instantiate(forwardAsciiWordValues(mod, sites, [0]));
    expect(actual.run(1)).toBe(firstUnitFrom === 0 ? 21 : 20);
  }
});
