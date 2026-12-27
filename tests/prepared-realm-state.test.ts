// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import {
  carryRealmState,
  receiverViewRealmComparison,
  registerRecordFactory,
  registerReceiverFactory,
} from "../src/backend/wasmgc/program/realm-state.js";
import { i32Const as n, ifEmpty } from "../src/runtime/wasmgc/values/emit-idioms.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { buildStandardTryTable } from "../src/wasm/physical/exception-control.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { emitGc, neutralModule, type NeutralModule } from "./helpers/neutral-programs.js";

const realm = { state: 0, initialize: 0 };
const global = (index: number): PlainInstr => ({ op: "global.get", index });
const set = (index: number): PlainInstr => ({ op: "global.set", index });
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const empty = { kind: "empty" } as const;
const compare: NeutralInstr[] = [global(0), n(2), { op: "i32.eq" }];
const ensure: NeutralInstr[] = [global(0), n(2), { op: "i32.ne" }, ifEmpty([call(0)])];
const fail: NeutralInstr = { op: "throw", tagIdx: 0 };

function fixture(seed: NeutralInstr[] = []) {
  const mod = neutralModule();
  const i32 = { kind: "i32" } as const;
  mod.types.push({ kind: "func", params: [], results: [] }, { kind: "func", params: [], results: [i32] });
  mod.tags.push({ typeIdx: 0, name: "error" });
  for (const name of ["state", "retirements", "during"])
    mod.globals.push({ name, type: i32, mutable: true, init: [n(0)] });
  const fn = (body: NeutralInstr[], typeIdx = 1) => ({ body, typeIdx, exported: false, locals: [], name: "ignored" });
  const publish = (value: number): NeutralInstr[] => [
    n(value),
    global(1),
    ifEmpty([global(1), n(1), { op: "i32.add" }, set(1)]),
    n(1),
    set(1),
    set(0),
  ];
  mod.functions.push(
    fn(
      [
        global(0),
        n(-1),
        { op: "i32.eq" },
        ifEmpty([fail]),
        global(0),
        ifEmpty([{ op: "return" }]),
        ...publish(1),
        buildStandardTryTable(
          empty,
          [call(4), set(2), ...seed, ...publish(2)],
          [{ kind: "catch", tagIdx: 0, body: [...publish(-1), fail] }],
        ),
      ],
      0,
    ),
    fn([...ensure, ...compare]),
    fn([
      {
        op: "block",
        blockType: empty,
        body: [global(0), n(2), { op: "i32.ne" }, { op: "br_if", depth: 0 }, call(3), { op: "return" }],
      },
      n(-1),
    ]),
    fn([{ op: "return_call", funcIdx: 1 }]),
    fn([call(0), call(5)]),
    fn([...ensure, ...compare]),
  );
  for (const [name, index] of [
    ["guarded", 2],
    ["initRead", 4],
  ] as const)
    mod.exports.push({ name, desc: { kind: "func", index } });
  mod.exports.push({ name: "during", desc: { kind: "global", index: 2 } });
  return mod;
}

function instance(mod: NeutralModule) {
  return new WebAssembly.Instance(new WebAssembly.Module(emitGc(mod))).exports as {
    guarded: () => number;
    record: () => number;
    shared: () => number;
    allocation: () => number;
    initRead: () => number;
    during: WebAssembly.Global;
  };
}
function checks(mod: NeutralModule, i: number) {
  let count = 0;
  walkInstructionDag(mod.functions[i]!.body, (op) => {
    if (op.op === "global.get" && op.index === 0) count++;
  });
  return count;
}

