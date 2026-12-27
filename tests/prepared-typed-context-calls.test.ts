// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import {
  planTypedContextCall,
  specializeTypedContextCalls,
} from "../src/backend/wasmgc/program/typed-context-calls.js";
import { guardedEntrySites, guardSourceEntries } from "../src/backend/wasmgc/program/guarded-prototype-methods.js";
import { preparedCallTargets, registerCallTargetProfile } from "../src/backend/wasmgc/program/call-target-profile.js";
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
    { kind: "struct", fields, superTypeIdx: -1, final: false },
    { kind: "struct", fields, superTypeIdx: 0, final: true },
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
      // Count actual entries, including mismatched carriers that use the dispatcher.
      mod.functions[0]!.body.unshift(
        { op: "global.get", index: 1 },
        n(1),
        { op: "i32.add" },
        { op: "global.set", index: 1 },
      );
      const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(mod))));
      const probe = exports.probe as (kind: number) => number;
      expect([0, 1, 2, 3, 4].map(probe)).toEqual([-35, -35, -1, -1, -2]);
      expect((exports.calls as WebAssembly.Global).value).toBe(optimized ? 2 : 4);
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

function zeroFormalFixture(projected = false) {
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
  const payload = mod.types.push({ kind: "array", element: anyref, mutable: true }) - 1;
  const vector =
    mod.types.push({
      kind: "struct",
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
  const slow: NeutralInstr[] = [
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
    cast(codeType),
    set(9),
    get(3),
    get(5),
    get(4),
    get(9),
    { op: "function.call", type: codeType },
  ];
  dispatch.locals.push({ name: "zeroFormalCode", type: { kind: "ref_null", typeIdx: codeType } });
  second.else = [get(6), test(plain), get(7), test(codeType), { op: "i32.and" }, branch(slow, box(-1))];
  if (projected) {
    const firstTest = dispatch.body.slice(11);
    dispatch.body.splice(11, firstTest.length, firstTest[2]!, firstTest[3]!, firstTest[5]!);
    first.else = [second.else[2]!, second.else[3]!, second.else[5]!];
  }
  const unread =
    mod.functions.push({ name: "unread", typeIdx: codeType, exported: false, locals: [], body: [get(1)] }) - 1;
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
  return { mod, plain, slow };
}

it.each([false, true])("skips packaging only for unread arguments (projected %s)", (projected) => {
  for (const optimized of [false, true]) {
    const { mod, plain } = zeroFormalFixture(projected);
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
    mod.functions[0]!.body.unshift(
      { op: "global.get", index: 1 },
      n(1),
      { op: "i32.add" },
      { op: "global.set", index: 1 },
    );
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(emitGc(mod)));
    const probe = exports.probe as (kind: number) => number;
    expect([0, 1, 2].map(probe)).toEqual([42, 7, -2]);
    expect((exports.calls as WebAssembly.Global).value).toBe(optimized ? 1 : 2);
  }
});

it.each([false, true])("keeps observable work in the zero-formal arm (projected %s)", (projected) => {
  const { mod, slow } = zeroFormalFixture(projected);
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

it.each(["guarded", "projected", "foreign"])("checks profiled call carriers and readers (%s)", (mode) => {
  const { mod, plain } = zeroFormalFixture(mode !== "guarded");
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
  registerCallTargetProfile(
    mod.types,
    {
      schema: "prepared-call-targets-v1",
      sites: [
        {
          ...source,
          unitId: "caller",
          value: 42,
          targets: [
            { ...source, unitId: "readsNone", hits: 150 },
            { ...source, unitId: "takesArg", hits: 120 },
            { ...source, unitId: "readsExtras", hits: 100 },
            { ...source, unitId: "stale", sourceSha256: "0".repeat(64), hits: 10000 },
          ],
        },
      ],
    },
    callers,
  );
  const profile = preparedCallTargets(mod.types);
  expect(profile?.get("caller")?.get(42)).toEqual(["readsNone", "takesArg", "readsExtras"]);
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
  specializeTypedContextCalls(guarded, linked, 1, [], profile);
  const direct = new Set<number>();
  walkInstructionDag(guarded.functions[2]!.body, (op) => {
    if (op.op === "call") direct.add(op.funcIdx);
  });
  expect(direct).toEqual(new Set(foreign ? [1, 3, 0] : [1, 6, 3, 0]));
  guarded.functions[0]!.body.unshift(
    { op: "global.get", index: 1 },
    n(1),
    { op: "i32.add" },
    { op: "global.set", index: 1 },
  );
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(emitGc(guarded)));
  const probe = exports.probe as (kind: number) => number;
  expect([0, 1, 2, 3].map(probe)).toEqual([foreign ? -1 : 42, 7, -2, -35]);
  expect((exports.calls as WebAssembly.Global).value).toBe(foreign ? 2 : 1);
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
