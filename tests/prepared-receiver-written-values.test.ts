// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import type { NativeReceiverSlots } from "../src/backend/wasmgc/program/receiver-layout-bodies.js";
import { passReceiverWrittenValues } from "../src/backend/wasmgc/program/receiver-written-values.js";
import {
  localGet as get,
  localSet as set,
  localTee as tee,
  i32Const as n,
} from "../src/runtime/wasmgc/values/emit-idioms.js";
import { PROP_ENTRY_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import type { ValType } from "../src/wasm/model/instructions.js";
import type { PhysicalModuleStorage } from "../src/wasm/physical/module-reservations.js";
import { COMPARABLE_OBJECT, SMALL_INTEGER } from "../src/wasm/model/neutral-instructions.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { emitGc, neutralModule } from "./helpers/neutral-programs.js";

const anyref = { kind: "anyref" } as const;
const result = { kind: "val", type: anyref } as const;
const slots: NativeReceiverSlots = {
  object: 2,
  propMap: 3,
  propEntry: 4,
  hashedString: 5,
  state: 0,
  receiver: 0,
  initialize: 0,
  createWithPrototype: 0,
  findOwn: 0,
  insert: 0,
  grow: 0,
  initializers: [],
};

const group = 0,
  binder = 1,
  dispatcher = 2,
  bridge = 3,
  entry = 4,
  caller = 5;
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });

function boundRead(receiver: number, view: number, scratch: number, key: number, slot = 0): NeutralInstr[] {
  return [
    get(view),
    n(slot),
    { op: "sequence.get", type: slots.propMap },
    { op: "record.get", type: slots.propEntry, field: PROP_ENTRY_FIELD.value },
    { op: "local.tee", index: scratch },
    { op: "object.is_null" },
    {
      op: "if",
      blockType: result,
      then: [get(receiver), { op: "global.get", index: key }, n(1), n(slot), call(binder)],
      else: [get(scratch)],
    },
  ];
}

function fixture() {
  const miss: NeutralInstr[] = [get(3)];
  const recover: NeutralInstr = {
    op: "if",
    blockType: result,
    then: miss,
    else: [get(3)],
  };
  const tagMiss: NeutralInstr = { op: "br_if", depth: 0 };
  const checked: NeutralInstr = {
    op: "block",
    blockType: { kind: "empty" },
    body: [
      get(1),
      { op: "object.is", type: 5 },
      { op: "i32.eqz" },
      tagMiss,
      get(1),
      { op: "object.as", type: 5 },
      { op: "record.get", type: 5, field: 0 },
      n(1),
      { op: "i32.ne" },
      tagMiss,
      get(0),
      get(2),
      call(entry),
      { op: "return" },
    ],
  };
  const bodies: NeutralInstr[][] = [
    [],
    [],
    [],
    [checked, get(0), get(1), call(dispatcher)],
    [...boundRead(0, 1, 2, 1), { op: "return" }],
    [
      get(0),
      get(1),
      get(2),
      call(group),
      set(3),
      get(3),
      { op: "object.is_null" },
      recover,
      set(4),
      get(0),
      ...boundRead(0, 5, 6, 2),
      get(5),
      call(bridge),
    ],
  ];
  const mod: PhysicalModuleStorage = {
    types: [
      { kind: "func", params: [anyref, anyref, anyref], results: [anyref] },
      { kind: "func", params: [anyref, anyref], results: [anyref] },
    ],
    functions: bodies.map((body, i) => ({
      name: "method" + i,
      typeIdx: i === entry ? 1 : 0,
      exported: false,
      locals: Array.from({ length: i === entry ? 1 : i === caller ? 4 : 0 }, (_, j) => ({
        name: "l" + j,
        type: anyref,
      })),
      body,
    })),
    imports: [],
    globals: [],
    tags: [],
    tables: [],
    exports: [],
    elements: [],
    stringPool: [],
    memories: [],
    dataSegments: [],
    declaredFuncRefs: [],
    funcOrdinalToPosition: [],
  };
  const apply = () =>
    passReceiverWrittenValues(
      mod,
      slots,
      binder,
      new Map([[group, [0, 1]]]),
      new Map([[bridge, { entry, receiver: 0, call: 12 }]]),
    );
  return { mod, apply, miss };
}

