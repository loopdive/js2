// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { specializeContextFields } from "../src/backend/wasmgc/program/context-fields.js";
import type { NativeReceiverSlots } from "../src/backend/wasmgc/program/receiver-layout-bodies.js";
import {
  localGet as get,
  localSet as set,
  localTee as tee,
  i32Const as n,
} from "../src/runtime/wasmgc/values/emit-idioms.js";
import { PROP_ENTRY_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { COMPARABLE_OBJECT } from "../src/wasm/model/neutral-instructions.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { BUILTIN_REALM_INITIALIZED } from "../src/runtime/wasmgc/values/builtin-function-bodies.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../src/runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { HASHED_STRING_HASH_FIELD } from "../src/runtime/wasmgc/values/string-layouts.js";
import { nativeStringLiteralHash } from "../src/shared/contracts/ordinary-record-layout.js";
import type { ValType } from "../src/wasm/model/instructions.js";
import { emitGc, neutralModule, nullable } from "./helpers/neutral-programs.js";

const anyref = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
const empty = { kind: "empty" } as const;
const branch = (type: ValType, then: NeutralInstr[], alternate: NeutralInstr[]): NeutralInstr => ({
  op: "if",
  blockType: { kind: "val", type },
  then,
  else: alternate,
});
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const global = (index: number): PlainInstr => ({ op: "global.get", index });
const cast = (typeIdx: number): NeutralInstr => ({ op: "object.as", type: typeIdx });
const nil = { op: "object.is_null" } as const;
const slots: NativeReceiverSlots = {
  object: 3,
  propMap: 2,
  propEntry: 1,
  hashedString: 4,
  fieldTest: { truth: 3, boolean: 5 },
  state: 7,
  receiver: 0,
  initialize: 0,
  createWithPrototype: 0,
  findOwn: 0,
  insert: 0,
  grow: 0,
  initializers: [],
};
const resources = {
  slots,
  fused: 1,
  identity: 2,
  undefinedGlobal: 0,
  closure: 6,
  owner: 7,
  resolved: 6,
  readers: { predicate: 4, value: 5 },
  moduleBinder: 6,
  ownSetter: 7,
};

function fixture() {
  const mod = neutralModule();
  mod.types.push({ kind: "func", params: [], results: [anyref] });
  const globals = Array.from({ length: 8 }, (_, i) => ({
    name: "key" + i,
    type: anyref,
    mutable: false,
    init: [{ op: "record.new" as const, type: slots.hashedString }],
  }));
  mod.globals.push(
    ...globals.slice(0, 6),
    {
      name: "module",
      type: { kind: "ref", typeIdx: slots.propMap },
      mutable: false,
      init: [global(0), n(1), { op: "sequence.new", type: slots.propMap }],
    },
    ...globals.slice(7),
  );
  for (let i = 0; i < 10; i++)
    mod.functions.push({
      name: "f" + i,
      typeIdx: 0,
      exported: false,
      locals: Array.from({ length: 12 }, (_, j) => ({ name: "v" + j, type: anyref })),
      body: [],
    });
  const compare: NeutralInstr[] = [
    global(1),
    set(3),
    global(6),
    n(0),
    { op: "sequence.get", type: slots.propMap },
    { op: "record.get", type: slots.propEntry, field: PROP_ENTRY_FIELD.value },
    tee(4),
    nil,
    branch(anyref, [get(3), global(2), n(1), n(0), call(6)], [get(4)]),
    set(5),
    get(1),
    get(5),
    call(2),
  ];
  const callback: NeutralInstr[] = [call(9), { op: "drop" }];
  const store: NeutralInstr[] = [
    global(5),
    set(8),
    get(0),
    global(4),
    n(1),
    call(1),
    set(9),
    {
      op: "block",
      blockType: empty,
      body: [get(10), get(8), get(9), get(10), global(5), cast(slots.hashedString), n(0), call(7), { op: "drop" }],
    },
  ];
  const callbackTest: NeutralInstr[] = [
    get(0),
    global(3),
    cast(slots.hashedString),
    n(1),
    call(5),
    tee(6),
    set(7),
    get(6),
    call(3),
    { op: "if", blockType: empty, then: callback, else: store },
  ];
  mod.functions[8]!.body = [
    get(0),
    global(2),
    cast(slots.hashedString),
    n(1),
    call(4),
    set(2),
    get(2),
    branch(i32, compare, [get(2)]),
    { op: "if", blockType: empty, then: [], else: callbackTest },
  ];
  return { mod, compare, callback, store, callbackTest };
}

it("shares the property table and callback continuation while retaining all originals on miss", () => {
  const { mod, callback } = fixture();
  specializeContextFields(mod, [8], resources);
  expect(mod.functions[8]!.locals.some(({ name }) => name === "contextFieldMode")).toBe(true);
  let liveCallbackArms = 0,
    descriptorStores = 0,
    tables = 0;
  let originalRead = 0,
    originalSet = 0;
  walkInstructionDag(mod.functions[8]!.body, (op) => {
    if (op.op === "if" && op.then === callback) liveCallbackArms++;
    if (op.op === "record.set" && op.type === slots.propEntry) descriptorStores++;
    if (op.op === "sequence.length") tables++;
    if (op.op === "call" && op.funcIdx === 1) originalRead++;
    if (op.op === "call" && op.funcIdx === resources.ownSetter) originalSet++;
  });
  expect([tables, descriptorStores, liveCallbackArms, originalRead, originalSet]).toEqual([1, 1, 1, 1, 1]);
});

it("rejects aliases, out-of-bounds slots and nonliteral keys before moving reads", () => {
  for (const change of ["previous", "scratch", "callback", "destination", "slot", "literal"] as const) {
    const { mod, compare, callbackTest, store } = fixture();
    if (change === "previous") compare[10] = get(4);
    if (change === "scratch") {
      callbackTest[5] = tee(0);
      callbackTest[7] = get(0);
    }
    if (change === "callback") callbackTest[6] = set(0);
    if (change === "destination") store[1] = set(0);
    if (change === "slot") mod.globals[6]!.init[1] = n(0);
    if (change === "literal") mod.globals[4]!.init = [{ op: "object.null", type: COMPARABLE_OBJECT }];
    const original = mod.functions[8]!.body;
    specializeContextFields(mod, [8], resources);
    expect(mod.functions[8]!.body).toBe(original);
  }
});

// Run the actual rewritten branch. The decimal trace records the original
// predicate, callback lookup, RHS read, setter and callback in that order.
function executableContext(keysKind: "ordinary" | "collision" | "cached" = "ordinary") {
  const { mod, callback } = fixture();
  const field = (type: ValType) => ({ name: "field", type, mutable: true });
  const make = (type: number): NeutralInstr => ({ op: "record.new", type });
  const nullRef: NeutralInstr = { op: "object.null", type: COMPARABLE_OBJECT };
  const entry = slots.propEntry,
    map = slots.propMap,
    object = slots.object;
  const mode = 8,
    trace = 9;
  const is = (id: number): NeutralInstr[] => [global(mode), n(id), { op: "i32.eq" }];
  const mark = (id: number): NeutralInstr[] => [
    global(trace),
    n(10),
    { op: "i32.mul" },
    n(id),
    { op: "i32.add" },
    { op: "global.set", index: trace },
  ];
  mod.types[0] = { kind: "array", name: "chars", element: { kind: "i16" }, mutable: true };
  mod.types.push(
    { kind: "struct", name: "entry", fields: [field({ kind: "eqref" }), field(anyref), field(i32)] },
    { kind: "array", name: "table", element: nullable(entry), mutable: true },
    { kind: "struct", name: "object", fields: [anyref, nullable(map), i32, i32, i32, i32, nullable(map)].map(field) },
    { kind: "struct", name: "key", fields: [i32, i32, nullable(0), i32, i32, anyref, anyref, anyref].map(field) },
    { kind: "struct", name: "boolean", fields: [field(i32)] },
    { kind: "struct", name: "closure", fields: [] },
  );
  // a, b and k have the same buckets after doubling from 16 to 32.
  // q collides with a at capacity 16 and moves to bucket 28 at 32.
  const collidingKeys = keysKind === "collision";
  const keys = ["z", "q", "a", collidingKeys ? "q" : "b", "k", "x"];
  for (const [i, text] of keys.entries()) {
    mod.globals[i]!.type = nullable(slots.hashedString);
    mod.globals[i]!.init = [
      n(1),
      n(0),
      n(text.charCodeAt(0)),
      { op: "sequence.new_fixed", type: 0, length: 1 },
      n(nativeStringLiteralHash(text)),
      n(keysKind === "cached" && i === 3 ? 1 : 0), // A prefilled slot hint makes just one initializer noncanonical.
      nullRef,
      nullRef,
      nullRef,
      make(slots.hashedString),
    ];
  }
  mod.globals[6]!.init[0] = { op: "object.null", type: entry };
  mod.globals[7] = { name: "realm", type: i32, mutable: false, init: [n(BUILTIN_REALM_INITIALIZED)] };
  mod.globals.push(
    { name: "mode", type: i32, mutable: true, init: [n(0)] },
    { name: "trace", type: i32, mutable: true, init: [n(0)] },
  );
  mod.exports.push(
    { name: "mode", desc: { kind: "global", index: mode } },
    { name: "probe", desc: { kind: "func", index: 8 } },
  );
  const stub = (id: number, params: ValType[], result: ValType, body: NeutralInstr[]) => {
    mod.functions[id]!.typeIdx = mod.types.push({ kind: "func", params, results: [result] }) - 1;
    mod.functions[id]!.body = body;
  };
  const check: NeutralInstr = { op: "if", blockType: empty, then: [], else: [{ op: "unreachable" }] };
  stub(0, [], i32, [n(0)]);
  stub(1, [anyref, anyref, i32], anyref, [...mark(3), global(1)]);
  stub(2, [anyref, anyref], i32, [n(0)]);
  stub(3, [anyref], i32, [get(0), { op: "object.is", type: resources.closure }]);
  stub(4, [anyref, anyref, i32], i32, [...mark(1), n(0)]);
  stub(5, [anyref, anyref, i32], anyref, [...mark(2), ...is(2), branch(anyref, [make(resources.closure)], [nullRef])]);
  stub(6, [anyref, anyref, i32, i32], anyref, [nullRef]);
  stub(7, [anyref, anyref, anyref, anyref, anyref, i32], i32, [
    get(2),
    cast(COMPARABLE_OBJECT),
    global(1),
    { op: "object.same" },
    check,
    ...mark(4),
    n(1),
  ]);
  callback.unshift(get(7));
  stub(9, [anyref], anyref, [get(0), { op: "object.is", type: resources.closure }, check, ...mark(5), nullRef]);
  const fn = mod.functions[8]!;
  fn.locals[2]!.type = i32;
  fn.locals[11]!.type = nullable(map);
  const cell = (
    at: number | NeutralInstr[],
    key: number,
    value: NeutralInstr[],
    bits: NeutralInstr[],
  ): NeutralInstr[] => [
    get(11),
    ...(typeof at === "number" ? [n(at)] : at),
    global(key),
    ...value,
    ...bits,
    make(entry),
    { op: "sequence.set", type: map },
  ];
  // The destination's view and ordinary table share one descriptor. A missing
  // view forces only the store to resume, without evaluating the RHS again.
  const target: NeutralInstr[] = [get(11), n(7), { op: "sequence.get", type: map }];
  stub(8, [], i32, [
    n(0),
    { op: "global.set", index: trace },
    ...is(5),
    branch(i32, [n(32)], [n(16)]),
    { op: "sequence.new_default", type: map },
    set(11),
    ...cell(12, 2, [nullRef], [n(0)]),
    ...cell(
      collidingKeys ? [...is(5), branch(i32, [n(28)], [n(13)])] : 5,
      3,
      [...is(1), branch(anyref, [make(resources.closure)], [nullRef])],
      [...is(2), n(flags.accessor), { op: "i32.mul" }],
    ),
    ...cell(
      10,
      4,
      [global(1)],
      [
        ...is(4),
        n(flags.tombstone),
        { op: "i32.mul" },
        ...is(1),
        n(flags.accessor),
        { op: "i32.mul" },
        { op: "i32.or" },
      ],
    ),
    ...is(7),
    {
      op: "if",
      blockType: empty,
      then: [get(11), n(10), { op: "object.null", type: entry }, { op: "sequence.set", type: map }],
    },
    ...is(3),
    { op: "if", blockType: empty, then: [...cell(12, 1, [nullRef], [n(0)]), ...cell(13, 2, [nullRef], [n(0)])] },
    ...is(6),
    {
      op: "if",
      blockType: empty,
      then: [
        n(8),
        { op: "sequence.new_default", type: map },
        set(11),
        ...cell(4, 2, [nullRef], [n(0)]),
        ...cell(5, 3, [nullRef], [n(0)]),
        ...cell(2, 4, [global(1)], [n(0)]),
      ],
    },
    ...is(8),
    { op: "if", blockType: empty, then: [n(0), { op: "sequence.new_default", type: map }, set(11)] },
    nullRef,
    get(11),
    n(3),
    n(0),
    n(0),
    n(3),
    get(11),
    make(object),
    set(0),
    n(8),
    { op: "sequence.new_default", type: map },
    set(11),
    ...cell(7, 5, [nullRef], [n(flags.writable)]),
    nullRef,
    get(11),
    n(1),
    n(0),
    n(0),
    n(1),
    ...is(9),
    branch(
      nullable(map),
      [...target, { op: "sequence.new_fixed", type: map, length: 1 }],
      [{ op: "object.null", type: map }],
    ),
    make(object),
    set(10),
    ...fn.body,
    ...is(9),
    {
      op: "if",
      blockType: empty,
      then: [
        ...target,
        { op: "record.get", type: entry, field: PROP_ENTRY_FIELD.value },
        cast(COMPARABLE_OBJECT),
        global(1),
        { op: "object.same" },
        check,
      ],
    },
    global(trace),
  ]);
  specializeContextFields(mod, [8], { ...resources, owner: object, ownSlot: () => 0 });
  expect(mod.functions[8]!.locals.some(({ name }) => name === "contextFieldMode")).toBe(true);
  let hashes = 0;
  walkInstructionDag(mod.functions[8]!.body, (op) => {
    if (op.op === "record.get" && op.type === slots.hashedString && op.field === HASHED_STRING_HASH_FIELD) hashes++;
  });
  expect(hashes).toBe(keysKind === "cached" ? 1 : 0);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(mod))));
  return (id: number) => {
    (exports.mode as WebAssembly.Global).value = id;
    return (exports.probe as () => number)();
  };
}

