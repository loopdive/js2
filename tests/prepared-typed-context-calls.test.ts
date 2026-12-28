// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { withForcedMisses } from "../src/shared/contracts/forced-misses.js";
import {
  planTypedContextCall,
  specializeTypedContextCalls,
} from "../src/backend/wasmgc/program/typed-context-calls.js";
import { guardedEntrySites, guardSourceEntries } from "../src/backend/wasmgc/program/guarded-prototype-methods.js";
import {
  callbackHitPrefix,
  callbackProbeLimit,
  callbackUnits,
  guardedHitCounters,
  preparedCallTargets,
  registerCallTargetProfile,
} from "../src/backend/wasmgc/program/call-target-profile.js";
import { mixedCallCoverage, recordGuardedCalls } from "./dogfood/wasmgc-call-targets.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import type { InvocationContextSlots } from "../src/wasm/model/module-records.js";
import { i32Const as n, localGet as get, localSet as set } from "../src/runtime/wasmgc/values/emit-idioms.js";
import { COMPARABLE_OBJECT, SMALL_INTEGER } from "../src/wasm/model/neutral-instructions.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { emitGc, neutralModule } from "./helpers/neutral-programs.js";

const anyref = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
const funcref = { kind: "funcref" } as const;
const nil = { op: "object.null", type: COMPARABLE_OBJECT } as const;
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const box = (value: number): NeutralInstr[] => [n(value), { op: "integer.box" }];
const cast = (typeIdx: number): NeutralInstr => ({ op: "object.as", type: typeIdx });
const test = (typeIdx: number): NeutralInstr => ({ op: "object.is", type: typeIdx });
const branch = (then: NeutralInstr[], alternate: NeutralInstr[]): NeutralInstr => ({
  op: "if",
  blockType: { kind: "val", type: anyref },
  then,
  else: alternate,
});
const resources = { undefinedGlobal: 0, dispatchers: [{ handle: 0, arity: 1 }], targets: [] };
const invocationContext: InvocationContextSlots = { globals: [0, 0, 0], constructRecord: [], adapters: [] };

function fixture() {
  const mod = neutralModule();
  const fields = [{ name: "code", type: funcref, mutable: false }];
  mod.types.push(
    { kind: "struct", name: "closure", fields, superTypeIdx: -1, final: false },
    { kind: "struct", name: "narrow", fields, superTypeIdx: 0, final: true },
    { kind: "func", params: [anyref, anyref, anyref], results: [anyref] },
    { kind: "func", params: [{ kind: "ref_null", typeIdx: 0 }, anyref, anyref], results: [anyref] },
    { kind: "func", params: [i32], results: [i32] },
    { kind: "func", params: [anyref, anyref, anyref, i32], results: [anyref] },
    { kind: "func", params: [], results: [anyref] },
  );
  const carrier = (fn: number, typeIdx: number): NeutralInstr[] => [
    { op: "function.value", function: fn },
    { op: "record.new", type: typeIdx },
  ];
  const arm = (allocation: number, alternate: NeutralInstr[]): NeutralInstr[] => [
    get(6),
    test(allocation),
    get(7),
    test(3),
    { op: "i32.and" },
    branch(
      [
        n(1),
        set(5),
        { op: "object.null", type: 0 },
        set(4),
        get(6),
        cast(0),
        get(2),
        get(7),
        cast(3),
        set(8),
        get(3),
        get(8),
        { op: "function.call", type: 3 },
      ],
      alternate,
    ),
  ];
  const kind = (value: number, yes: NeutralInstr[], no: NeutralInstr[]): NeutralInstr[] => [
    get(0),
    n(value),
    { op: "i32.eq" },
    branch(yes, no),
  ];
  mod.globals.push(
    { name: "undefined", type: anyref, mutable: false, init: [nil] },
    { name: "calls", type: i32, mutable: true, init: [n(0)] },
  );
  const locals = [anyref, anyref, i32, anyref, funcref, { kind: "ref_null" as const, typeIdx: 3 }];
  mod.functions.push(
    {
      name: "dispatch",
      typeIdx: 2,
      exported: false,
      locals: locals.map((type, i) => ({ name: "v" + i, type })),
      body: [
        get(0),
        set(3),
        { op: "global.get", index: 0 },
        set(4),
        n(1),
        set(5),
        get(1),
        set(6),
        get(6),
        test(0),
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [get(6), cast(0), { op: "record.get", type: 0, field: 0 }, set(7)],
        },
        ...arm(1, arm(0, box(-1))),
      ],
    },
    { name: "identity", typeIdx: 4, exported: false, locals: [], body: [get(0)] },
    {
      name: "caller",
      typeIdx: 5,
      exported: false,
      locals: [],
      body: [get(3), call(1), branch([get(0), get(1), get(2), call(0)], box(-2))],
    },
    {
      name: "subtract",
      typeIdx: 3,
      exported: false,
      locals: [],
      body: [
        get(1),
        cast(SMALL_INTEGER),
        { op: "integer.unbox" },
        get(2),
        cast(SMALL_INTEGER),
        { op: "integer.unbox" },
        { op: "i32.sub" },
        { op: "integer.box" },
      ],
    },
    { name: "wrongSignature", typeIdx: 6, exported: false, locals: [], body: [nil] },
    {
      name: "probe",
      typeIdx: 4,
      exported: true,
      locals: [],
      body: [
        ...box(42),
        ...kind(1, carrier(3, 1), kind(2, carrier(4, 0), kind(3, box(5), carrier(3, 0)))),
        ...box(7),
        get(0),
        n(4),
        { op: "i32.ne" },
        call(2),
        cast(SMALL_INTEGER),
        { op: "integer.unbox" },
      ],
    },
  );
  mod.declaredFuncRefs.push(3, 4);
  mod.exports.push(
    { name: "probe", desc: { kind: "func", index: 5 } },
    { name: "calls", desc: { kind: "global", index: 1 } },
  );
  return mod;
}