it("forwards the written value only with both the write and the method-cache proofs", () => {
  const { mod, apply } = fixture();
  const added = apply()?.get(entry);
  if (added === undefined) throw new Error("Missing written-value entry");
  const specialized = mod.functions.length - 1;
  expect(mod.functions[caller]!.body.slice(-8)).toEqual([
    get(2),
    get(3),
    { op: "object.is_null" },
    get(6),
    { op: "object.is_null" },
    { op: "i32.or" },
    { op: "i32.eqz" },
    call(specialized),
  ]);
  expect(mod.functions[specialized]!.body.at(-1)).toEqual(call(dispatcher));
  expect(mod.functions[added]!.body[0]).toEqual(get(3));
  expect(mod.functions[added]!.body[1]).toMatchObject({
    op: "if",
    then: [get(2)],
    else: boundRead(0, 1, 4, 1),
  });
  expect(mod.functions[entry]!.body.slice(-3)).toEqual([
    { op: "object.null", type: COMPARABLE_OBJECT },
    n(0),
    call(added),
  ]);
});

it("keeps local copies before a forwarded read and rejects writes to the receiver or view", () => {
  for (const destination of [0, 1, 2, 3]) {
    const { mod, apply } = fixture();
    const fn = mod.functions[entry]!;
    fn.locals.push({ name: "copy", type: anyref });
    fn.body.unshift(get(0), set(destination));
    const added = apply()?.get(entry);
    if (destination !== 3) {
      expect(added).toBeUndefined();
      expect(mod.functions[caller]!.body.at(-1)).toEqual(call(bridge));
    } else {
      expect(mod.functions[added!]!.body.slice(0, 4)).toMatchObject([
        get(0),
        set(5),
        get(3),
        { op: "if", then: [get(2)], else: boundRead(0, 1, 4, 1) },
      ]);
    }
  }
});

it("keeps the original call when an effect, reassignment, or different receiver invalidates the proof", () => {
  for (const change of ["reassign", "observe", "caller effect", "callee effect", "receiver"] as const) {
    const { mod, apply, miss } = fixture();
    if (change === "reassign") miss.unshift(get(1), set(3));
    if (change === "observe") mod.functions[entry]!.body.splice(-1, 0, get(2), { op: "drop" });
    if (change === "caller effect") mod.functions[caller]!.body.splice(-2, 0, call(dispatcher));
    if (change === "callee effect") mod.functions[entry]!.body.unshift(get(0), call(dispatcher), { op: "drop" });
    if (change === "receiver") mod.functions[caller]!.body[9] = get(1);
    expect(apply()?.size ?? 0).toBe(0);
    expect(mod.functions[caller]!.body.at(-1)).toEqual(call(bridge));
  }
});