it("carries a ready edge across tail calls but a normal initializer return only proves inert reentry", () => {
  const base = fixture();
  const projected = carryRealmState(base, realm);
  expect(checks(base, 1)).toBe(2);
  expect(checks(projected, 1)).toBe(0);
  expect(checks(projected, 5)).toBe(1);
  for (const m of [base, projected]) {
    const x = instance(m);
    expect([x.guarded(), x.initRead(), x.during.value, x.guarded()]).toEqual([-1, 1, 0, 1]);
  }
});
it("keeps an unchanged block, and gives a shared one its own version where another fact holds", () => {
  const block = (body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: empty, body });
  const alone = block([n(1), { op: "drop" }]);
  const shared: NeutralInstr[] = [n(2), { op: "drop" }];
  const base = fixture();
  base.exports.push({ name: "open", desc: { kind: "func", index: 5 } });
  base.functions[5]!.body = [alone, block(shared), ...ensure, block(shared), ...compare];
  const body = carryRealmState(base, realm).functions[5]!.body;
  expect(body[0]).toBe(alone);
  const versions = body.flatMap((op) => (op.op === "block" && op !== alone ? [op.body] : []));
  expect(versions).toEqual([shared, shared]);
  expect(versions[0]).toBe(shared);
  expect(versions[1]).not.toBe(shared);
});
it("keeps failed retries and a trap leaving the state at one distinct from normal completion", () => {
  const failed = instance(carryRealmState(fixture([fail]), realm));
  expect(() => failed.initRead()).toThrow();
  expect(() => failed.initRead()).toThrow();
  expect(failed.guarded()).toBe(-1);
  const interrupted = instance(carryRealmState(fixture([{ op: "unreachable" }]), realm));
  expect(() => interrupted.initRead()).toThrow();
  expect(interrupted.initRead()).toBe(0);
  expect(interrupted.guarded()).toBe(-1);
});
it("intersects ordinary and exposed callers instead of trusting a single guarded path", () => {
  for (const expose of [
    (m: NeutralModule) => m.exports.push({ name: "open", desc: { kind: "func", index: 3 } }),
    (m: NeutralModule) => m.declaredFuncRefs.push(1),
    (m: NeutralModule) => m.functions[4]!.body.unshift(call(1), { op: "drop" }),
    (m: NeutralModule) => m.functions[4]!.body.unshift({ op: "function.value", function: 3 }, { op: "drop" }),
    (m: NeutralModule) => m.functions[2]!.body.unshift(n(0), ifEmpty([call(1), { op: "drop" }])),
  ]) {
    const m = fixture();
    expose(m);
    expect(checks(carryRealmState(m, realm), 1)).toBe(2);
  }
});
it("rejects foreign writers, exposed state, effectful reentry and nonterminal success", () => {
  const wrong = fixture([n(0), set(0)]);
  expect(carryRealmState(wrong, realm)).toBe(wrong);
  for (const mutate of [
    (m: NeutralModule) => m.functions[3]!.body.unshift(n(1), ifEmpty([n(0), set(0)])),
    (m: NeutralModule) => m.exports.push({ name: "state", desc: { kind: "global", index: 0 } }),
    (m: NeutralModule) => m.functions[0]!.body.unshift(n(1), set(1)),
    (m: NeutralModule) =>
      walkInstructionDag(m.functions[0]!.body, (op) => {
        if (op.op === "try_table") op.body.push(call(0));
      }),
  ]) {
    const m = fixture();
    mutate(m);
    expect(carryRealmState(m, realm)).toBe(m);
  }
});