// Install the counter after selection so it cannot change the dispatch proof.
function expectDispatch(mod: Parameters<typeof emitGc>[0], values: number[], calls: number) {
  mod.functions[0]!.body.unshift(
    { op: "global.get", index: 1 },
    n(1),
    { op: "i32.add" },
    { op: "global.set", index: 1 },
  );
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(mod))));
  const probe = exports.probe as (kind: number) => number;
  expect(values.map((_, kind) => probe(kind))).toEqual(values);
  expect((exports.calls as WebAssembly.Global).value).toBe(calls);
}

it.each(["carrier and code", "code only"])(
  "calls matching closure code with the original receiver and argument (%s)",
  (guard) => {
    for (const optimized of [false, true]) {
      const mod = fixture();
      if (guard === "code only") {
        const body = mod.functions[0]!.body;
        const branch = body.at(-1);
        if (branch?.op !== "if" || !branch.else) throw new Error("Missing broad arm");
        const broad = branch.else;
        body.splice(11, 6, broad[2]!, broad[3]!, broad[5]!);
      }
      if (optimized) specializeTypedContextCalls(mod, resources, 1, [2]);
      expectDispatch(mod, [-35, -35, -1, -1, -2], optimized ? 2 : 4);
    }
  },
);

it("rejects observable dispatcher setup and an unproven builtin identity", () => {
  const mod = fixture();
  mod.functions[0]!.body[1] = { op: "global.set", index: 1 };
  expect(planTypedContextCall(mod, 0, 0)).toBeUndefined();
  const withoutProof = fixture();
  const before = withoutProof.functions[2]!.body;
  specializeTypedContextCalls(withoutProof, resources, 2, [2]);
  expect(withoutProof.functions[2]!.body).toBe(before);
});

it("rejects observable work after either leading dispatch arm", () => {
  for (const nested of [false, true]) {
    const mod = fixture();
    const dispatcher = mod.functions[0]!.body;
    const first = dispatcher.at(-1);
    if (first?.op !== "if" || !first.else) throw new Error("Missing dispatcher arms");
    const arm = nested ? first.else : dispatcher;
    arm.push(n(1), { op: "global.set", index: 1 });
    expect(planTypedContextCall(mod, 0, 0)).toBeUndefined();
  }
});

