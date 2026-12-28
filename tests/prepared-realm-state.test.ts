// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { carryRealmState } from "../src/backend/wasmgc/program/realm-state.js";
import { i32Const as n, ifEmpty } from "../src/runtime/wasmgc/values/emit-idioms.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { buildStandardTryTable } from "../src/wasm/physical/exception-control.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { type Packed, packModule } from "../src/wasm/physical/packed-code.js";
import { declines, emitGc, neutralModule, type NeutralModule, onColumns } from "./helpers/neutral-programs.js";

const realm = { state: 0, initialize: 0 };
const pack = (mod: NeutralModule) => packModule(mod, false, "neutral");
const carry = (mod: Packed<NeutralModule>) => carryRealmState(mod, realm);
const carried = (mod: NeutralModule) => onColumns(carry, mod);
const isKept = (mod: NeutralModule) => declines(carry, mod);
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
  const projected = carried(base);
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
  const shared: NeutralInstr[] = [n(2), { op: "drop" }];
  const base = fixture();
  base.exports.push({ name: "open", desc: { kind: "func", index: 5 } });
  base.functions[5]!.body = [block([n(1), { op: "drop" }]), block(shared), ...ensure, block(shared), ...compare];
  const packed = pack(base);
  const blocks = ({ code, functions }: typeof packed) => {
    const { list } = functions[5]!;
    return Array.from({ length: code.end(list) - code.start(list) }, (_, at) => code.start(list) + at)
      .filter((row) => code.name(row) === "block")
      .map((row) => code.nestedIn(row)[0]!);
  };
  const [alone, before] = blocks(packed);
  const changed = carryRealmState(packed, realm);
  const [first, second, third] = blocks(changed);
  expect([first, second]).toEqual([alone, before]);
  expect(third).not.toBe(before);
  expect(changed.code.unpack(third!, new Map())).toEqual(shared);
});
it("keeps failed retries and a trap leaving the state at one distinct from normal completion", () => {
  const failed = instance(carried(fixture([fail])));
  expect(() => failed.initRead()).toThrow();
  expect(() => failed.initRead()).toThrow();
  expect(failed.guarded()).toBe(-1);
  const interrupted = instance(carried(fixture([{ op: "unreachable" }])));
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
    expect(checks(carried(m), 1)).toBe(2);
  }
});
it("rejects foreign writers, exposed state, effectful reentry and nonterminal success", () => {
  const wrong = fixture([n(0), set(0)]);
  expect(isKept(wrong)).toBe(true);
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
    expect(isKept(m)).toBe(true);
  }
});

function recordFixture(interrupt = false) {
  const m = fixture([call(7), set(2), ...(interrupt ? [{ op: "unreachable" } as const] : [])]);
  const obj = { kind: "ref", typeIdx: 2 } as const;
  const any = { kind: "anyref" } as const;
  const base: NeutralInstr = { op: "local.get", index: 0 };
  const cast: NeutralInstr = { op: "object.as", type: 2 };
  const make: NeutralInstr = {
    op: "record.new",
    type: 3,
    factory: { ...realm, object: 2, record: 3, createWithPrototype: 6 },
  };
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
    const projected = carried(m);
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
it("takes a factory for the same when another object says the same", () => {
  const { m, body, choice } = recordFixture();
  // The same choice once more, on the prototype that the first one gets.
  body.splice(2, 0, n(0), n(1), { op: "i32.lt_u" }, structuredClone(choice), { op: "drop" });
  expect(checks(carried(m), 8)).toBe(0);
});
it("leaves a block alone that another function has too", () => {
  const m = fixture();
  const shared: NeutralInstr[] = [...compare, { op: "drop" }];
  const block: NeutralInstr = { op: "block", blockType: empty, body: shared };
  m.functions[1]!.body = [...ensure, block, ...compare];
  m.functions[5]!.body = [block, ...ensure, ...compare];
  m.exports.push({ name: "open", desc: { kind: "func", index: 5 } });
  const inBlock = (mod: NeutralModule, i: number) =>
    mod.functions[i]!.body.flatMap((op) => (op.op === "block" ? op.body : []));
  const projected = carried(m);
  expect(inBlock(projected, 1)).toEqual([n(1), { op: "drop" }]);
  expect(inBlock(projected, 5)).toEqual(shared);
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
    expect(checks(carried(data.m), 8)).toBe(1);
  }
});

function receiverFixture(interrupt = false, secondary = false) {
  const m = fixture([call(7), set(2), ...(interrupt ? [{ op: "unreachable" } as const] : [])]);
  const obj = { kind: "ref_null", typeIdx: 2 } as const;
  const any = { kind: "anyref" } as const;
  const count = { name: "count", type: { kind: "i32" } as const, mutable: true };
  const cell = { name: "owner", type: obj, mutable: true };
  const view = { kind: "ref", typeIdx: 3 } as const;
  const base: NeutralInstr = { op: "local.get", index: 0 };
  const fields = secondary ? [cell, count] : [count];
  const make: NeutralInstr = {
    op: "record.new",
    type: 4,
    factory: { ...realm, object: 2, record: 4, view: 3, createWithPrototype: 6 },
  };
  m.types.push(
    { kind: "struct", name: "base", final: false, superTypeIdx: -1, fields },
    { kind: "struct", name: "view", final: true, superTypeIdx: -1, fields: [cell] },
    {
      kind: "struct",
      name: "promoted",
      final: true,
      superTypeIdx: 2,
      fields: [...fields, { name: "view", type: view, mutable: false }],
    },
    { kind: "func", params: [obj], results: [any] },
  );
  const header = secondary ? [base, n(1)] : [n(1)];
  const table: NeutralInstr[] = [
    { op: "object.null", type: 2 },
    { op: "record.new", type: 3 },
  ];
  m.globals.push({ name: "misses", type: view, mutable: false, init: [...table] });
  const first: NeutralInstr = { op: "br_if", depth: 0 };
  const promoted: NeutralInstr[] = [...header, ...table, make, { op: "return" }];
  const threshold: NeutralInstr[] = [n(1)];
  if (secondary)
    threshold.push(n(2), base, { op: "record.get", type: 2, field: 0 }, { op: "object.is_null" }, { op: "select" });
  const choice = ifEmpty([
    base,
    { op: "record.get", type: 2, field: fields.length - 1 },
    ...threshold,
    { op: "i32.ge_u" },
    ifEmpty(promoted),
  ]);
  const body: NeutralInstr[] = [
    ...(secondary ? [{ op: "object.null", type: 2 } as const] : []),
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
      body: [base, { op: "object.is_null" }, { op: "i32.eqz" }, choice, ...header, { op: "record.new", type: 2 }],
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
  return { m, make, body, first, promoted, choice };
}
it("authenticates the pure prototype threshold before removing the consumer realm check", () => {
  for (const effect of [false, true]) {
    const { m, choice } = receiverFixture(false, true);
    if (choice.op !== "if") throw new Error("Missing promotion choice");
    if (effect) choice.then.splice(3, 0, n(0), set(1));
    const projected = carried(m);
    expect(checks(projected, 6)).toBe(effect ? 0 : 1);
    expect(checks(projected, 7)).toBe(effect ? 1 : 0);
    const x = instance(projected);
    expect(x.record()).toBe(0);
    expect(x.initRead()).toBe(1);
    expect(x.record()).toBe(1);
  }
});
it("gates only promotion, preserving a shared non-null miss view and ordinary pre-init allocation", () => {
  for (const trap of [true, false]) {
    const { m } = receiverFixture(trap);
    const projected = carried(m);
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
    expect(checks(carried(data.m), 7)).toBe(1);
  }
});