function readPairFixture(nestedEffect: boolean) {
  const mod = neutralModule();
  const ref = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });
  const i32 = { kind: "i32" } as const;
  const empty = { kind: "empty" } as const;
  const nil: NeutralInstr = { op: "object.null", type: COMPARABLE_OBJECT };
  const boxed = (v: number): NeutralInstr[] => [n(v), { op: "integer.box" }];
  const unbox: NeutralInstr[] = [{ op: "object.as", type: SMALL_INTEGER }, { op: "integer.unbox" }];
  const readGlobal = (index: number): PlainInstr => ({ op: "global.get", index });
  const tag = (v: number): NeutralInstr[] => [n(v), { op: "record.new", type: 5 }];
  const branch = (type: ValType, then: NeutralInstr[], alternate: NeutralInstr[]): NeutralInstr => ({
    op: "if",
    blockType: { kind: "val", type },
    then,
    else: alternate,
  });
  const sig = (params: ValType[], results: ValType[]) => ({ kind: "func" as const, params, results });
  const entryType = 6,
    bridgeType = 7,
    binderType = 8,
    dispatcherType = 9,
    probeType = 10,
    checkType = 11,
    boxType = 12,
    effectType = 13;
  const inner = 6,
    innerBridge = 7,
    outer = 8,
    check = 9,
    box = 10,
    effect = 11;
  mod.types.push(
    { kind: "struct", fields: [] },
    { kind: "struct", fields: [] },
    { kind: "struct", fields: [] },
    { kind: "array", element: ref(slots.propEntry), mutable: true },
    {
      kind: "struct",
      fields: [
        { type: anyref, mutable: false },
        { type: anyref, mutable: true },
      ],
    },
    { kind: "struct", fields: [{ type: i32, mutable: false }] },
    sig([ref(5), anyref, ref(slots.propMap)], [anyref]),
    sig([anyref, anyref, ref(slots.propMap)], [anyref]),
    sig([anyref, anyref, i32, i32], [anyref]),
    sig([anyref, anyref], [anyref]),
    sig([i32, i32], [i32]),
    sig([anyref], [i32]),
    sig([i32], [anyref]),
    sig([], []),
  );
  const log = 4,
    active = 5;
  for (let i = 0; i < 4; i++) mod.globals.push({ name: "key" + i, type: ref(5), mutable: false, init: tag(i) });
  mod.globals.push(
    { name: "log", type: i32, mutable: true, init: [n(0)] },
    { name: "active", type: ref(slots.propMap), mutable: true, init: [{ op: "object.null", type: slots.propMap }] },
  );
  const saveGlobal = (index: number): PlainInstr => ({ op: "global.set", index });
  const mutate = (slot: number, value: number): NeutralInstr[] => [
    readGlobal(active),
    n(slot),
    { op: "sequence.get", type: slots.propMap },
    ...boxed(value),
    { op: "record.set", type: slots.propEntry, field: PROP_ENTRY_FIELD.value },
  ];
  const makeFn = (name: string, typeIdx: number, body: NeutralInstr[], localTypes: ValType[] = []) => ({
    name,
    typeIdx,
    body,
    exported: false,
    locals: localTypes.map((type, i) => ({ name: "tmp" + i, type })),
  });
  const modeIs = (local: number, value: number): NeutralInstr[] => [get(local), n(value), { op: "i32.eq" }];
  const invoke = (at: number, id: number, replace: number): NeutralInstr[] => [
    {
      op: "block",
      blockType: empty,
      body: [
        get(1),
        { op: "object.is", type: 5 },
        { op: "i32.eqz" },
        { op: "br_if", depth: 0 },
        get(1),
        { op: "object.as", type: 5 },
        { op: "record.get", type: 5, field: 0 },
        n(id),
        { op: "i32.ne" },
        { op: "br_if", depth: 0 },
        get(1),
        { op: "object.as", type: 5 },
        get(0),
        get(2),
        call(at),
        { op: "return" },
      ],
    },
    get(0),
    get(1),
    call(replace),
  ];
  const prefix: NeutralInstr[] = [...boundRead(1, 2, 3, 0), set(4), ...boundRead(1, 2, 3, 1, 1), set(5)];
  const send = (slot: number, target: number, intervene = false): NeutralInstr[] => [
    get(1),
    ...boundRead(1, 2, 3, slot, slot),
    ...(intervene ? [call(effect)] : []),
    get(2),
    call(target),
  ];
  mod.functions.push(
    makeFn("reserved", effectType, []),
    makeFn("binder", binderType, [
      readGlobal(log),
      n(10),
      { op: "i32.mul" },
      get(3),
      n(1),
      { op: "i32.add" },
      { op: "i32.add" },
      saveGlobal(log),
      ...modeIs(3, 0),
      branch(
        anyref,
        [...mutate(1, 25), ...boxed(10)],
        [
          ...modeIs(3, 1),
          branch(
            anyref,
            [...mutate(0, 40), ...boxed(20)],
            [...modeIs(3, 2), branch(anyref, [...mutate(0, 30), ...tag(1)], [...mutate(0, 50), ...tag(2)])],
          ),
        ],
      ),
    ]),
    makeFn("dispatcher", dispatcherType, boxed(99)),
    makeFn("middleBridge", bridgeType, invoke(entry, 1, dispatcher)),
    makeFn("middle", entryType, [...prefix, ...send(3, innerBridge)], [anyref, anyref, anyref]),
    makeFn("unused", effectType, []),
    makeFn(
      "inner",
      entryType,
      [
        get(1),
        call(check),
        set(6),
        ...prefix,
        get(4),
        ...unbox,
        get(5),
        ...unbox,
        { op: "i32.add" },
        { op: "integer.box" },
      ],
      [anyref, anyref, anyref, i32],
    ),
    makeFn("innerBridge", bridgeType, invoke(inner, 2, dispatcher)),
    makeFn("outer", entryType, [...prefix, ...send(2, bridge, nestedEffect)], [anyref, anyref, anyref]),
    makeFn("truth", checkType, [get(0), { op: "object.is_null" }, { op: "i32.eqz" }]),
    makeFn("box", boxType, [get(0), { op: "integer.box" }]),
    makeFn("effect", effectType, mutate(0, 60)),
  );
  function cell(slot: number, value: NeutralInstr[]) {
    return [
      nil,
      ...modeIs(0, slot + 1),
      branch(anyref, [nil], value),
      { op: "record.new", type: slots.propEntry } as const,
    ];
  }
  const probe =
    mod.functions.push(
      makeFn(
        "probe",
        probeType,
        [
          ...cell(0, boxed(10)),
          ...cell(1, boxed(20)),
          ...cell(2, tag(1)),
          ...cell(3, tag(2)),
          { op: "sequence.new_fixed", type: slots.propMap, length: 4 },
          tee(2),
          saveGlobal(active),
          get(1),
          branch(
            i32,
            [...tag(1), get(2), get(2), call(entry), ...unbox],
            [...tag(0), get(2), get(2), call(outer), ...unbox],
          ),
        ],
        [ref(slots.propMap)],
      ),
    ) - 1;
  mod.exports.push(
    { name: "probe", desc: { kind: "func", index: probe } },
    { name: "log", desc: { kind: "global", index: log } },
  );
  Object.assign(mod, { invocationContext: { booleanDemand: { box, check } } });
  const apply = () => {
    const moved = new Map<number, number>();
    passReceiverWrittenValues(
      mod,
      slots,
      binder,
      new Map(),
      new Map([
        [bridge, { entry, receiver: 1, call: 14 }],
        [innerBridge, { entry: inner, receiver: 1, call: 14 }],
      ]),
      (original, carried) => moved.set(original, carried),
    );
    return moved;
  };
  return { mod, apply, outer, inner };
}