function zeroFormalFixture(projected = false, receiverOnly = false) {
  const mod = fixture();
  for (const index of [0, 1]) {
    const carrier = mod.types[index]!;
    if (carrier.kind !== "struct") throw new Error("Missing carrier");
    carrier.fields = [
      ...carrier.fields,
      { name: "arity", type: i32, mutable: false },
      { name: "bag", type: anyref, mutable: true },
    ];
  }
  const parent = mod.types[0]!;
  if (parent.kind !== "struct") throw new Error("Missing root");
  const plain = mod.types.push({ ...parent, superTypeIdx: 0, final: false }) - 1;
  const codeType =
    mod.types.push({
      kind: "func",
      params: [{ kind: "ref_null", typeIdx: 0 }, anyref, i32, anyref],
      results: [anyref],
    }) - 1;
  const payload = mod.types.push({ kind: "array", name: "payload", element: anyref, mutable: true }) - 1;
  const vector =
    mod.types.push({
      kind: "struct",
      name: "vector",
      fields: [
        { name: "length", type: i32, mutable: false },
        { name: "items", type: { kind: "ref", typeIdx: payload }, mutable: false },
      ],
    }) - 1;
  const dispatch = mod.functions[0]!;
  const first = dispatch.body.at(-1),
    second = first?.op === "if" && first.else?.at(-1);
  if (first?.op !== "if" || !second || second.op !== "if") throw new Error("Missing dispatcher arm");
  const intIf = (yes: NeutralInstr[], no: NeutralInstr[]): NeutralInstr => ({
    op: "if",
    blockType: { kind: "val", type: i32 },
    then: yes,
    else: no,
  });
  const packageArgument: NeutralInstr[] = [
    get(5),
    n(0),
    { op: "i32.ge_s" },
    intIf([get(5), n(0), { op: "i32.lt_s" }, intIf([get(5)], [n(0)])], [n(0)]),
    set(5),
    n(1),
    get(2),
    { op: "sequence.new_fixed", type: payload, length: 1 },
    { op: "record.new", type: vector },
    set(4),
    get(6),
    cast(0),
    get(7),
  ];
  const slow: NeutralInstr[] = [
    ...packageArgument,
    cast(codeType),
    set(9),
    get(3),
    get(5),
    get(4),
    get(9),
    { op: "function.call", type: codeType },
  ];
  dispatch.locals.push({ name: "zeroFormalCode", type: { kind: "ref_null", typeIdx: codeType } });
  const arm = (type: number, body: NeutralInstr[], next: NeutralInstr[]) =>
    projected
      ? [get(7), test(type), branch(body, next)]
      : [get(6), test(plain), get(7), test(type), { op: "i32.and" as const }, branch(body, next)];
  let rest = arm(codeType, slow, box(-1));
  let unreadType = codeType;
  let selected = slow;
  if (receiverOnly) {
    unreadType =
      mod.types.push({ kind: "func", params: [{ kind: "ref_null", typeIdx: 0 }, anyref], results: [anyref] }) - 1;
    dispatch.locals.push({ name: "receiverCode", type: { kind: "ref_null", typeIdx: unreadType } });
    selected = [
      ...packageArgument,
      cast(unreadType),
      set(10),
      get(3),
      get(10),
      { op: "function.call", type: unreadType },
    ];
    rest = arm(unreadType, selected, rest);
  }
  if (projected) {
    const firstTest = dispatch.body.slice(11);
    dispatch.body.splice(11, firstTest.length, firstTest[2]!, firstTest[3]!, firstTest[5]!);
    first.else = rest;
  } else second.else = rest;
  const unread =
    mod.functions.push({
      name: "unread",
      typeIdx: unreadType,
      exported: false,
      locals: receiverOnly
        ? [
            { name: "tmp", type: anyref },
            { name: "saved", type: anyref },
          ]
        : [],
      body: receiverOnly ? [get(1), set(2), get(2), set(3), get(3)] : [get(1)],
    }) - 1;
  const reads =
    mod.functions.push({
      name: "reads",
      typeIdx: codeType,
      exported: false,
      locals: [],
      body: [
        get(3),
        cast(vector),
        { op: "record.get", type: vector, field: 1 },
        n(0),
        { op: "sequence.get", type: payload },
      ],
    }) - 1;
  mod.declaredFuncRefs.push(unread, reads);
  const sharedAllocation: NeutralInstr = { op: "record.new", type: plain };
  const closure = (target: number): NeutralInstr[] => [
    { op: "function.value", function: target },
    n(0),
    nil,
    sharedAllocation,
  ];
  mod.functions[5]!.body = [
    ...box(42),
    get(0),
    n(1),
    { op: "i32.eq" },
    branch(closure(reads), closure(unread)),
    ...box(7),
    get(0),
    n(2),
    { op: "i32.ne" },
    call(2),
    cast(SMALL_INTEGER),
    { op: "integer.unbox" },
  ];
  return { mod, plain, slow: selected };
}

