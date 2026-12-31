// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  extendOwnDataRow,
  reserveOwnDataRow,
  startedOwnDataRows,
} from "../src/backend/wasmgc/startup/own-data-rows.js";
import type { StartedHeap, StartedValue } from "../src/backend/wasmgc/startup/started-heap.js";
import { gcProgram } from "../src/wasm/physical/neutral-to-gc.js";
import { expect, it } from "vitest";
import { inlineBoundFieldTests } from "../src/backend/wasmgc/program/literal-field-tests.js";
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
  const mode = mod.functions[8]!.locals.findIndex(({ name }) => name === "contextFieldMode");
  let modeReads = 0;
  let liveCallbackArms = 0,
    descriptorStores = 0,
    tables = 0;
  let originalRead = 0,
    originalSet = 0;
  walkInstructionDag(mod.functions[8]!.body, (op) => {
    if (op.op === "local.get" && op.index === mode) modeReads++;
    if (op === callback[0]) liveCallbackArms++;
    if (op.op === "record.set" && op.type === slots.propEntry) descriptorStores++;
    if (op.op === "sequence.length") tables++;
    if (op.op === "call" && op.funcIdx === 1) originalRead++;
    if (op.op === "call" && op.funcIdx === resources.ownSetter) originalSet++;
  });
  expect(modeReads).toBe(1);
  expect([tables, descriptorStores, liveCallbackArms, originalRead, originalSet]).toEqual([1, 1, 1, 1, 1]);
});