function recordFixture(interrupt = false) {
  const m = fixture([call(7), set(2), ...(interrupt ? [{ op: "unreachable" } as const] : [])]);
  const obj = { kind: "ref", typeIdx: 2 } as const;
  const any = { kind: "anyref" } as const;
  const base: NeutralInstr = { op: "local.get", index: 0 };
  const cast: NeutralInstr = { op: "object.as", type: 2 };
  const make: NeutralInstr = { op: "record.new", type: 3 };
  registerRecordFactory(make, { ...realm, object: 2, record: 3, createWithPrototype: 6 });
  m.types.push(
    { kind: "struct", name: "base", final: false, superTypeIdx: -1, fields: [] },
    {
      kind: "struct",
      name: "record",
      final: true,
      superTypeIdx: 2,
      fields: [{ name: "proto", mutable: false, type: obj }],
    },
    { kind: "func", params: [obj], results: [any] },
  );
  const fallback: NeutralInstr[] = [base, cast, call(6)];
  const choice: NeutralInstr = {
    op: "if",
    blockType: { kind: "val", type: any },
    then: [base, cast, make],
    else: fallback,
  };
  const body: NeutralInstr[] = [
    { op: "record.new", type: 2 },
    { op: "local.set", index: 0 },
    n(0),
    n(1),
    { op: "i32.lt_u" },
    choice,
    { op: "object.is", type: 3 },
    { op: "i32.eqz" },
    { op: "br_if", depth: 0 },
    call(8),
    { op: "return" },
  ];
  m.functions.push(
    { name: "ordinary", typeIdx: 4, exported: false, locals: [], body: [{ op: "record.new", type: 2 }] },
    {
      name: "consumer",
      typeIdx: 1,
      exported: false,
      locals: [{ name: "proto", type: any }],
      body: [{ op: "block", blockType: empty, body }, n(0)],
    },
    { name: "check", typeIdx: 1, exported: false, locals: [], body: [...compare] },
  );
  m.exports.push({ name: "record", desc: { kind: "func", index: 7 } });
  return { m, make, choice, body, fallback };
}
it("uses the ordinary allocation before readiness and propagates the final subtype witness across a call", () => {
  for (const trap of [true, false]) {
    const { m } = recordFixture(trap);
    const projected = carryRealmState(m, realm);
    expect(checks(m, 8)).toBe(1);
    expect(checks(projected, 8)).toBe(0);
    expect(checks(projected, 7)).toBe(1);
    for (const mod of [m, projected]) {
      const x = instance(mod);
      expect(x.record()).toBe(0);
      if (trap) expect(() => x.initRead()).toThrow();
      else expect(x.initRead()).toBe(1);
      expect(x.during.value).toBe(0);
      expect(x.record()).toBe(trap ? 0 : 1);
    }
  }
});
it("requires every producer, a unique physical type, the original fallback and a non-nullable test", () => {
  for (const change of [
    ({ m }: ReturnType<typeof recordFixture>) => m.types.push({ ...m.types[3]! }),
    ({ m, choice }: ReturnType<typeof recordFixture>) => {
      if (choice.op === "if") m.functions[5]!.body.unshift({ op: "block", blockType: empty, body: choice.then });
    },
    ({ body, make }: ReturnType<typeof recordFixture>) => body.unshift({ ...make }),
    ({ choice }: ReturnType<typeof recordFixture>) => {
      if (choice.op === "if") choice.then.splice(2, 0, n(1), set(1));
    },
    ({ fallback }: ReturnType<typeof recordFixture>) => fallback.splice(2, 1, call(0)),
    ({ m }: ReturnType<typeof recordFixture>) => m.exports.push({ name: "exposed", desc: { kind: "func", index: 6 } }),
    ({ body }: ReturnType<typeof recordFixture>) =>
      body.splice(5, 3, { op: "object.as", type: 3, nullable: true }, { op: "drop" }),
    ({ m }: ReturnType<typeof recordFixture>) => m.functions[0]!.body.unshift(n(1), set(1)),
  ]) {
    const data = recordFixture();
    change(data);
    expect(checks(carryRealmState(data.m, realm), 8)).toBe(1);
  }
});