const signatures = [
  [false, false],
  [true, false],
  [false, true],
  [true, true],
];

it.each(signatures)("skips dead extras (projected %s, receiver only %s)", (projected, receiverOnly) => {
  for (const optimized of [false, true]) {
    const { mod, plain } = zeroFormalFixture(projected, receiverOnly);
    if (optimized) specializeTypedContextCalls(mod, resources, 1, [2]);
    const allocations = new Set<number>();
    const choose = mod.functions[5]!.body[5];
    if (choose?.op !== "if") throw new Error("Missing allocation choice");
    for (const body of [choose.then, choose.else!]) {
      const site = body.at(-1);
      if (site?.op === "record.new") allocations.add(site.type);
    }
    expect(allocations.size).toBe(optimized ? 2 : 1);
    expect(allocations.has(plain)).toBe(true);
    expectDispatch(mod, [42, 7, -2], optimized ? 1 : 2);
  }
});

it.each(signatures)("keeps arm effects (projected %s, receiver only %s)", (projected, receiverOnly) => {
  const { mod, slow } = zeroFormalFixture(projected, receiverOnly);
  const types = mod.types.length;
  slow.unshift(n(1), { op: "global.set", index: 1 });
  specializeTypedContextCalls(mod, resources, 1, [2]);
  expect(mod.types).toHaveLength(types);
});

it("keeps a projected dispatch generic when one signature has multiple allocation types", () => {
  const { mod, plain } = zeroFormalFixture(true);
  const other = mod.types.push({ ...mod.types[plain]! }) - 1;
  const choose = mod.functions[5]!.body[5];
  if (choose?.op !== "if") throw new Error("Missing allocation choice");
  choose.then = [{ op: "function.value", function: 6 }, n(0), nil, { op: "record.new", type: other }];
  const types = mod.types.length;
  specializeTypedContextCalls(mod, resources, 1, [2]);
  expect(mod.types).toHaveLength(types);
});