it("leaves a callback that branches to the original enclosing label in place", () => {
  const { mod, callback } = fixture();
  callback.push({ op: "br", depth: 0 });
  const original = mod.functions[8]!;
  specializeContextFields(mod, [8], resources);
  expect(mod.functions[8]).toBe(original);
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
function executableContext(
  keysKind:
    | "ordinary"
    | "collision"
    | "cached"
    | "row"
    | "unbound"
    | "proof"
    | "batch"
    | "ordinaryBatch"
    | "effectBatch" = "ordinary",
) {
  const batch = keysKind === "batch" || keysKind === "ordinaryBatch" || keysKind === "effectBatch";
  const proof = keysKind === "proof";
  const reserve = proof || keysKind === "row" || keysKind === "unbound";
  const { mod, callback, store } = fixture();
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
  const root = mod.types[object]!;
  if (reserve && root.kind === "struct") {
    root.role = "js-object";
    root.final = false;
    root.superTypeIdx = -1;
  }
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
  if (batch)
    mod.globals.push(
      { name: "activeView", type: nullable(map), mutable: true, init: [{ op: "object.null", type: map }] },
      { name: "batchOwner", type: nullable(object), mutable: true, init: [{ op: "object.null", type: object }] },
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
  stub(2, [anyref, anyref], i32, is(10));
  stub(3, [anyref], i32, [get(0), { op: "object.is", type: resources.closure }]);
  stub(4, [anyref, anyref, i32], i32, [...mark(1), ...is(10)]);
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
  if (keysKind === "ordinaryBatch" || keysKind === "effectBatch") {
    const guarded = store[7];
    if (guarded?.op !== "block") throw new Error("Missing write");
    const guard = [get(0), { op: "object.is", type: object } as const];
    stub(0, [anyref], i32, keysKind === "effectBatch" ? [...mark(8), ...guard] : guard);
    // A non-object reaches the original named setter. Both exits have
    // observable effects, including the success continuation on a hit.
    store.splice(
      7,
      1,
      get(10),
      call(0),
      branch(anyref, [...guarded.body, ...mark(7), nullRef], [...mark(6), nullRef]),
      { op: "drop" },
    );
  }
  callback.unshift(get(7));
  stub(9, [anyref], anyref, [
    get(0),
    { op: "object.is", type: resources.closure },
    check,
    ...mark(5),
    ...is(11),
    { op: "if", blockType: empty, then: [{ op: "unreachable" }] },
    nullRef,
  ]);
  const fn = mod.functions[8]!;
  const outer = fn.body.at(-1);
  if (outer?.op !== "if") throw new Error("Missing predicate branch");
  outer.then.push(...mark(6));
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
    // An accessor forces the original predicate. Its true arm must leave
    // both the store and the callback continuations untouched.
    ...cell(12, 2, [nullRef], [...is(10), n(flags.accessor), { op: "i32.mul" }]),
    ...is(10),
    {
      op: "if",
      blockType: empty,
      then: [global(6), n(0), global(2), global(1), n(0), make(entry), { op: "sequence.set", type: map }],
    },
    ...cell(
      collidingKeys ? [...is(5), branch(i32, [n(28)], [n(13)])] : 5,
      3,
      [...is(1), ...is(11), { op: "i32.or" }, branch(anyref, [make(resources.closure)], [nullRef])],
      proof ? [n(0)] : [...is(2), n(flags.accessor), { op: "i32.mul" }],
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
    ...(batch
      ? ([
          // Publish, retire, or replace the owner between the batch and this call.
          ...is(9),
          branch(
            nullable(map),
            [get(10), cast(object), { op: "record.get", type: object, field: 6 }],
            [{ op: "object.null", type: map }],
          ),
          { op: "global.set", index: 10 },
          ...is(9),
          branch(
            nullable(object),
            [get(10), cast(object)],
            [...is(15), branch(nullable(object), [get(0), cast(object)], [{ op: "object.null", type: object }])],
          ),
          { op: "global.set", index: 11 },
        ] satisfies NeutralInstr[])
      : []),
    ...(batch ? [...is(16), { op: "if", blockType: empty, then: [nullRef, set(10)] } as NeutralInstr] : []),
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
  if (proof) {
    mod.functions.push({
      name: "retire",
      typeIdx: mod.types.push({ kind: "func", params: [anyref], results: [] }) - 1,
      exported: false,
      locals: [],
      body: [],
    });
  }
  specializeContextFields(mod, [8], {
    ...resources,
    owner: object,
    ownSlot: () => 0,
    proof: batch
      ? {
          active: 10,
          predicates: new Set(),
          live: new Set(),
          store: { owner: 11, slots: new Set(), includeWrite: (slot) => slot === 0 },
        }
      : undefined,
    flagRetirement: proof ? { target: 10, owners: new Map() } : undefined,
  });
  expect(mod.functions[8]!.locals.some(({ name }) => name === "contextFieldMode")).toBe(true);
  if (keysKind === "row" || proof) {
    // Use real cells in displaced buckets. The ordinary hash hint would
    // miss, so this also detects a direct arm that never runs.
    const ops = mod.functions[8]!.body;
    const at = ops.findIndex((op) => op.op === "record.new" && op.type === object);
    const type = mod.types.length - 1;
    const shape = mod.types[type]!;
    expect(shape.kind === "struct" && shape.superTypeIdx === object).toBe(true);
    const reads = [12, 5, 10].flatMap((slot): NeutralInstr[] => [
      get(11),
      n(slot),
      { op: "sequence.get", type: map },
      { op: "object.non_null" },
    ]);
    if (proof) {
      // Model the evaluated startup heap. Mutations use the ordinary table
      // alias at bucket 5 while the reads use the original row reference.
      const bucket = (slot: number): NeutralInstr[] => [get(11), n(slot), { op: "sequence.get", type: map }];
      const current = bucket(5);
      const replace = (id: number, slot: number, ...value: NeutralInstr[]): NeutralInstr[] => [
        ...is(id),
        {
          op: "if",
          blockType: empty,
          then: [...bucket(slot), ...value, { op: "record.set", type: entry, field: PROP_ENTRY_FIELD.value }],
        },
      ];
      ops.splice(
        at,
        2,
        n(0),
        ...reads,
        make(type),
        set(0),
        ...is(2),
        {
          op: "if",
          blockType: empty,
          then: [
            ...current,
            n(flags.accessor),
            get(0),
            call(10),
            { op: "record.set", type: entry, field: PROP_ENTRY_FIELD.flags },
          ],
        },
        ...is(12),
        { op: "if", blockType: empty, then: [global(1), call(10)] },
        ...replace(13, 5, make(resources.closure)),
        ...replace(17, 5, global(resources.undefinedGlobal)),
        ...replace(18, 5, n(0), { op: "integer.box" }),
        ...replace(19, 12, global(resources.undefinedGlobal)),
        ...replace(20, 12, global(1)),
        ...is(14),
        { op: "if", blockType: empty, then: [get(0), call(10)] },
      );
      let tests = 0,
        casts = 0;
      walkInstructionDag(ops, (op) => {
        if (op.op === "object.as" && op.type === type) casts++;
        if (op.op === "record.get" && op.type === entry && op.field === PROP_ENTRY_FIELD.flags) tests++;
      });
      expect(casts).toBe(1); // The shared row supplies flags and all three cells.
      expect(tests).toBe(1); // Only the destination's writable check.
    } else ops.splice(at, 1, ...reads, make(type));
  }
  let hashes = 0,
    tableLengths = 0;
  walkInstructionDag(mod.functions[8]!.body, (op) => {
    if (op.op === "sequence.length") tableLengths++;
    if (op.op === "record.get" && op.type === slots.hashedString && op.field === HASHED_STRING_HASH_FIELD) hashes++;
  });
  expect(tableLengths).toBe(reserve ? 0 : 1);
  expect(hashes).toBe(keysKind === "cached" ? 1 : 0);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(mod))));
  return (id: number) => {
    (exports.mode as WebAssembly.Global).value = id;
    return (exports.probe as () => number)();
  };
}

it("uses the batch cell only for the checked receiver and resumes at the setter on a miss", () => {
  const probe = executableContext("batch");
  expect(probe(9)).toBe(0);
  expect(probe(15)).toBe(4);
  expect(probe(0)).toBe(4);
  expect(probe(2)).toBe(125);
  expect(probe(4)).toBe(1234);
  expect(probe(9)).toBe(0);
});

it("enters the ordinary-store continuation from a live batch, preserving both slow exits", () => {
  const probe = executableContext("ordinaryBatch");
  expect(probe(9)).toBe(7);
  expect(probe(15)).toBe(47);
  expect(probe(16)).toBe(6);
  expect(probe(4)).toBe(12347);
  expect(probe(1)).toBe(5);
  const effect = executableContext("effectBatch");
  expect(effect(9)).toBe(87);
  expect(effect(16)).toBe(86);
});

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

it("runs the original predicate and reads once if the reserved row was not materialized", () => {
  const probe = executableContext("unbound");
  expect(probe(0)).toBe(1234);
  expect(probe(2)).toBe(125);
  expect(probe(0)).toBe(1234);
});

it("exits the original true arm and propagates a trapping callback without continuing to the store", () => {
  const probe = executableContext("row");
  expect(probe(10)).toBe(16);
  expect(() => probe(11)).toThrow(WebAssembly.RuntimeError);
  expect(probe(1)).toBe(5);
  expect(probe(9)).toBe(0);
});

it("checks live cells after startup and takes the callback or original lookup exactly once", () => {
  const probe = executableContext("row");
  expect(probe(0)).toBe(4);
  expect(probe(1)).toBe(5);
  expect(probe(2)).toBe(125);
  expect(probe(4)).toBe(1234);
  expect(probe(9)).toBe(0);
});

it("shares the startup data guard until the owner retires and reloads current cell values", () => {
  const probe = executableContext("proof");
  expect(probe(0)).toBe(4);
  expect(probe(2)).toBe(125); // Accessor replacement calls the original getter exactly once.
  expect(probe(12)).toBe(4); // Retirement for an unrelated owner.
  expect(probe(13)).toBe(5); // Payload replacement selects the new callback.
  expect(probe(14)).toBe(1234); // The marker alone vetoes all three probes.
  expect(probe(17)).toBe(4); // An undefined callback goes directly to the assignment.
  expect(probe(18)).toBe(1234); // An unrelated primitive needs ordinary truthiness.
  expect(probe(19)).toBe(4); // An undefined condition skips the missing comparison cell.
  expect(probe(20)).toBe(1234); // A live non-null condition needs that missing cell.
  expect(() => probe(11)).toThrow(WebAssembly.RuntimeError);
  expect(probe(9)).toBe(0);
});

it("preserves shared cell identity and declines unmapped, invalid and oversized startup rows", () => {
  const m = neutralModule();
  const field = (type: ValType) => ({ name: "slot", mutable: true, type });
  m.types.push(
    { kind: "struct", name: "entry", fields: [field(anyref), field(anyref), field(i32)] },
    { kind: "array", name: "map", element: nullable(0), mutable: true },
    {
      kind: "struct",
      name: "base",
      role: "js-object",
      superTypeIdx: -1,
      final: false,
      fields: [field(anyref), field(nullable(1))],
    },
    { kind: "struct", name: "key", fields: [] },
  );
  for (const name of ["k", "j"])
    m.globals.push({ name, init: [{ op: "record.new", type: 3 }], mutable: false, type: anyref });
  expect(reserveOwnDataRow(m, 2, 0, [0, 0])).toBeUndefined();
  expect(reserveOwnDataRow(m, 2, 0, [1, 0])).toEqual({ type: 4, offset: 2 });
  expect(reserveOwnDataRow(m, 2, 0, [0, 1])).toBeUndefined();
  const program = gcProgram(m);
  const ref = (object: number): StartedValue => ({ kind: "object", object });
  const heap = (bits: number): StartedHeap => ({
    globals: new Map([
      [0, ref(0)],
      [1, ref(1)],
    ]),
    exports: [],
    functions: [],
    written: new Set(),
    objects: [
      { type: 3, values: [] },
      { type: 3, values: [] },
      { type: 0, values: [ref(1), ref(0), { kind: "number", value: bits }] },
      { type: 0, values: [ref(0), ref(1), { kind: "number", value: 0 }] },
      { type: 1, values: [ref(3), { kind: "null" }, ref(2)] },
      { type: 2, values: [{ kind: "null" }, ref(4)] },
    ],
  });
  const clean = heap(0);
  const guarded = { ...m, types: m.types.slice(0, 4), globals: [...m.globals], functions: [...m.functions] };
  guarded.types.push({ kind: "func", params: [anyref], results: [] });
  guarded.functions.push({ name: "retire", typeIdx: 4, exported: false, locals: [], body: [] });
  const plan = { target: 0, owners: new Map([[1, 0]]) };
  const writer = (body: NeutralInstr[]) => ({
    ...guarded,
    globals: [...guarded.globals],
    types: [...guarded.types],
    functions: [...guarded.functions, { ...guarded.functions[0]!, body }],
  });
  const change: NeutralInstr = { op: "record.set", type: 0, field: PROP_ENTRY_FIELD.flags };
  expect(reserveOwnDataRow(writer([get(1), call(0), change]), 2, 0, [1, 0], plan)).toEqual({ type: 5, offset: 2 });
  expect(reserveOwnDataRow(writer([change]), 2, 0, [1, 0], plan)).toEqual({ type: 5, offset: 2 });
  expect(reserveOwnDataRow(writer([get(0), call(0), change]), 2, 0, [1, 0], plan)?.retired).toBe(2);
  const previous = guarded.functions[0]!;
  expect(reserveOwnDataRow(guarded, 2, 0, [1, 0], plan)).toEqual({ type: 5, offset: 3, retired: 2 });
  expect(guarded.functions[0]).not.toBe(previous);
  expect(previous.body).toEqual([]);
  // Six objects and eleven slots cost 51 bytes, plus 6 for the two cells and 3 for retirement.
  const marked = gcProgram(guarded);
  expect(startedOwnDataRows(marked, clean, 59)).toBeUndefined();
  expect(startedOwnDataRows(marked, clean, 60)?.objects[5]?.values.slice(2)).toEqual([
    { kind: "number", value: 0 },
    ref(2),
    ref(3),
  ]);
  const alias = { ...clean, objects: [...clean.objects, clean.objects[5]!] };
  expect(startedOwnDataRows(marked, alias, 100)).toBeUndefined();
  const row = startedOwnDataRows(program, clean, 57)!;
  expect(row.objects[5]).toEqual({ type: 4, values: [{ kind: "null" }, ref(4), ref(2), ref(3)] });
  expect(row.objects[2]).toBe(clean.objects[2]);
  expect(clean.objects[5]!.type).toBe(2);
  expect(startedOwnDataRows(program, clean, 56)).toBeUndefined();
  // An i32 array costs three bytes for the object and four per element.
  const numeric = gcProgram({
    ...m,
    types: [...m.types, { kind: "array", name: "numbers", element: i32, mutable: true }],
  });
  const numbers = { type: 5, values: [{ kind: "number", value: 42 }] } as const;
  const mixed = { ...clean, objects: [...clean.objects, numbers] };
  expect(startedOwnDataRows(numeric, mixed, 63)).toBeUndefined();
  expect(startedOwnDataRows(numeric, mixed, 64)?.objects[5]).toEqual(row.objects[5]);
  for (const bits of [flags.tombstone, flags.accessor])
    expect(startedOwnDataRows(program, heap(bits), 100)).toBeUndefined();
  expect(startedOwnDataRows(program, { ...clean, globals: new Map([[0, ref(0)]]) }, 100)).toBeUndefined();
  // A second consumer can reuse an existing key and add optional columns.
  // Missing globals or accessors leave nullable cells, without disabling
  // the original mandatory shape. The input module remains untouched.
  const source = {
    ...m,
    globals: [
      ...m.globals,
      { name: "extra", type: anyref, mutable: false, init: [{ op: "record.new" as const, type: 3 }] },
    ],
  };
  const extended = extendOwnDataRow(source, 2, 0, [0, 2, 2])!;
  expect([...extended.columns]).toEqual([
    [0, 3],
    [2, 4],
  ]);
  const wider = gcProgram(extended.module);
  const optional = startedOwnDataRows(wider, clean, 60)!;
  expect(optional.objects[5]!.values.slice(-3)).toEqual([ref(2), ref(3), { kind: "null" }]);
  expect(startedOwnDataRows(wider, clean, 59)).toBeUndefined();
  expect(startedOwnDataRows(program, clean, 57)!.objects[5]).toEqual(row.objects[5]);
  for (const flag of [0, flags.accessor, flags.tombstone]) {
    const objects = [...clean.objects];
    objects[4] = { type: 1, values: [ref(3), ref(7), ref(2)] };
    objects.push({ type: 3, values: [] }, { type: 0, values: [ref(6), ref(1), { kind: "number", value: flag }] });
    const withExtra = { ...clean, globals: new Map(clean.globals).set(2, ref(6)), objects };
    expect(startedOwnDataRows(wider, withExtra, 100)!.objects[5]!.values.at(-1)).toEqual(
      flag ? { kind: "null" } : ref(7),
    );
  }
  program.globals.reverse();
  expect(
    startedOwnDataRows(
      program,
      {
        ...clean,
        globals: new Map([
          [0, ref(1)],
          [1, ref(0)],
        ]),
      },
      100,
    )?.objects[5],
  ).toEqual(row.objects[5]);
});

it("reuses startup columns for bound predicates and a value, with exact fallback on missing and retired cells", () => {
  const mod = neutralModule();
  const field = (type: ValType) => ({ name: "field", type, mutable: true });
  const make = (type: number): NeutralInstr => ({ op: "record.new", type });
  const { object, propMap: map, propEntry: entry, hashedString: key } = slots;
  const bool = slots.fieldTest!.boolean;
  mod.types.push(
    { kind: "func", params: [i32], results: [i32] },
    { kind: "struct", name: "entry", fields: [anyref, anyref, i32].map(field) },
    { kind: "array", name: "table", element: nullable(entry), mutable: true },
    {
      kind: "struct",
      name: "owner",
      role: "js-object",
      superTypeIdx: -1,
      final: false,
      fields: [anyref, nullable(map), i32, i32, i32].map(field),
    },
    { kind: "struct", name: "key", fields: [] },
    { kind: "struct", name: "boolean", fields: [field(i32)] },
  );
  for (let i = 0; i < 7; i++) mod.globals.push({ name: "key" + i, type: anyref, mutable: false, init: [make(key)] });
  mod.globals.push({ name: "state", type: i32, mutable: false, init: [n(BUILTIN_REALM_INITIALIZED)] });
  const stub = (params: ValType[], result: ValType, body: NeutralInstr[]) =>
    mod.functions.push({
      name: "stub" + mod.functions.length,
      exported: false,
      locals: [],
      body,
      typeIdx: mod.types.push({ kind: "func", params, results: [result] }) - 1,
    }) - 1;
  const binder = stub([anyref, anyref, i32, i32], anyref, [{ op: "unreachable" }]);
  const predicate = stub([anyref, nullable(key), i32], i32, [get(2)]);
  const value = stub([anyref, nullable(key), i32], anyref, [get(2), make(bool)]);
  const truth = stub([anyref], i32, [{ op: "unreachable" }]);
  const site = (k: number, target: number): NeutralInstr[] => [
    get(1),
    n(0),
    { op: "sequence.get", type: map },
    { op: "record.get", type: entry, field: PROP_ENTRY_FIELD.value },
    tee(2),
    nil,
    branch(anyref, [get(3), global(0), n(0), n(0), call(binder)], [get(2)]),
    set(3),
    get(3),
    global(k),
    cast(key),
    n(100),
    call(target),
  ];
  const sum: NeutralInstr = { op: "i32.add" };
  const probe =
    mod.functions.push({
      name: "probe",
      typeIdx: 0,
      exported: true,
      locals: [nullable(map), anyref, anyref, nullable(entry)].map((type) => ({ name: "local", type })),
      body: [
        ...site(1, predicate),
        ...site(2, predicate),
        sum,
        ...site(3, predicate),
        sum,
        ...site(4, value),
        cast(bool),
        { op: "record.get", type: bool, field: 0 },
        sum,
      ],
    }) - 1;
  mod.exports.push({ name: "probe", desc: { kind: "func", index: probe } });
  const row = reserveOwnDataRow(mod, object, entry, [1])!;
  const lowered = inlineBoundFieldTests(
    mod,
    { ...slots, fieldTest: { boolean: bool, truth } },
    binder,
    predicate,
    value,
  );
  const fn = lowered.functions[probe]!;
  // Recreate a started object with the descriptor reachable through an
  // alias. The combiner must keep it live, including null and stale flags.
  const is = (mode: number): NeutralInstr[] => [get(0), n(mode), { op: "i32.eq" }];
  const cell = (k: number): NeutralInstr[] => [global(k), n(1), make(bool), n(0), make(entry)];
  const header: NeutralInstr[] = [global(0), { op: "object.null", type: map }, n(4), n(0), n(0)];
  fn.body.unshift(
    ...cell(4),
    set(4),
    global(0),
    ...is(1),
    branch(
      anyref,
      [...header, make(object)],
      [
        ...header,
        ...cell(1),
        ...cell(2),
        ...cell(3),
        ...is(2),
        branch(nullable(entry), [{ op: "object.null", type: entry }], [get(4)]),
        make(row.type),
      ],
    ),
    n(0),
    make(entry),
    { op: "sequence.new_fixed", type: map, length: 1 },
    set(1),
    get(4),
    get(0),
    { op: "record.set", type: entry, field: PROP_ENTRY_FIELD.flags },
    get(4),
    ...is(3),
    { op: "i32.eqz" },
    make(bool),
    { op: "record.set", type: entry, field: PROP_ENTRY_FIELD.value },
  );
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(lowered))));
  const run = exports.probe as (mode: number) => number;
  expect(run(0)).toBe(4);
  expect(run(1)).toBe(400);
  expect(run(2)).toBe(103);
  expect(run(3)).toBe(3);
  expect(run(flags.accessor)).toBe(103);
  expect(run(flags.tombstone)).toBe(103);
});