function receiverFixture(interrupt = false) {
  const m = fixture([call(7), set(2), ...(interrupt ? [{ op: "unreachable" } as const] : [])]);
  const obj = { kind: "ref_null", typeIdx: 2 } as const;
  const any = { kind: "anyref" } as const;
  const count = { name: "count", type: { kind: "i32" } as const, mutable: true };
  const cell = { name: "owner", type: obj, mutable: true };
  const view = { kind: "ref", typeIdx: 3 } as const;
  const base: NeutralInstr = { op: "local.get", index: 0 };
  const make: NeutralInstr = { op: "record.new", type: 4 };
  registerReceiverFactory(make, { ...realm, object: 2, record: 4, view: 3, createWithPrototype: 6 });
  m.types.push(
    { kind: "struct", name: "base", final: false, superTypeIdx: -1, fields: [count] },
    { kind: "struct", name: "view", final: true, superTypeIdx: -1, fields: [cell] },
    {
      kind: "struct",
      name: "promoted",
      final: true,
      superTypeIdx: 2,
      fields: [count, { name: "view", type: view, mutable: false }],
    },
    { kind: "func", params: [obj], results: [any] },
  );
  const header = n(1);
  const table: NeutralInstr[] = [
    { op: "object.null", type: 2 },
    { op: "record.new", type: 3 },
  ];
  m.globals.push({ name: "misses", type: view, mutable: false, init: [...table] });
  const first: NeutralInstr = { op: "br_if", depth: 0 };
  const promoted: NeutralInstr[] = [header, ...table, make, { op: "return" }];
  const choice = ifEmpty([base, { op: "record.get", type: 2, field: 0 }, n(1), { op: "i32.ge_u" }, ifEmpty(promoted)]);
  const body: NeutralInstr[] = [
    n(2),
    { op: "record.new", type: 2 },
    call(6),
    { op: "local.set", index: 0 },
    global(0),
    n(2),
    { op: "i32.ne" },
    first,
    base,
    { op: "object.is", type: 4 },
    { op: "i32.eqz" },
    { op: "br_if", depth: 0 },
    call(8),
    { op: "return" },
  ];
  m.functions.push(
    {
      name: "factory",
      typeIdx: 5,
      exported: false,
      locals: [],
      body: [base, { op: "object.is_null" }, { op: "i32.eqz" }, choice, header, { op: "record.new", type: 2 }],
    },
    {
      name: "consumer",
      typeIdx: 1,
      exported: false,
      locals: [{ name: "result", type: any }],
      body: [{ op: "block", blockType: empty, body }, n(0)],
    },
    { name: "check", typeIdx: 1, exported: false, locals: [], body: [...compare] },
    {
      name: "miss",
      typeIdx: 1,
      exported: false,
      locals: [],
      body: [global(3), { op: "object.as", type: 3 }, { op: "drop" }, ...compare],
    },
  );
  m.exports.push(
    { name: "record", desc: { kind: "func", index: 7 } },
    { name: "shared", desc: { kind: "func", index: 9 } },
  );
  return { m, make, body, first, promoted };
}
it("gates only promotion, preserving a shared non-null miss view and ordinary pre-init allocation", () => {
  for (const trap of [true, false]) {
    const { m } = receiverFixture(trap);
    const projected = carryRealmState(m, realm);
    expect(checks(projected, 6)).toBe(1);
    expect(checks(projected, 7)).toBe(0);
    expect(checks(projected, 8)).toBe(0);
    expect(checks(projected, 9)).toBe(1);
    for (const mod of [m, projected]) {
      // Post-pass observer returns twice the actual header count plus
      // the private subtype bit, independently of the consumer guards.
      const probe = {
        name: "allocation",
        typeIdx: 1,
        exported: true,
        locals: [{ name: "made", type: { kind: "anyref" as const } }],
        body: [
          n(2),
          { op: "record.new", type: 2 },
          call(6),
          { op: "local.tee", index: 0 },
          { op: "object.as", type: 2 },
          { op: "record.get", type: 2, field: 0 },
          n(2),
          { op: "i32.mul" },
          { op: "local.get", index: 0 },
          { op: "object.is", type: 4 },
          { op: "i32.add" },
        ] satisfies NeutralInstr[],
      };
      const x = instance({
        ...mod,
        functions: [...mod.functions, probe],
        exports: [...mod.exports, { name: "allocation", desc: { kind: "func", index: mod.functions.length } }],
      });
      expect(x.allocation()).toBe(mod === projected ? 2 : 3);
      expect([x.record(), x.shared()]).toEqual([0, 0]);
      if (trap) expect(() => x.initRead()).toThrow();
      else expect(x.initRead()).toBe(1);
      expect(x.during.value).toBe(0);
      expect([x.record(), x.shared()]).toEqual(trap ? [0, 0] : [1, 1]);
      expect(x.allocation()).toBe(trap && mod === projected ? 2 : 3);
    }
  }
});
it("requires identical pure allocation arms, exclusive producers and an identical miss edge", () => {
  for (const change of [
    ({ m }: ReturnType<typeof receiverFixture>) => m.types.push({ ...m.types[4]! }),
    ({ promoted }: ReturnType<typeof receiverFixture>) => promoted.splice(1, 0, n(1), set(1)),
    ({ promoted }: ReturnType<typeof receiverFixture>) => (promoted[0] = n(42)),
    ({ m, make }: ReturnType<typeof receiverFixture>) => m.functions[5]!.body.push({ ...make }),
    ({ first }: ReturnType<typeof receiverFixture>) => {
      if (first.op === "br_if") first.depth = 1;
    },
    ({ body }: ReturnType<typeof receiverFixture>) => body.splice(8, 0, n(1), set(1)),
  ]) {
    const data = receiverFixture();
    change(data);
    expect(checks(carryRealmState(data.m, realm), 7)).toBe(1);
  }
});