const profiles = [
  "guarded",
  "projected",
  "foreign",
  "receiver only",
  "wrong receiver",
  "training",
  "forced miss",
  "mixed zero",
];
it.each(profiles)("checks profiled call carriers and readers (%s)", (mode) => {
  const wrong = mode === "wrong receiver";
  const training = mode === "training";
  const forced = mode === "forced miss";
  const mixed = mode === "mixed zero";
  const { mod, plain, slow } = zeroFormalFixture(
    mode !== "guarded",
    mode === "receiver only" || wrong || training || forced || mixed,
  );
  if (wrong) slow[15] = get(2);
  if (mixed) mod.functions[7]!.body = [get(1)];
  const foreign = mode === "foreign";
  const parent = mod.types[plain]!;
  if (parent.kind !== "struct") throw new Error("Missing carrier");
  const allocation = foreign
    ? mod.types.push({
        ...parent,
        superTypeIdx: -1,
        fields: [
          { ...parent.fields[0]!, type: { kind: "ref", typeIdx: mod.functions[6]!.typeIdx } },
          ...parent.fields.slice(1),
        ],
      }) - 1
    : plain;
  const linked = {
    ...resources,
    targets: [
      { unitId: "takesArg", handle: 3, allocation: 0, self: 0, arity: 1 },
      { unitId: "readsNone", handle: 6, allocation, self: 0, arity: 0 },
      { unitId: "readsExtras", handle: 7, allocation: plain, self: 0, arity: 0 },
    ],
  };
  const source = { sourceId: "source", sourceSha256: "1".repeat(64) };
  const callers = new Map(["caller", "readsNone", "takesArg", "readsExtras", "stale"].map((unit) => [unit, source]));
  const site = { ...source, unitId: "caller", value: 42 };
  const targets = [
    { ...source, unitId: "readsNone", hits: 150 },
    { ...source, unitId: "takesArg", hits: 120 },
    { ...source, unitId: "readsExtras", hits: 100 },
    { ...source, unitId: "stale", sourceSha256: "0".repeat(64), hits: 10000 },
  ];
  registerCallTargetProfile(
    mod.types,
    {
      schema: "prepared-call-targets-v1",
      ...(training ? { sites: [], instrumentCallbackCalls: true as const } : { sites: [{ ...site, targets }] }),
    },
    callers,
  );
  const profile = preparedCallTargets(mod.types);
  if (!training) expect(profile?.get("caller")?.get(42)).toEqual(["readsNone", "takesArg", "readsExtras"]);
  const caller = mod.functions[2]!.body.at(-1);
  if (caller?.op !== "if") throw new Error("Missing checked call arm");
  caller.then[3] = { op: "call", funcIdx: 0, callTargetProfile: { unitId: "caller", value: 42 } };

  const allocate = (target: number, typeIdx: number, arity: number): NeutralInstr[] => [
    { op: "function.value", function: target },
    n(arity),
    nil,
    { op: "record.new", type: typeIdx, sourceClosure: { target } },
  ];
  mod.functions[5]!.body[5] = branch(allocate(7, plain, 0), [
    get(0),
    n(3),
    { op: "i32.eq" },
    branch(allocate(3, 0, 1), allocate(6, allocation, 0)),
  ]);
  const entrySites = guardedEntrySites(linked, profile);
  for (const fn of mod.functions) walkInstructionDag(fn.body, entrySites.inspect);
  const guarded = guardSourceEntries({ ...mod, invocationContext }, entrySites, [0, 0, 0, 1, 0, 0, 7, 7]);
  withForcedMisses(forced ? { every: 1, first: 0 } : undefined, () =>
    specializeTypedContextCalls(guarded, linked, 1, [], profile),
  );
  const direct = new Set<number>();
  walkInstructionDag(guarded.functions[2]!.body, (op) => {
    if (op.op === "call") direct.add(op.funcIdx);
  });
  if (mixed) {
    expect(direct).toEqual(new Set([1, 6, 7, 3, 0]));
    expectDispatch(guarded, [42, 42, -2, -35], 0);
    return;
  }
  if (forced) {
    expect(direct).toEqual(new Set([1, 0]));
    expectDispatch(guarded, [42, 7, -2, -35], 3);
    return;
  }
  if (training) {
    expect(direct).toEqual(new Set([1, 0]));
    const sample = (exports: WebAssembly.Exports) => {
      const probe = exports.probe as (kind: number) => number;
      expect([0, 1, 2].map(probe)).toEqual([42, 7, -2]);
    };
    expect(recordGuardedCalls(emitGc(guarded), [sample], undefined, true).sites).toEqual([
      { ...site, targets: [{ ...source, unitId: "readsNone", hits: 1 }] },
    ]);
    return;
  }
  expect(direct).toEqual(new Set(foreign || wrong ? [1, 3, 0] : [1, 6, 3, 0]));
  expectDispatch(guarded, [foreign ? -1 : wrong ? 7 : 42, 7, -2, -35], foreign || wrong ? 2 : 1);
});

function callbackPlan(types: ReturnType<typeof fixture>["types"], counts: readonly number[], sites = 1) {
  const source = { sourceId: "source", sourceSha256: "1".repeat(64) };
  const names = counts.map((_, i) => "fn" + i);
  registerCallTargetProfile(
    types,
    {
      schema: "prepared-call-targets-v1",
      sites: Array.from({ length: sites }, (_, i) => ({
        ...source,
        unitId: "caller",
        value: 42 + i,
        targets: counts.map((hits, j) => ({ ...source, unitId: names[j]!, hits })).reverse(),
      })),
    },
    new Map(["caller", ...names].map((id) => [id, source])),
  );
  return preparedCallTargets(types);
}

it("reserves each callback site's choices and widens only concentrated hot misses within the module budget", () => {
  const select = (counts: number[], sites?: number) => callbackPlan([], counts, sites)?.get("caller");
  const concentrated = [8000, 4000, 2000, 1000, 500, 60];
  const base = ["fn0", "fn1", "fn2"];
  expect(select(concentrated)?.get(42)).toEqual([...base, "fn3", "fn4"]);
  expect(select([1000, 800, 700, 500])?.get(42)).toEqual(base);
  expect(select([8000, 4000, 2000, 512, 512, 512])?.get(42)).toEqual(base);
  expect(select([32000, 16000, 8000, 4000, 2000, 1000, 500])?.get(42)).toHaveLength(6);
  const full = select(concentrated, 65);
  expect(full?.size).toBe(64);
  expect(full?.get(42)).toEqual(base);
  expect(full?.get(105)).toEqual(base);
  expect(full?.get(106)).toBeUndefined();
});