it("masks constant hashes with the live table length and resumes the callback or store exactly once", () => {
  const probe = executableContext();
  expect(probe(0)).toBe(4);
  expect(probe(1)).toBe(5); // The callback bypasses the third field, which is an accessor.
  expect(probe(2)).toBe(125); // An accessor supplies the callback on the slow path.
  expect(probe(3)).toBe(1234); // A different key displaced the expected entry.
  expect(probe(4)).toBe(1234); // A tombstone retains the old key and value.
  expect(probe(5)).toBe(4); // The table grew, all three indices still match.
  expect(probe(6)).toBe(4); // On an eight-cell table a and k each move to a smaller index.
  expect(probe(7)).toBe(1234); // A missing own cell must resume general lookup.
  expect(probe(8)).toBe(1234); // Guard the empty table before subtracting one.
  expect(probe(9)).toBe(0); // The direct store was observed through the ordinary table.
  expect(probe(0)).toBe(4);
});

it("falls back on a collision but hits when growth separates the keys", () => {
  const probe = executableContext("collision");
  expect(probe(0)).toBe(1234);
  expect(probe(5)).toBe(4);
  expect(probe(0)).toBe(1234);
});

it("keeps just the noncanonical key's runtime hash load", () => {
  const probe = executableContext("cached");
  expect(probe(0)).toBe(4);
  expect(probe(2)).toBe(125);
});