it.each([false, true])(
  "carries both reads across two authenticated calls with original fallbacks (nested effect=%s)",
  (nestedEffect) => {
    const reference = readPairFixture(nestedEffect);
    const candidate = readPairFixture(nestedEffect);
    const moved = candidate.apply();
    expect([...moved.keys()].sort((a, b) => a - b)).toEqual(
      nestedEffect ? [candidate.inner] : [entry, candidate.inner],
    );
    expect(candidate.mod.functions[candidate.outer]!.body.at(-1)).toMatchObject({
      op: "call",
      funcIdx: nestedEffect ? bridge : expect.any(Number),
    });
    if (!nestedEffect) expect(candidate.mod.functions[candidate.outer]!.body.at(-1)).not.toEqual(call(bridge));
    const builds = [reference, candidate].map(({ mod }) => new WebAssembly.Module(Uint8Array.from(emitGc(mod))));
    function run(binary: WebAssembly.Module, mode: number, direct: number) {
      const { exports } = new WebAssembly.Instance(binary);
      const value = (exports.probe as (mode: number, direct: number) => number)(mode, direct);
      return [value, (exports.log as WebAssembly.Global).value];
    }
    for (const direct of [0, 1])
      for (const mode of [0, 1, 2, 3, 4]) {
        expect(run(builds[1]!, mode, direct)).toEqual(run(builds[0]!, mode, direct));
      }
    expect(run(builds[1]!, 3, 0)).toEqual([nestedEffect ? 80 : 50, 3]);
    expect(run(builds[1]!, 4, 0)).toEqual([70, 4]);
    expect(run(builds[1]!, 0, 1)).toEqual([30, 0]);
  },
);