it("executes a widened callback under the shared tag guard and preserves an untrained callback and replaced call", () => {
  const mod = fixture();
  const profile = callbackPlan(mod.types, [8000, 4000, 2000, 1000, 500]);
  const caller = mod.functions[2]!.body.at(-1);
  if (caller?.op !== "if") throw new Error("Missing checked call arm");
  caller.then[3] = { op: "call", funcIdx: 0, callTargetProfile: { unitId: "caller", value: 42 } };
  let choose: NeutralInstr[] = box(0);
  const targets = Array.from({ length: 6 }, (_, index) => {
    const unitId = "fn" + index;
    const handle =
      mod.functions.push({ name: unitId, typeIdx: 3, exported: false, locals: [], body: box(10 + index) }) - 1;
    mod.declaredFuncRefs.push(handle);
    choose = [
      get(0),
      n(index),
      { op: "i32.eq" },
      branch(
        [
          { op: "function.value", function: handle },
          { op: "record.new", type: 0, sourceClosure: { target: handle } },
        ],
        choose,
      ),
    ];
    return { unitId, handle, allocation: 0, self: 0, arity: 1 };
  });
  mod.functions[5]!.body = [
    ...box(42),
    ...choose,
    ...box(7),
    get(0),
    n(2),
    { op: "i32.ne" },
    call(2),
    cast(SMALL_INTEGER),
    { op: "integer.unbox" },
  ];
  const linked = { ...resources, targets };
  const entries = guardedEntrySites(linked, profile);
  for (const fn of mod.functions) walkInstructionDag(fn.body, entries.inspect);
  const guarded = guardSourceEntries(
    { ...mod, invocationContext },
    entries,
    mod.functions.map(() => 1),
  );
  specializeTypedContextCalls(guarded, linked, 1, [], profile);
  const direct: number[] = [];
  let loads = 0;
  walkInstructionDag(guarded.functions[2]!.body, (op) => {
    if (op.op === "call" && op.funcIdx >= 6) direct.push(op.funcIdx);
    if (op.op === "record.get" && op.field === 1) loads++;
  });
  expect(direct).toEqual(targets.slice(0, 5).map((t) => t.handle));
  expect(loads).toBe(1);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(emitGc(guarded)));
  const probe = exports.probe as (kind: number) => number;
  expect([0, 1, 2, 3, 4, 5].map(probe)).toEqual([10, 11, -2, 13, 14, 15]);
});

it("loads a shared private tag once and sends an unexpected tag to the common fallback", () => {
  const mod = fixture();
  mod.functions.push(
    { name: "returnsThis", typeIdx: 3, exported: false, locals: [], body: [get(2)] },
    { name: "returnsArgument", typeIdx: 3, exported: false, locals: [], body: [get(1)] },
    {
      name: "differentSite",
      typeIdx: 2,
      exported: false,
      locals: [],
      body: [get(0), get(1), get(2), { op: "call", funcIdx: 0, callTargetProfile: { unitId: "other", value: 1 } }],
    },
  );
  mod.declaredFuncRefs.push(6, 7);
  const linked = {
    ...resources,
    targets: [
      { unitId: "subtract", handle: 3, allocation: 0, self: 0, arity: 1 },
      { unitId: "returnsThis", handle: 6, allocation: 0, self: 0, arity: 1 },
      { unitId: "returnsArgument", handle: 7, allocation: 0, self: 0, arity: 1 },
    ],
  };
  const profile = new Map([
    ["caller", new Map([[42, ["subtract", "returnsThis"]]])],
    ["other", new Map([[1, ["returnsArgument"]]])],
  ]);
  const caller = mod.functions[2]!.body.at(-1);
  if (caller?.op !== "if") throw new Error("Missing checked call arm");
  caller.then[3] = { op: "call", funcIdx: 0, callTargetProfile: { unitId: "caller", value: 42 } };
  const allocate = (target: number): NeutralInstr[] => [
    { op: "function.value", function: target },
    { op: "record.new", type: 0, sourceClosure: { target } },
  ];
  mod.functions[5]!.body = [
    ...box(42),
    get(0),
    n(1),
    { op: "i32.eq" },
    branch(allocate(6), [get(0), n(2), { op: "i32.eq" }, branch(allocate(7), allocate(3))]),
    ...box(7),
    get(0),
    n(4),
    { op: "i32.ne" },
    call(2),
    cast(SMALL_INTEGER),
    { op: "integer.unbox" },
  ];
  const entries = guardedEntrySites(linked, profile);
  for (const fn of mod.functions) walkInstructionDag(fn.body, entries.inspect);
  const guarded = guardSourceEntries({ ...mod, invocationContext }, entries, [0, 0, 0, 1, 0, 0, 1, 1, 0]);
  specializeTypedContextCalls(guarded, linked, 1, [], profile);
  const tags = new Set<number>();
  walkInstructionDag(guarded.functions[5]!.body, (op) => {
    const tag = op.op === "record.new" ? op.methodTag : undefined;
    if (tag) tags.add(tag.type);
  });
  expect(tags.size).toBe(1);
  const [type] = tags;
  let checks = 0;
  let loads = 0;
  let fallbacks = 0;
  let genericTyped = 0;
  walkInstructionDag(guarded.functions[2]!.body, (op) => {
    if (op.op === "object.is" && op.type === type) checks++;
    if (op.op === "record.get" && op.type === type && op.field === 1) loads++;
    if (op.op === "call" && op.funcIdx === 0) fallbacks++;
    if (op.op === "function.call") genericTyped++;
  });
  expect([checks, loads, fallbacks, genericTyped]).toEqual([1, 1, 1, 1]);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(emitGc(guarded)));
  const probe = exports.probe as (kind: number) => number;
  expect([0, 1, 2, 4].map(probe)).toEqual([-35, 42, 7, -2]);
});