function projectedReceiverFixture(
  change: "none" | "unregistered" | "wrong-type" | "wrong-depth" | "wrong-local" | "mutable-sentinel" | "no-null",
  interrupted = false,
) {
  const { m, body } = receiverFixture(interrupted);
  const view = { kind: "ref_null", typeIdx: 3 } as const;
  const get = (index: number): PlainInstr => ({ op: "local.get", index });
  const reject = (depth = 0): PlainInstr => ({ op: "br_if", depth });
  const marker = receiverViewRealmComparison(change === "wrong-type" ? 2 : 4, 3, 3);
  m.functions[7]!.locals.push({ name: "view", type: view }, { name: "other", type: view });
  const guards: NeutralInstr[] = [
    get(1),
    global(3),
    change === "unregistered" ? { ...marker } : marker,
    reject(),
    ...(change === "no-null"
      ? []
      : [
          get(change === "wrong-local" ? 2 : 1),
          { op: "object.is_null" } as const,
          reject(change === "wrong-depth" ? 1 : 0),
        ]),
  ];
  body.splice(8, 4, ...guards);
  body.splice(
    4,
    0,
    get(0),
    { op: "object.is", type: 4 },
    {
      op: "if",
      blockType: { kind: "val", type: view },
      then: [get(0), { op: "object.as", type: 4 }, { op: "record.get", type: 4, field: 1 }],
      else: [global(3)],
    },
    { op: "local.set", index: 1 },
  );
  if (change === "wrong-depth")
    m.functions[7]!.body = [{ op: "block", blockType: empty, body: [m.functions[7]!.body[0]!] }, n(0)];
  if (change === "mutable-sentinel") m.globals[3]!.mutable = true;
  return m;
}

it("uses a registered and fully checked receiver view as the existing realm-readiness witness", () => {
  for (const interrupted of [false, true]) {
    const before = projectedReceiverFixture("none", interrupted);
    const after = carryRealmState(before, realm);
    expect(checks(before, 7)).toBe(1);
    expect(checks(after, 7)).toBe(0);
    expect(checks(after, 8)).toBe(0);
    expect(checks(after, 9)).toBe(1);
    for (const candidate of [before, after]) {
      const x = instance(candidate);
      expect(x.record()).toBe(0);
      if (interrupted) expect(() => x.initRead()).toThrow();
      else expect(x.initRead()).toBe(1);
      expect(x.during.value).toBe(0);
      expect(x.record()).toBe(interrupted ? 0 : 1);
    }
  }
});

it("retains the realm precheck for a structurally or nominally mismatched receiver view guard", () => {
  for (const mismatch of [
    "unregistered",
    "wrong-type",
    "wrong-depth",
    "wrong-local",
    "mutable-sentinel",
    "no-null",
  ] as const) {
    const before = projectedReceiverFixture(mismatch);
    const after = carryRealmState(before, realm);
    expect(checks(after, 7), mismatch).toBe(1);
    for (const candidate of [before, after]) expect(instance(candidate).record(), mismatch).toBe(0);
  }
});