const trainingSource = { sourceId: "input", sourceSha256: "1".repeat(64) };

function trainingModule(mode: "callbacks" | "mixed" | "collision" | "shared call" | "shared allocation") {
  const mod = fixture();
  const mixed = mode === "mixed" || mode === "collision";
  const units = new Map(["caller", "subtract", "extra"].map((id) => [id, trainingSource]));
  const targets = [{ unitId: "subtract", handle: 3, allocation: 0, self: 0, arity: 1 }];
  const linked = { ...resources, targets };
  registerCallTargetProfile(
    mod.types,
    {
      schema: "prepared-call-targets-v1",
      sites: [],
      instrumentCallbackCalls: true,
      ...(mixed && { instrumentGuardedCalls: true as const }),
    },
    units,
  );
  const profile = preparedCallTargets(mod.types);
  expect(!!profile?.training).toBe(mixed);
  const caller = mod.functions[2]!;
  const checked = caller.body.at(-1);
  if (checked?.op !== "if") throw new Error("Missing checked call arm");
  checked.then[3] = { op: "call", funcIdx: 0, callTargetProfile: { unitId: "caller", value: 42 } };
  if (mode === "shared call") caller.body = [get(3), branch(caller.body, caller.body)];

  const allocation: NeutralInstr[] = [
    { op: "function.value", function: 3 },
    { op: "record.new", type: 0, sourceClosure: { target: 3, ...(mixed && { method: "method" }) } },
  ];
  const probe = mod.functions[5]!;
  probe.locals.push({ name: "saved", type: anyref });
  const receiver = () => [...box(42), get(1), ...box(7)];
  const callback = [...receiver(), get(0), call(2)];
  const method: NeutralInstr[] = [
    ...receiver(),
    { op: "call", funcIdx: 0, prototypeMethod: "method", callTargetProfile: { unitId: "caller", value: 43 } },
  ];
  probe.body = [
    ...(mode === "shared allocation" ? [get(0), branch(allocation, allocation)] : allocation),
    set(1),
    ...(mixed ? [get(0), n(2), { op: "i32.eq" as const }, branch(method, callback)] : callback),
    cast(SMALL_INTEGER),
    { op: "integer.unbox" },
  ];
  if (mode === "collision") {
    // The extra allocation's proposed private tag already exists as a public subtype.
    const extra = { name: "extra", type: i32, mutable: false };
    const fields = [{ name: "code", type: funcref, mutable: false }, extra];
    mod.types.push(
      { kind: "struct", name: "extra", fields, superTypeIdx: 0, final: false },
      { kind: "struct", name: "alias", fields: [...fields, extra], superTypeIdx: 7, final: true },
    );
    targets.push({ unitId: "extra", handle: 6, allocation: 7, self: 0, arity: 1 });
    mod.functions.push({ ...mod.functions[3]!, name: "extra" });
    mod.declaredFuncRefs.push(6);
    probe.body.unshift(
      { op: "function.value", function: 6 },
      n(0),
      { op: "record.new", type: 7, sourceClosure: { target: 6 } },
      { op: "drop" },
    );
  }
  const entries = guardedEntrySites(linked, profile);
  for (const fn of mod.functions) walkInstructionDag(fn.body, entries.inspect);
  const guarded = guardSourceEntries({ ...mod, invocationContext }, entries, [0, 0, 0, 1, 0, 0, 1]);
  expect(specializeTypedContextCalls(guarded, linked, 1, [], profile)).toBeDefined();
  const calls: number[] = [];
  walkInstructionDag(guarded.functions[2]!.body, (op) => {
    if (op.op === "call") calls.push(op.funcIdx);
  });
  expect(calls).not.toContain(3);
  return guarded;
}

const trainingLane =
  (callbacks: number, guarded = 0) =>
  (e: WebAssembly.Exports) => {
    const probe = e.probe as (kind: number) => number;
    expect(probe(0)).toBe(-2);
    for (let i = 0; i < callbacks; i++) expect(probe(1)).toBe(-35);
    for (let i = 0; i < guarded; i++) expect(probe(2)).toBe(-35);
  };

it("collects site-specific callback hits only in the requested lane", () => {
  const binary = emitGc(trainingModule("callbacks"));
  expect(() => recordGuardedCalls(binary, [trainingLane(1)])).toThrow(/instrumented/);
  const samples = recordGuardedCalls(binary, [trainingLane(17), trainingLane(25)], undefined, true);
  expect(samples.sites).toEqual([
    { ...trainingSource, unitId: "caller", value: 42, targets: [{ ...trainingSource, unitId: "subtract", hits: 17 }] },
  ]);
  expect(() => mixedCallCoverage(samples)).toThrow(/guarded=0, callbacks=1/);
  expect(recordGuardedCalls(binary, [trainingLane(17), trainingLane(0)], undefined, true).sites).toEqual([]);
});

it.each(["mixed", "collision"] as const)("keeps guarded sums and callback minima separate (%s)", (mode) => {
  const binary = emitGc(trainingModule(mode));
  const workloads = [trainingLane(17, 7), trainingLane(25, 11)];
  const profile = recordGuardedCalls(binary, workloads, undefined, true);
  expect(mixedCallCoverage(profile)).toEqual({ guarded: 1, callbacks: 1 });
  expect(profile.sites.map((s) => [s.kind, s.value, s.targets[0]!.hits])).toEqual([
    ["guarded", 43, 18],
    [undefined, 42, 17],
  ]);
  expect(recordGuardedCalls(binary, workloads).sites).toEqual([profile.sites[0]]);
  const missing = recordGuardedCalls(binary, [trainingLane(0, 1)], undefined, true);
  expect(() => mixedCallCoverage(missing)).toThrow(/guarded=1, callbacks=0/);
});

it.each(["shared call", "shared allocation"] as const)("declines repeated callback probes (%s)", (mode) => {
  const mod = trainingModule(mode);
  expect(mod.exports.some((e) => e.name.startsWith(callbackHitPrefix))).toBe(false);
  if (mode === "shared allocation")
    walkInstructionDag(mod.functions[5]!.body, (op) => {
      if (op.op === "record.new") expect(op.methodTag).toBeUndefined();
    });
  trainingLane(1)(new WebAssembly.Instance(new WebAssembly.Module(emitGc(mod))).exports);
});

it("limits callback probes and excludes unknown, ambiguous and malformed identities", () => {
  const source = { sourceId: "source", sourceSha256: "a".repeat(64) };
  const units = new Map([
    ["a", source],
    ["b", source],
    ["bad", { ...source, sourceSha256: "bad" }],
  ]);
  const target = (unitId: string) => ({ unitId, arity: 1 });
  expect(callbackUnits(["a", "missing", "b", "a", "bad"].map(target), units)).toEqual(new Set(["b"]));
  const probes = guardedHitCounters(neutralModule(), units, callbackHitPrefix);
  expect(probes.reserve({ unitId: "bad", value: 1 }, "b")).toBeUndefined();
  expect(probes.reserve({ unitId: "a", value: -1 }, "b")).toBeUndefined();
  for (let value = 0; value < callbackProbeLimit; value++)
    expect(probes.reserve({ unitId: "a", value }, "b")).toBe(value);
  expect(probes.reserve({ unitId: "a", value: callbackProbeLimit }, "b")).toBeUndefined();
  expect(probes.reserve({ unitId: "a", value: 1 }, "b")).toBe(1);
  expect(probes.storage.exports).toHaveLength(callbackProbeLimit);
});
