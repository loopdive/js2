// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { carryLocalReferenceFacts } from "../src/backend/wasmgc/program/local-reference-facts.js";
import { buildStandardTryTable } from "../src/wasm/physical/exception-control.js";
import { forgetCode } from "../src/wasm/physical/code-columns.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import type { ValType } from "../src/wasm/model/instructions.js";
import type { WasmFunction } from "../src/wasm/model/module-records.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { emitGc, neutralModule, type NeutralModule } from "./helpers/neutral-programs.js";

const i32 = { kind: "i32" } as const;
const ref = { kind: "ref_null", typeIdx: 0 } as const;
const any = { kind: "anyref" } as const;
const empty = { kind: "empty" } as const;
const result = { kind: "val", type: i32 } as const;
const n = (value: number): PlainInstr => ({ op: "i32.const", value });
const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const tee = (index: number): PlainInstr => ({ op: "local.tee", index });
const nil: NeutralInstr = { op: "object.null", type: 0 };
const isNull: NeutralInstr = { op: "object.is_null" };
const objectTest: NeutralInstr = { op: "object.is", type: 0 };
const field: NeutralInstr = { op: "record.get", type: 0, field: 0 };
const record: NeutralInstr[] = [n(9), { op: "record.new", type: 0 }];

function module(body: NeutralInstr[], locals: ValType[] = [ref]): NeutralModule {
  const mod = neutralModule();
  mod.types.push(
    { kind: "struct", name: "Record", fields: [{ name: "number", type: i32, mutable: true }] },
    { kind: "func", params: [i32], results: [i32] },
    { kind: "func", params: [], results: [] },
  );
  mod.functions.push({
    name: "run",
    typeIdx: 1,
    body,
    locals: locals.map((type, index) => ({ name: "v" + index, type })),
    exported: true,
  });
  mod.exports.push({ name: "run", desc: { kind: "func", index: 0 } });
  return mod;
}

function branchValue(): NeutralInstr[] {
  return [get(0), { op: "if", blockType: { kind: "val", type: ref }, then: record, else: [nil] }];
}

function runner(mod: NeutralModule) {
  const instance = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(mod))));
  return instance.exports.run as (mode: number) => number;
}

function count(mod: NeutralModule) {
  let tests = 0;
  walkInstructionDag(mod.functions[0]!.body, (op) => {
    if (op.op === "object.is_null" || op.op === "object.is") tests++;
  });
  return tests;
}

it("uses both null-test edges across aliases and keeps a removed tee's assignment", () => {
  const before = module(
    [
      ...branchValue(),
      tee(1),
      set(2),
      get(1),
      isNull,
      { op: "i32.eqz" },
      {
        op: "if",
        blockType: result,
        then: [get(2), tee(3), isNull, get(3), field, { op: "i32.add" }, get(2), objectTest, { op: "i32.add" }],
        else: [get(2), isNull, get(2), objectTest, { op: "i32.add" }],
      },
    ],
    [ref, ref, ref],
  );
  const after = carryLocalReferenceFacts(before);
  expect(count(before)).toBe(5);
  expect(count(after)).toBe(1);
  expect(runner(after)(1)).toBe(10);
  expect(runner(after)(0)).toBe(1);
});

it("keeps a failed type test distinct from null and handles nullable casts", () => {
  const before = module(
    [
      get(0),
      { op: "if", blockType: { kind: "val", type: any }, then: [n(3), { op: "integer.box" }], else: [nil] },
      set(1),
      get(1),
      objectTest,
      { op: "if", blockType: result, then: [n(-1)], else: [get(1), objectTest, get(1), isNull, { op: "i32.add" }] },
    ],
    [any],
  );
  const after = carryLocalReferenceFacts(before);
  expect(count(after)).toBe(2);
  expect(runner(after)(0)).toBe(1);
  expect(runner(after)(1)).toBe(0);
  const cast = module([...branchValue(), { op: "object.as", type: 0, nullable: true }, tee(1), isNull]);
  const projected = carryLocalReferenceFacts(cast);
  expect(count(projected)).toBe(1);
  expect(runner(projected)(0)).toBe(1);
  expect(runner(projected)(1)).toBe(0);
});

it("meets actual label exits and never revives a local across a conflicting branch", () => {
  function fixture(overwrite: boolean) {
    return module([
      ...branchValue(),
      set(1),
      {
        op: "block",
        blockType: empty,
        body: [
          get(1),
          isNull,
          { op: "br_if", depth: 0 },
          get(1),
          isNull,
          { op: "drop" },
          ...(overwrite ? [nil, set(1)] : []),
        ],
      },
      get(1),
      isNull,
    ]);
  }
  const joined = carryLocalReferenceFacts(fixture(true));
  expect(count(joined)).toBe(1);
  expect(runner(joined)(0)).toBe(1);
  expect(runner(joined)(1)).toBe(1);
  const conflicting = carryLocalReferenceFacts(fixture(false));
  expect(count(conflicting)).toBe(2);
  expect(runner(conflicting)(0)).toBe(1);
  expect(runner(conflicting)(1)).toBe(0);
});

it("learns from successful dereferences but accounts for copies changed on loop backedges", () => {
  const dereference = module(
    [...branchValue(), tee(1), set(2), get(2), field, { op: "drop" }, get(1), isNull],
    [ref, ref],
  );
  const after = carryLocalReferenceFacts(dereference);
  expect(count(after)).toBe(0);
  expect(runner(after)(1)).toBe(0);
  expect(() => runner(after)(0)).toThrow(WebAssembly.RuntimeError);
  const loop = module(
    [
      ...record,
      tee(1),
      set(2),
      {
        op: "loop",
        blockType: empty,
        body: [get(1), isNull, set(3), nil, set(1), get(0), n(1), { op: "i32.sub" }, tee(0), { op: "br_if", depth: 0 }],
      },
      get(3),
      get(2),
      isNull,
      { op: "i32.add" },
    ],
    [ref, ref, i32],
  );
  const loops = carryLocalReferenceFacts(loop);
  expect(count(loops)).toBe(1);
  expect(runner(loops)(1)).toBe(0);
  expect(runner(loops)(2)).toBe(1);
});

it("does not leak normal-flow evidence into exception exits or reused branch bodies", () => {
  const exceptional = module([
    ...record,
    set(1),
    buildStandardTryTable(
      empty,
      [get(0), { op: "if", blockType: empty, then: [nil, set(1), { op: "throw", tagIdx: 0 }] }],
      [{ kind: "catch_all", body: [] }],
    ),
    get(1),
    isNull,
  ]);
  exceptional.tags.push({ typeIdx: 2, name: "failure" });
  const caught = carryLocalReferenceFacts(exceptional);
  expect(count(caught)).toBe(1);
  expect(runner(caught)(0)).toBe(0);
  expect(runner(caught)(1)).toBe(1);
  const shared = [get(1), isNull];
  const dag = carryLocalReferenceFacts(
    module([...branchValue(), tee(1), isNull, { op: "if", blockType: result, then: shared, else: shared }]),
  );
  expect(count(dag)).toBe(2);
  expect(runner(dag)(0)).toBe(1);
  expect(runner(dag)(1)).toBe(0);
});

function add(mod: NeutralModule, name: string, params: ValType[], results: ValType[], body: NeutralInstr[]) {
  const typeIdx = mod.types.push({ kind: "func", params, results }) - 1;
  return mod.functions.push({ name, typeIdx, body, locals: [], exported: false }) - 1;
}
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const tail = (funcIdx: number): PlainInstr => ({ op: "return_call", funcIdx });
function countIn(mod: NeutralModule, index: number) {
  let tests = 0;
  walkInstructionDag(mod.functions[index]!.body, (op) => {
    if (op.op === "object.is" || op.op === "object.is_null") tests++;
  });
  return tests;
}

it("carries non-null known object arguments through private direct and tail calls", () => {
  const before = module([]);
  const use = add(before, "use", [any], [i32], [get(0), objectTest, get(0), isNull, { op: "i32.sub" }]);
  const bridge = add(before, "bridge", [any], [i32], [get(0), tail(use)]);
  before.functions[0]!.body = [...record, call(bridge)];
  const after = carryLocalReferenceFacts(before);
  expect(countIn(after, use)).toBe(0);
  expect(runner(after)(0)).toBe(1);
});

it("joins normal explicit, implicit and tail results while preserving the original trap", () => {
  const before = module([]);
  const obj = { kind: "val", type: ref } as const;
  const make = add(
    before,
    "make",
    [i32],
    [ref],
    [get(0), { op: "if", blockType: empty, then: [...record, { op: "return" }] }, ...record],
  );
  const tailMake = add(
    before,
    "tailMake",
    [i32],
    [ref],
    [get(0), { op: "if", blockType: empty, then: [get(0), tail(make)] }, { op: "unreachable" }],
  );
  before.functions[0]!.body = [get(0), call(tailMake), tee(1), isNull, get(1), objectTest, { op: "i32.sub" }];
  const after = carryLocalReferenceFacts(before);
  expect(countIn(after, 0)).toBe(0);
  expect(runner(after)(1)).toBe(-1);
  expect(() => runner(after)(0)).toThrow(WebAssembly.RuntimeError);
  // An opaque implicit-function label exit may carry another normal result.
  before.functions[make]!.body = [
    get(0),
    {
      op: "if",
      blockType: obj,
      then: [...record],
      else: [nil, { op: "br", depth: 1 }],
    },
  ];
  before.functions[tailMake]!.body = [get(0), tail(make)];
  const mixed = carryLocalReferenceFacts(before);
  expect(countIn(mixed, 0)).toBeGreaterThan(0);
  expect(runner(mixed)(0)).toBe(1);
});

it("preserves mixed call inputs at an exposed function and from a skipped exception region", () => {
  const before = module([]);
  const exposed = add(before, "publicTest", [ref], [i32], [get(0), isNull]);
  before.exports.push({ name: "publicTest", desc: { kind: "func", index: exposed } });
  before.functions[0]!.body = [...record, call(exposed)];
  const open = carryLocalReferenceFacts(before);
  expect(countIn(open, exposed)).toBe(1);
  const publicTest = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(open)))).exports
    .publicTest as (v: null) => number;
  expect(publicTest(null)).toBe(1);

  const privateCase = module([], [ref, i32]);
  const use = add(privateCase, "privateTest", [ref], [i32], [get(0), isNull]);
  privateCase.functions[0]!.body = [
    ...record,
    call(use),
    set(2),
    buildStandardTryTable(
      empty,
      [get(0), { op: "if", blockType: empty, then: [nil, call(use), set(2)] }],
      [{ kind: "catch_all", body: [] }],
    ),
    get(2),
  ];
  const closed = carryLocalReferenceFacts(privateCase);
  expect(countIn(closed, use)).toBe(1);
  expect(runner(closed)(0)).toBe(0);
  expect(runner(closed)(1)).toBe(1);
});

it("keeps earlier actual arguments when a later argument overwrites the same local", () => {
  const before = module([]);
  const use = add(before, "ordered", [ref, ref], [i32], [get(0), isNull, get(1), isNull, { op: "i32.sub" }]);
  before.functions[0]!.body = [...record, set(1), get(1), nil, tee(1), call(use)];
  const after = carryLocalReferenceFacts(before);
  expect(countIn(after, use)).toBe(0);
  expect(runner(after)(0)).toBe(-1);
});

it("does not infer an argument fact from only the initial entry of a recursive target", () => {
  const before = module([]);
  const recurse = add(before, "recurse", [i32, ref], [i32], []);
  before.functions[recurse]!.body = [
    get(0),
    { op: "if", blockType: result, then: [n(0), nil, tail(recurse)], else: [get(1), isNull] },
  ];
  before.functions[0]!.body = [get(0), ...record, call(recurse)];
  const after = carryLocalReferenceFacts(before);
  expect(countIn(after, recurse)).toBe(1);
  expect(runner(after)(0)).toBe(0);
  expect(runner(after)(1)).toBe(1);
});

it("does not infer entry facts from direct callers of an address-taken target", () => {
  const before = module([]);
  const use = add(before, "addressTaken", [ref], [i32], [get(0), isNull]);
  before.declaredFuncRefs.push(use);
  before.functions[0]!.body = [
    get(0),
    {
      op: "if",
      blockType: result,
      then: [...record, call(use)],
      else: [
        nil,
        { op: "function.value", function: use },
        { op: "function.call", type: before.functions[use]!.typeIdx },
      ],
    },
  ];
  const after = carryLocalReferenceFacts(before);
  expect(countIn(after, use)).toBe(1);
  expect(runner(after)(0)).toBe(1);
  expect(runner(after)(1)).toBe(0);
});

it("meets reference results from nested if arms and through an exiting loop", () => {
  const objectResult = { kind: "val", type: any } as const;
  const before = module(
    [
      get(0),
      { op: "i32.eqz" },
      {
        op: "if",
        blockType: objectResult,
        then: [...record],
        else: [
          {
            op: "loop",
            blockType: objectResult,
            body: [
              get(0),
              n(1),
              { op: "i32.sub" },
              tee(0),
              n(0),
              { op: "i32.gt_s" },
              { op: "br_if", depth: 0 },
              ...record,
            ],
          },
        ],
      },
      tee(1),
      objectTest,
    ],
    [any],
  );
  const after = carryLocalReferenceFacts(before);
  expect(count(after)).toBe(0);
  expect(runner(after)(3)).toBe(1);
  expect(runner(after)(0)).toBe(1);
});

it("meets the non-null value carried through an outer branch with the binder's normal result", () => {
  const objectResult = { kind: "val", type: any } as const;
  const before = module([], [ref, any]);
  const resolver = add(before, "resolver", [], [any], [...record]);
  before.functions[0]!.body = [
    ...branchValue(),
    set(1),
    {
      op: "block",
      blockType: objectResult,
      body: [{ op: "block", blockType: empty, body: [get(1), { op: "br_on_non_null", depth: 1 }] }, call(resolver)],
    },
    tee(2),
    objectTest,
  ];
  const after = carryLocalReferenceFacts(before);
  expect(count(after)).toBe(0);
  expect(runner(after)(0)).toBe(1);
  expect(runner(after)(1)).toBe(1);
  before.functions[resolver]!.body = [nil];
  const nullable = carryLocalReferenceFacts(before);
  expect(count(nullable)).toBe(1);
  expect(runner(nullable)(0)).toBe(0);
  expect(runner(nullable)(1)).toBe(1);
});

it("meets direct branch results and declines when a condition hides the payload", () => {
  const objectResult = { kind: "val", type: ref } as const;
  const fixture = (conditional: boolean) =>
    module([
      {
        op: "block",
        blockType: objectResult,
        body: [
          get(0),
          {
            op: "if",
            blockType: empty,
            then: conditional
              ? [nil, get(0), { op: "br_if", depth: 1 }, { op: "drop" }]
              : [...record, { op: "br", depth: 1 }],
          },
          ...record,
        ],
      },
      tee(1),
      isNull,
    ]);
  const proved = fixture(false);
  const mixed = fixture(true);
  const after = carryLocalReferenceFacts(proved);
  expect(count(after)).toBe(0);
  expect(runner(after)(0)).toBe(0);
  expect(runner(after)(1)).toBe(0);
  const unknown = carryLocalReferenceFacts(mixed);
  expect(count(unknown)).toBe(1);
  expect(runner(unknown)(0)).toBe(0);
  expect(runner(unknown)(1)).toBe(1);
});

const owner = { kind: "ref_null", typeIdx: 3 } as const;
const box: NeutralInstr = { op: "record.new", type: 3 };
const load: NeutralInstr = { op: "record.get", type: 3, field: 0 };
const clear: NeutralInstr = { op: "record.set", type: 3, field: 0 };
function cells(mutable: boolean, type: ValType = any, locals: ValType[] = [owner]) {
  const mod = module([], locals);
  mod.types.push({ kind: "struct", name: "Cell", fields: [{ name: "payload", type, mutable }] });
  return mod;
}

it.each(["call", "tail", "shared"])("joins indirect exits and forgets mutable fields (%s)", (mode) => {
  const mod = cells(true, any, [owner, any, ref]);
  const write = add(mod, "write", [owner], [ref], [get(0), nil, clear, ...record]);
  mod.tables.push({ elementType: "funcref", min: 1 });
  mod.elements.push({ tableIdx: 0, offset: [n(0)], funcIndices: [write] });
  const target = { typeIdx: mod.functions[write]!.typeIdx, tableIdx: 0 };
  const invoke: NeutralInstr[] = [get(0), n(0)];
  if (mode === "call") invoke.push({ op: "call_indirect", ...target }, { op: "return" });
  else invoke.push({ op: "return_call_indirect", ...target });
  const branch = (value: number): NeutralInstr[] => [
    get(1),
    n(value),
    { op: "i32.eq" },
    { op: "if", blockType: empty, then: invoke },
  ];
  const body = mode === "shared" ? [...branch(1), ...branch(2), nil] : [...branch(1), nil];
  const bridge = add(mod, "bridge", [owner, i32], [ref], body);

  // The indirect exit returns a record and clears the previously read field.
  const save = [...record, box, tee(1), load, set(2)];
  const returned = [get(1), get(0), call(bridge), tee(3), isNull];
  mod.functions[0]!.body = [...save, ...returned, get(1), load, isNull, { op: "i32.sub" }];
  const before = runner(mod);
  const after = runner(carryLocalReferenceFacts(mod));
  const expected = mode === "shared" ? [1, -1, -1] : [1, -1, 1];
  expect([before(0), before(1), before(2)]).toEqual(expected);
  expect([after(0), after(1), after(2)]).toEqual(expected);
});

it("keeps a trapping struct.get when its declared non-null field makes the result test constant", () => {
  const mod = cells(false, { kind: "ref", typeIdx: 0 });
  mod.functions[0]!.body = [
    get(0),
    {
      op: "if",
      blockType: { kind: "val", type: owner },
      then: [...record, box],
      else: [{ op: "object.null", type: 3 }],
    },
    load,
    isNull,
  ];
  const after = carryLocalReferenceFacts(mod);
  expect(after.functions[0]!.body.slice(-3)).toMatchObject([load, { op: "drop" }, n(0)]);
  expect(runner(after)(1)).toBe(0);
  expect(() => runner(after)(0)).toThrow(WebAssembly.RuntimeError);
});

it("tracks nested fields through local copies across calls only for immutable paths", () => {
  for (const mutable of [false, true]) {
    const outer = { kind: "ref_null", typeIdx: 4 } as const;
    const mod = cells(mutable, any, [outer, outer]);
    mod.types.push({ kind: "struct", name: "Parent", fields: [{ name: "cell", type: owner, mutable: false }] });
    const child: NeutralInstr = { op: "record.get", type: 4, field: 0 };
    const update = add(mod, "update", [owner], [], mutable ? [get(0), nil, clear] : []);
    mod.functions[0]!.body = [
      ...branchValue(),
      box,
      { op: "record.new", type: 4 },
      tee(1),
      set(2),
      get(1),
      child,
      load,
      objectTest,
      {
        op: "if",
        blockType: result,
        then: [get(2), child, call(update), get(2), child, load, objectTest],
        else: [get(2), child, load, objectTest],
      },
    ];
    const after = carryLocalReferenceFacts(mod);
    expect(count(after)).toBe(mutable ? 2 : 1);
    expect(runner(after)(1)).toBe(mutable ? 0 : 1);
    expect(runner(after)(0)).toBe(0);
  }
});

it("intersects field proofs over all direct callers and forwards them through a tail helper", () => {
  for (const conflicting of [false, true]) {
    const mod = cells(true);
    const use = add(mod, "use", [owner], [i32], [get(0), load, objectTest]);
    const relay = add(mod, "relay", [owner], [i32], [get(0), tail(use)]);
    mod.functions[0]!.body = [
      ...branchValue(),
      box,
      tee(1),
      load,
      objectTest,
      { op: "if", blockType: result, then: [get(1), call(relay)], else: conflicting ? [get(1), call(relay)] : [n(0)] },
    ];
    const after = carryLocalReferenceFacts(mod);
    expect(countIn(after, use)).toBe(conflicting ? 1 : 0);
    expect(runner(after)(1)).toBe(1);
    expect(runner(after)(0)).toBe(0);
  }
});

it("kills mutable fields through equivalent type aliases at joins and exception exits, but retains the snapshot", () => {
  for (const exceptional of [false, true]) {
    const mod = cells(true, any, [owner, any]);
    mod.types.push({ kind: "struct", name: "Alias", fields: [{ name: "other", type: any, mutable: true }] });
    mod.tags.push({ typeIdx: 2, name: "failure" });
    const update: NeutralInstr[] = [get(1), { op: "object.as", type: 4 }, nil, { op: "record.set", type: 4, field: 0 }];
    if (exceptional) update.push({ op: "throw", tagIdx: 0 });
    const arm: NeutralInstr = { op: "if", blockType: empty, then: update };
    const mutation: NeutralInstr[] = exceptional
      ? [buildStandardTryTable(empty, [get(0), arm], [{ kind: "catch_all", body: [] }])]
      : [get(0), arm];
    mod.functions[0]!.body = [
      ...record,
      box,
      tee(1),
      load,
      tee(2),
      isNull,
      { op: "if", blockType: empty, then: [{ op: "unreachable" }] },
      ...mutation,
      get(1),
      load,
      isNull,
      get(2),
      isNull,
      { op: "i32.add" },
    ];
    const after = carryLocalReferenceFacts(mod);
    expect(count(after)).toBe(2);
    expect(runner(after)(0)).toBe(0);
    expect(runner(after)(1)).toBe(1);
  }
});

it("does not reuse mutable fields on a loop backedge", () => {
  const mod = cells(true, any, [owner, i32]);
  mod.functions[0]!.body = [
    ...record,
    box,
    tee(1),
    load,
    { op: "object.non_null" },
    { op: "drop" },
    {
      op: "loop",
      blockType: empty,
      body: [
        get(1),
        load,
        isNull,
        set(2),
        get(1),
        nil,
        clear,
        get(0),
        n(1),
        { op: "i32.sub" },
        tee(0),
        { op: "br_if", depth: 0 },
      ],
    },
    get(2),
  ];
  const after = carryLocalReferenceFacts(mod);
  expect(count(after)).toBe(1);
  expect(runner(after)(1)).toBe(0);
  expect(runner(after)(2)).toBe(1);
});

it("shares an inherited offset across types, ignoring unrelated writes but not stores through the base", () => {
  const mod = cells(true);
  const fields = [{ name: "payload", type: any, mutable: true }];
  mod.types[3] = { kind: "struct", name: "Base", superTypeIdx: -1, fields };
  mod.types.push({
    kind: "struct",
    name: "Child",
    superTypeIdx: 3,
    final: true,
    fields: [...fields, { name: "other", type: any, mutable: true }],
  });
  const baseRead: NeutralInstr[] = [
    get(1),
    { op: "object.as", type: 4 },
    { op: "record.get", type: 4, field: 0 },
    isNull,
  ];
  mod.functions[0]!.body = [
    ...record,
    nil,
    { op: "record.new", type: 4 },
    tee(1),
    load,
    { op: "object.non_null" },
    { op: "drop" },
    get(1),
    { op: "object.as", type: 4 },
    nil,
    { op: "record.set", type: 4, field: 1 },
    ...baseRead,
    get(1),
    nil,
    clear,
    ...baseRead,
    { op: "i32.add" },
  ];
  const after = carryLocalReferenceFacts(mod);
  expect(count(after)).toBe(0);
  expect(runner(mod)(1)).toBe(1);
  expect(runner(after)(1)).toBe(1);
});

const global = (index: number): PlainInstr => ({ op: "global.get", index });
const eqref = { kind: "eqref" } as const;
const equal: NeutralInstr = { op: "object.same" };
const nonNull: NeutralInstr = { op: "object.non_null" };
const eqCast: NeutralInstr = { op: "object.as", type: -19 };

function comparisons(mod: NeutralModule, index: number) {
  let count = 0;
  walkInstructionDag(mod.functions[index]!.body, (op) => {
    if (op.op === "object.same") count++;
  });
  return count;
}

it("carries an immutable global through a last-argument tee and more than one direct edge", () => {
  const before = module([], [eqref]);
  const base = before.types[0]!;
  if (base.kind !== "struct") throw new Error("missing fixture object type");
  before.types[0] = { ...base, superTypeIdx: -1, final: false };
  before.types.push({ ...base, name: "Literal", superTypeIdx: 0, final: true });
  before.globals.push({ name: "original", type: ref, mutable: false, init: [n(9), { op: "record.new", type: 3 }] });
  const leaf = add(
    before,
    "test",
    [i32, eqref],
    [i32],
    [
      get(0),
      get(1),
      nonNull,
      global(0),
      equal,
      { op: "i32.add" },
      get(1),
      { op: "object.is", type: 3 },
      { op: "i32.add" },
      get(1),
      eqCast,
      global(0),
      equal,
      { op: "i32.add" },
    ],
  );
  const middle = add(before, "bridge", [eqref], [i32], [n(7), get(0), tail(leaf)]);
  const relay = add(before, "relay", [eqref], [i32], [get(0), call(middle)]);
  before.functions[0]!.body = [global(0), tee(1), call(relay)];
  const after = carryLocalReferenceFacts(before);
  expect(comparisons(after, leaf)).toBe(0);
  expect(countIn(after, leaf)).toBe(0);
  expect(after.functions[leaf]!.body.some((op) => op.op === "object.as" || op.op === "object.non_null")).toBe(false);
  expect(after.functions[0]!.body).toContainEqual(tee(1));
  expect(runner(after)(0)).toBe(runner(before)(0));
  expect(runner(after)(0)).toBe(10);
});

it("folds a same-global result across a branch and keeps its effectful producer in order", () => {
  const before = module([]);
  before.globals.push(
    { name: "first", type: ref, mutable: false, init: [...record] },
    { name: "second", type: ref, mutable: false, init: [...record] },
    { name: "effects", type: i32, mutable: true, init: [n(0)] },
  );
  const choose = add(
    before,
    "choose",
    [i32],
    [ref],
    [
      n(12),
      { op: "global.set", index: 2 },
      get(0),
      { op: "if", blockType: { kind: "val", type: ref }, then: [global(0)], else: [global(0)] },
    ],
  );
  before.functions[0]!.body = [get(0), call(choose), global(0), equal, global(2), { op: "i32.add" }];
  const after = carryLocalReferenceFacts(before);
  expect(comparisons(after, 0)).toBe(0);
  expect(after.functions[0]!.body.slice(0, 4)).toMatchObject([get(0), call(choose), { op: "drop" }, n(1)]);
  expect(runner(after)(0)).toBe(13);
  expect(runner(after)(1)).toBe(13);
  const branch = before.functions[choose]!.body.at(-1)!;
  if (branch.op !== "if") throw new Error("missing result branch");
  branch.else = [global(1)];
  forgetCode();
  const mixed = carryLocalReferenceFacts(before);
  expect(comparisons(mixed, 0)).toBe(1);
  expect(runner(mixed)(0)).toBe(12);
  expect(runner(mixed)(1)).toBe(13);
});

it("retains a trapping non-null cast on an identical nullable global", () => {
  const before = module([global(0), nonNull, global(0), equal]);
  before.globals.push({ name: "nullable", type: ref, mutable: false, init: [nil] });
  const after = carryLocalReferenceFacts(before);
  expect(comparisons(after, 0)).toBe(0);
  expect(after.functions[0]!.body).toMatchObject([global(0), nonNull, { op: "drop" }, n(1)]);
  expect(() => runner(after)(0)).toThrow(WebAssembly.RuntimeError);
});

it("never infers inequality for distinct globals or equates mutable reads and overwritten snapshots", () => {
  const before = module([
    global(0),
    global(1),
    equal,
    global(2),
    set(1),
    global(3),
    { op: "global.set", index: 2 },
    get(1),
    global(2),
    equal,
    { op: "i32.add" },
    get(1),
    global(3),
    tee(1),
    equal,
    { op: "i32.add" },
  ]);
  before.globals.push(
    { name: "first", type: ref, mutable: false, init: [...record] },
    { name: "same", type: ref, mutable: false, init: [global(0)] },
    { name: "mutable", type: ref, mutable: true, init: [global(0)] },
    { name: "other", type: ref, mutable: false, init: [...record] },
  );
  const after = carryLocalReferenceFacts(before);
  expect(comparisons(after, 0)).toBe(3);
  expect(runner(after)(0)).toBe(runner(before)(0));
  expect(runner(after)(0)).toBe(1);
});

it("folds only the compared top operands when the same local reference was copied", () => {
  const before = module([n(7), ...record, tee(1), get(1), equal, { op: "i32.add" }]);
  const after = carryLocalReferenceFacts(before);
  expect(comparisons(after, 0)).toBe(0);
  expect(after.functions[0]!.body).toContainEqual(tee(1));
  expect(runner(after)(0)).toBe(8);
});

function fieldLoads(fn: WasmFunction<NeutralInstr>, typeIdx = 3) {
  let count = 0;
  walkInstructionDag(fn.body, (op) => {
    if (op.op === "record.get" && op.type === typeIdx && op.field === 0) count++;
  });
  return count;
}

it("uses a live same-typed snapshot across a join and preserves evaluation of a receiver tee", () => {
  const mod = cells(true, any, [owner, any, owner]);
  mod.functions[0]!.body = [
    ...record,
    box,
    tee(1),
    load,
    set(2),
    get(0),
    { op: "if", blockType: empty, then: [get(1), set(3)] },
    get(1),
    tee(3),
    load,
    { op: "object.as", type: 0 },
    field,
  ];
  const after = carryLocalReferenceFacts(mod);
  expect(fieldLoads(after.functions[0]!)).toBe(1);
  expect(after.functions[0]!.body.slice(-6)).toMatchObject([
    get(1),
    tee(3),
    { op: "drop" },
    get(2),
    { op: "object.as", type: 0 },
    field,
  ]);
  for (const mode of [0, 1]) expect(runner(after)(mode)).toBe(9);
});

it("reuses a reference store but invalidates it through alias stores and calls", () => {
  const fixture = (effect: "none" | "alias" | "call") => {
    const mod = cells(true, any, [owner, any, owner]);
    const clearThrough = add(mod, "update", [owner], [], [get(0), nil, clear]);
    mod.functions[0]!.body = [
      nil,
      box,
      tee(1),
      set(3),
      ...record,
      set(2),
      get(1),
      get(2),
      clear,
      ...(effect === "alias" ? [get(3), nil, clear] : effect === "call" ? [get(3), call(clearThrough)] : []),
      get(1),
      load,
      isNull,
    ];
    return mod;
  };
  const direct = carryLocalReferenceFacts(fixture("none"));
  expect(fieldLoads(direct.functions[0]!)).toBe(0);
  expect(direct.functions[0]!.body).toContainEqual(clear);
  expect(runner(direct)(0)).toBe(0);
  for (const effect of ["alias", "call"] as const) {
    const after = carryLocalReferenceFacts(fixture(effect));
    expect(fieldLoads(after.functions[0]!)).toBe(1);
    expect(runner(after)(0)).toBe(1);
  }
});

it("uses dedicated scratch for unusable locals but declines a partial-path snapshot", () => {
  for (const mode of ["overwritten", "wider", "join"] as const) {
    const slot = mode === "wider" ? any : ref;
    const mod = cells(false, ref, [owner, slot]);
    const read = [get(1), load, set(2)];
    mod.functions[0]!.body = [
      ...record,
      box,
      set(1),
      ...(mode === "join" ? ([get(0), { op: "if", blockType: empty, then: read }] as NeutralInstr[]) : read),
      ...(mode === "overwritten" ? [nil, set(2)] : []),
      get(1),
      load,
      field,
    ];
    const after = carryLocalReferenceFacts(mod);
    expect(fieldLoads(after.functions[0]!), mode).toBe(mode === "join" ? 2 : 1);
    expect(after.functions[0]!.locals, mode).toHaveLength(mode === "join" ? 2 : 3);
    for (const input of [0, 1]) expect(runner(after)(input)).toBe(9);
  }
});

it("preserves a trapping receiver cast even when the following load is redundant", () => {
  const mod = cells(false, any, [owner, any]);
  mod.types.push({
    kind: "struct",
    name: "Different",
    fields: [
      { name: "payload", type: any, mutable: false },
      { name: "other", type: i32, mutable: false },
    ],
  });
  const cast: NeutralInstr = { op: "object.as", type: 4 };
  mod.functions[0]!.body = [
    ...record,
    box,
    tee(1),
    load,
    set(2),
    get(1),
    cast,
    { op: "record.get", type: 4, field: 0 },
    isNull,
  ];
  const after = carryLocalReferenceFacts(mod);
  expect(fieldLoads(after.functions[0]!)).toBe(1);
  expect(fieldLoads(after.functions[0]!, 4)).toBe(0);
  expect(after.functions[0]!.body).toContainEqual(cast);
  expect(() => runner(after)(0)).toThrow(WebAssembly.RuntimeError);
});

it("does not introduce a nondefaultable scratch get after a dynamically proven branch", () => {
  const nondefaultable = { kind: "ref", typeIdx: 0 } as const;
  const mod = cells(false, nondefaultable, [owner, nondefaultable]);
  mod.functions[0]!.body = [
    ...record,
    box,
    set(1),
    n(1),
    { op: "if", blockType: empty, then: [get(1), load, set(2)] },
    get(1),
    load,
    field,
  ];
  const after = carryLocalReferenceFacts(mod);
  expect(fieldLoads(after.functions[0]!)).toBe(2);
  expect(runner(after)(0)).toBe(9);
});

it("retains mutable field proofs across read-only calls and recursive disjoint writes", () => {
  for (const effect of ["read-only", "disjoint", "alias", "indirect"] as const) {
    const mod = cells(true, any, [owner, any, owner]);
    const fields = [
      { name: "payload", type: any, mutable: true },
      { name: "other", type: any, mutable: true },
    ];
    mod.types[3] = { kind: "struct", name: "Cell", fields };
    mod.types.push({ kind: "struct", name: "EquivalentCell", fields });
    const aliasType: ValType = { kind: "ref_null", typeIdx: 4 };
    const leaf = add(mod, "leaf", [aliasType], [], [get(0), load, { op: "drop" }]);
    const bridge = add(mod, "bridge", [aliasType, i32], [], []);
    if (effect === "disjoint" || effect === "alias") {
      const slot = effect === "disjoint" ? 1 : 0;
      const recursive = add(
        mod,
        "recursive",
        [aliasType, i32],
        [],
        [
          get(1),
          {
            op: "if",
            blockType: empty,
            then: [get(0), get(1), n(1), { op: "i32.sub" }, tail(bridge)],
            else: [get(0), nil, { op: "record.set", type: 4, field: slot }],
          },
        ],
      );
      mod.functions[bridge]!.body = [get(0), get(1), tail(recursive)];
    } else if (effect === "indirect") {
      mod.declaredFuncRefs.push(leaf);
      mod.functions[bridge]!.body = [
        get(0),
        { op: "function.value", function: leaf },
        { op: "function.tail_call", type: mod.functions[leaf]!.typeIdx },
      ];
    } else mod.functions[bridge]!.body = [get(0), tail(leaf)];
    mod.functions[0]!.body = [
      ...record,
      nil,
      box,
      tee(1),
      set(3),
      get(1),
      load,
      set(2),
      get(3),
      get(0),
      call(bridge),
      get(1),
      load,
      isNull,
    ];
    const after = carryLocalReferenceFacts(mod);
    expect(fieldLoads(after.functions[0]!), effect).toBe(effect === "alias" || effect === "indirect" ? 2 : 1);
    for (const input of [0, 3]) {
      expect(runner(mod)(input), effect).toBe(effect === "alias" ? 1 : 0);
      expect(runner(after)(input), effect).toBe(runner(mod)(input));
    }
  }
});

it("falls back to full invalidation when a transitive write set exceeds its bound", () => {
  const mod = cells(true, any, [owner, any]);
  const fields = Array.from({ length: 34 }, (_, index) => ({ name: `field${index}`, type: any, mutable: true }));
  mod.types[3] = { kind: "struct", name: "WideCell", fields };
  const leaf = add(
    mod,
    "writesManyFields",
    [owner],
    [],
    fields
      .slice(2)
      .flatMap((_, index): NeutralInstr[] => [get(0), nil, { op: "record.set", type: 3, field: index + 2 }]),
  );
  const bridge = add(
    mod,
    "alsoWritesAnotherField",
    [owner],
    [],
    [get(0), nil, { op: "record.set", type: 3, field: 1 }, get(0), tail(leaf)],
  );
  mod.functions[0]!.body = [
    ...record,
    ...fields.slice(1).map(() => nil),
    box,
    tee(1),
    load,
    set(2),
    get(1),
    call(bridge),
    get(1),
    load,
    isNull,
  ];
  const after = carryLocalReferenceFacts(mod);
  expect(fieldLoads(after.functions[0]!)).toBe(2);
  expect(runner(after)(0)).toBe(0);
});

it("adds one tee at the dominating read and retains the later owner tee on both branches", () => {
  const mod = cells(true, any, [owner, owner]);
  const read = [get(1), tee(2), load, isNull];
  mod.functions[0]!.body = [
    get(0),
    { op: "if", blockType: { kind: "val", type: any }, then: [...record], else: [nil] },
    box,
    tee(1),
    load,
    { op: "drop" },
    get(0),
    { op: "if", blockType: result, then: [...read], else: [...read] },
  ];
  const after = carryLocalReferenceFacts(mod);
  expect(fieldLoads(after.functions[0]!)).toBe(1);
  expect(after.functions[0]!.locals).toHaveLength(3);
  expect(after.functions[0]!.body.slice(3, 7)).toEqual([tee(1), load, tee(3), { op: "drop" }]);
  const branch = after.functions[0]!.body.at(-1);
  const arm = [get(1), tee(2), { op: "drop" }, get(3), isNull];
  expect(branch).toMatchObject({ then: arm, else: arm });
  for (const mode of [0, 1]) expect(runner(after)(mode)).toBe(runner(mod)(mode));
});

it("refreshes the scratch within each iteration and declines alias effects between the reads", () => {
  for (const intervenes of [false, true]) {
    const mod = cells(true, any, [owner, owner, i32]);
    const aliasClear = [get(2), nil, clear];
    mod.functions[0]!.body = [
      ...record,
      box,
      tee(1),
      set(2),
      {
        op: "loop",
        blockType: empty,
        body: [
          get(1),
          load,
          { op: "drop" },
          ...(intervenes ? aliasClear : []),
          get(1),
          load,
          isNull,
          set(3),
          ...aliasClear,
          get(0),
          n(1),
          { op: "i32.sub" },
          tee(0),
          { op: "br_if", depth: 0 },
        ],
      },
      get(3),
    ];
    const after = carryLocalReferenceFacts(mod);
    expect(fieldLoads(after.functions[0]!)).toBe(intervenes ? 2 : 1);
    expect(after.functions[0]!.locals).toHaveLength(intervenes ? 3 : 4);
    expect(runner(after)(1)).toBe(intervenes ? 1 : 0);
    expect(runner(after)(2)).toBe(1);
  }
});

it("carries independent negative type facts through a direct argument and return", () => {
  const mod = module([], [any]);
  mod.types[0] = {
    kind: "struct",
    superTypeIdx: -1,
    final: false,
    fields: [{ name: "value", type: i32, mutable: true }],
  };
  mod.types.push(
    { kind: "array", element: i32, mutable: true },
    { kind: "sub", superType: 0, final: true, type: { kind: "struct", fields: mod.types[0].fields } },
  );
  const arrayTest: NeutralInstr = { op: "object.is", type: 3 };
  const childTest: NeutralInstr = { op: "object.is", type: 4 };
  const identity = add(mod, "identity", [any], [any], [get(0)]);
  const test = add(
    mod,
    "test",
    [any],
    [i32],
    [get(0), call(identity), tee(0), childTest, get(0), arrayTest, { op: "i32.add" }],
  );
  const fallback = (check: NeutralInstr, value: number): NeutralInstr[] => [
    get(1),
    check,
    { op: "if", blockType: empty, then: [n(value), { op: "return" }] },
  ];
  mod.functions[0]!.body = [
    get(0),
    {
      op: "if",
      blockType: { kind: "val", type: any },
      then: [
        get(0),
        n(1),
        { op: "i32.eq" },
        {
          op: "if",
          blockType: { kind: "val", type: any },
          then: [n(9), { op: "record.new", type: 4 }],
          else: [n(1), { op: "sequence.new_default", type: 3 }],
        },
      ],
      else: [nil],
    },
    set(1),
    ...fallback(objectTest, 9),
    ...fallback(arrayTest, 8),
    get(1),
    call(test),
  ];
  const after = carryLocalReferenceFacts(mod);
  expect(countIn(mod, test)).toBe(2);
  expect(countIn(after, test)).toBe(0);
  for (const [mode, expected] of [0, 9, 8].entries()) {
    expect(runner(mod)(mode)).toBe(expected);
    expect(runner(after)(mode)).toBe(expected);
  }
});

it("intersects rejected types at a join and forgets negatives when the tested local changes", () => {
  const mod = module([], [any, any]);
  mod.types.push({ kind: "array", element: i32, mutable: true });
  const arrayTest: NeutralInstr = { op: "object.is", type: 3 };
  const reject = (check: NeutralInstr): NeutralInstr[] => [
    get(2),
    check,
    { op: "if", blockType: empty, then: [n(2), { op: "return" }] },
  ];
  mod.functions[0]!.body = [
    get(0),
    { op: "if", blockType: { kind: "val", type: any }, then: [nil], else: [...record] },
    tee(1),
    set(2),
    get(0),
    { op: "if", blockType: empty, then: reject(objectTest), else: reject(arrayTest) },
    get(1),
    objectTest,
    ...record,
    set(2),
    get(2),
    objectTest,
    { op: "i32.add" },
  ];
  const after = carryLocalReferenceFacts(mod);
  expect(count(after)).toBe(3);
  expect(runner(after)(0)).toBe(2);
  expect(runner(after)(1)).toBe(1);
});

it("folds disjoint ref.eq after preserving a trapping cast and keeps comparisons of nullable pairs", () => {
  const mod = module([], [ref, { kind: "ref_null", typeIdx: 3 }]);
  mod.types.push({ kind: "array", element: i32, mutable: true });
  mod.globals.push({ name: "integer", type: { kind: "eqref" }, mutable: false, init: [n(7), { op: "integer.box" }] });
  const checked: NeutralInstr = { op: "object.non_null" };
  mod.functions[0]!.body = [...branchValue(), set(1), get(1), checked, global(0), equal];
  const folded = carryLocalReferenceFacts(mod);
  expect(comparisons(folded, 0)).toBe(0);
  expect(folded.functions[0]!.body).toContainEqual(checked);
  expect(runner(folded)(1)).toBe(0);
  expect(() => runner(folded)(0)).toThrow(WebAssembly.RuntimeError);

  mod.functions[0]!.body = [...branchValue(), set(1), get(1), get(2), equal];
  const nullable = carryLocalReferenceFacts(mod);
  expect(comparisons(nullable, 0)).toBe(1);
  expect(runner(nullable)(0)).toBe(1);
  expect(runner(nullable)(1)).toBe(0);
});

it("retains the concrete proof through a broad cast and respects equivalent recursive groups", () => {
  const mod = module([], [any]);
  for (const self of [3, 4]) {
    mod.types.push({
      kind: "rec",
      types: [
        { kind: "struct", fields: [{ name: `cell${self}`, type: { kind: "ref_null", typeIdx: self }, mutable: true }] },
      ],
    });
  }
  mod.functions[0]!.body = [
    { op: "object.null", type: 3 },
    { op: "record.new", type: 3 },
    { op: "object.as", type: -19 },
    set(1),
    get(1),
    { op: "object.is", type: 3 },
    get(1),
    { op: "object.is", type: 4 },
    { op: "i32.add" },
  ];
  const after = carryLocalReferenceFacts(mod);
  expect(count(after)).toBe(1);
  expect(runner(mod)(0)).toBe(2);
  expect(runner(after)(0)).toBe(2);
});

it("uses different concrete storage shapes but never infers a negative from a truncated ancestry walk", () => {
  const unrelated = module([], [ref]);
  unrelated.types.push({ kind: "struct", fields: [{ name: "value", type: { kind: "i64" }, mutable: true }] });
  unrelated.functions[0]!.body = [...record, tee(1), { op: "object.is", type: 3 }];
  const folded = carryLocalReferenceFacts(unrelated);
  expect(count(folded)).toBe(0);
  expect(runner(folded)(0)).toBe(0);

  const deep = module([], [any]);
  const first = { name: "value", type: i32, mutable: true };
  deep.types[0] = { kind: "struct", superTypeIdx: -1, final: false, fields: [first] };
  let parent = 0;
  for (let i = 0; i < 34; i++) {
    parent =
      deep.types.push({
        kind: "struct",
        superTypeIdx: parent,
        final: false,
        fields: [first, { name: "extra", type: i32, mutable: true }],
      }) - 1;
  }
  deep.functions[0]!.body = [n(1), n(2), { op: "record.new", type: parent }, tee(1), objectTest];
  const retained = carryLocalReferenceFacts(deep);
  expect(count(retained)).toBe(1);
  expect(runner(retained)(0)).toBe(1);
});

it("retains an earlier operand across a later struct.get, trapping cast and nested direct call", () => {
  const mod = cells(true, any, [ref, owner]);
  const identity = add(mod, "identity", [ref], [ref], [get(0)]);
  const use = add(mod, "consume", [ref, ref], [i32], [get(0), isNull, get(1), isNull, { op: "i32.add" }]);
  const checked: NeutralInstr = { op: "object.as", type: 0 };
  mod.functions[0]!.body = [
    ...record,
    set(1),
    ...branchValue(),
    box,
    set(2),
    get(1),
    get(2),
    load,
    checked,
    call(identity),
    call(use),
  ];
  const after = carryLocalReferenceFacts(mod);
  expect(countIn(after, use)).toBe(0);
  expect(after.functions[0]!.body.slice(-5)).toEqual([get(2), load, checked, call(identity), call(use)]);
  expect(runner(after)(1)).toBe(0);
  expect(() => runner(after)(0)).toThrow(WebAssembly.RuntimeError);
});

it("supplies mutable field proofs only after evaluating later argument calls", () => {
  for (const writesField of [false, true]) {
    const mod = cells(true, any, [owner, any]);
    const produce = add(mod, "produce", [owner], [i32], [...(writesField ? [get(0), nil, clear] : []), n(8)]);
    const use = add(mod, "consume", [owner, i32], [i32], [get(0), load, objectTest]);
    mod.functions[0]!.body = [
      nil,
      box,
      set(1),
      ...record,
      set(2),
      get(1),
      get(2),
      clear,
      get(1),
      get(1),
      call(produce),
      call(use),
    ];
    const after = carryLocalReferenceFacts(mod);
    expect(countIn(after, use)).toBe(writesField ? 1 : 0);
    expect(runner(after)(0)).toBe(writesField ? 0 : 1);
  }
});

it("keeps all multi-result slots aligned without assigning an earlier witness to an unknown result", () => {
  const mod = module([]);
  const tuple = add(mod, "tuple", [i32], [i32, ref], [n(42), ...branchValue()]);
  const use = add(mod, "consume", [ref, i32, ref], [i32], [get(0), isNull, get(2), isNull, { op: "i32.sub" }]);
  mod.functions[0]!.body = [...record, get(0), call(tuple), call(use)];
  const after = carryLocalReferenceFacts(mod);
  expect(countIn(after, use)).toBe(1);
  expect(runner(after)(0)).toBe(-1);
  expect(runner(after)(1)).toBe(0);
});

it("shares a private context variant across proven direct and tail calls while keeping unknown sites generic", () => {
  const mod = module([]);
  const use = add(mod, "consume", [ref], [i32], [get(0), isNull]);
  const ordinaryCall = call(use);
  mod.functions[0]!.body = [
    get(0),
    n(1),
    { op: "i32.eq" },
    {
      op: "if",
      blockType: result,
      then: [...record, ordinaryCall],
      else: [
        get(0),
        n(2),
        { op: "i32.eq" },
        {
          op: "if",
          blockType: result,
          then: [...record, tail(use)],
          // Reuse the same instruction object at another physical occurrence.
          else: [...branchValue(), ordinaryCall],
        },
      ],
    },
  ];
  const normal = carryLocalReferenceFacts(mod);
  const specialized = carryLocalReferenceFacts(mod, true);
  expect(normal.functions).toHaveLength(2);
  expect(specialized.functions).toHaveLength(3);
  expect(specialized.functions[2]!.typeIdx).toBe(mod.functions[use]!.typeIdx);
  expect(specialized.functions[2]!.exported).toBe(false);
  expect(countIn(specialized, use)).toBe(1);
  expect(countIn(specialized, 2)).toBe(0);
  const sites: NeutralInstr[] = [];
  walkInstructionDag(specialized.functions[0]!.body, (op) => {
    if (op.op === "call" || op.op === "return_call") sites.push(op);
  });
  expect(sites).toEqual([call(2), tail(2), call(use)]);
  for (const [mode, expected] of [1, 0, 0, 0].entries()) {
    expect(runner(specialized)(mode)).toBe(expected);
    expect(runner(normal)(mode)).toBe(expected);
  }

  mod.declaredFuncRefs.push(use);
  expect(carryLocalReferenceFacts(mod, true).functions).toHaveLength(2);
});

it("keeps calls from a context variant on the generic recursive and tail-call ABI", () => {
  const mod = module([]);
  const use = add(mod, "recursive", [i32, ref], [i32], []);
  mod.functions[use]!.body = [
    get(0),
    { op: "if", blockType: result, then: [n(0), nil, tail(use)], else: [get(1), isNull] },
  ];
  mod.functions[0]!.body = [
    get(0),
    { op: "if", blockType: result, then: [n(1), ...record, call(use)], else: [n(0), nil, call(use)] },
  ];
  const after = carryLocalReferenceFacts(mod, true);
  expect(after.functions.length).toBeGreaterThan(2);
  for (const fn of after.functions.slice(2)) {
    const calls: NeutralInstr[] = [];
    walkInstructionDag(fn.body, (op) => {
      if (op.op === "return_call") calls.push(op);
    });
    expect(calls).toEqual([tail(use)]);
  }
  for (const mode of [0, 1]) expect(runner(after)(mode)).toBe(runner(mod)(mode));
});

it("merges different proof contexts by their exact emitted body, including distinct operands", () => {
  const mod = module([]);
  const use = add(mod, "consume", [ref], [i32], [get(0), isNull]);
  mod.globals.push(
    { name: "first", type: ref, mutable: false, init: [...record] },
    { name: "second", type: ref, mutable: false, init: [n(10), { op: "record.new", type: 0 }] },
  );
  mod.functions[0]!.body = [
    ...[global(0), global(1), nil].flatMap((arg, index): NeutralInstr[] => [
      get(0),
      n(index + 1),
      { op: "i32.eq" },
      { op: "if", blockType: empty, then: [arg, tail(use)] },
    ]),
    ...branchValue(),
    call(use),
  ];
  const after = carryLocalReferenceFacts(mod, true);
  expect(after.functions).toHaveLength(4);
  expect(after.functions[2]!.body).toEqual([n(0)]);
  expect(after.functions[3]!.body).toEqual([n(1)]);
  const targets: number[] = [];
  walkInstructionDag(after.functions[0]!.body, (op) => {
    if (op.op === "call" || op.op === "return_call") targets.push(op.funcIdx);
  });
  expect(targets).toEqual([2, 2, 3, use]);
  for (const [mode, expected] of [1, 0, 0, 1, 0].entries()) {
    expect(runner(after)(mode)).toBe(expected);
    expect(runner(mod)(mode)).toBe(expected);
  }
});

it("retains a same-offset reference across direct or transitive writes to a disjoint struct", () => {
  for (const transitive of [false, true]) {
    const mod = cells(true, any, [owner, any, { kind: "ref_null", typeIdx: 4 }]);
    const other: ValType = { kind: "ref_null", typeIdx: 4 };
    mod.types.push({
      kind: "struct",
      fields: [
        { name: "payload", type: any, mutable: true },
        { name: "extra", type: i32, mutable: true },
      ],
    });
    const store: NeutralInstr[] = [get(0), nil, { op: "record.set", type: 4, field: 0 }];
    const leaf = add(mod, "writeOther", [other], [], store);
    const bridge = add(mod, "writeThrough", [other], [], [get(0), tail(leaf)]);
    mod.functions[0]!.body = [
      ...branchValue(),
      box,
      tee(1),
      load,
      set(2),
      nil,
      n(5),
      { op: "record.new", type: 4 },
      set(3),
      ...(transitive ? [get(3), call(bridge)] : [get(3), ...store.slice(1)]),
      get(1),
      load,
      isNull,
    ];
    const after = carryLocalReferenceFacts(mod);
    expect(fieldLoads(after.functions[0]!)).toBe(1);
    for (const mode of [0, 1]) expect(runner(after)(mode)).toBe(runner(mod)(mode));
  }
});

it("excludes proven scalar writes before applying the transitive write cap", () => {
  const mod = cells(true, any, [owner, any]);
  const fields = Array.from({ length: 34 }, (_, index) => ({ name: `scalar${index}`, type: i32, mutable: true }));
  mod.types.push({ kind: "struct", fields });
  const other: ValType = { kind: "ref_null", typeIdx: 4 };
  const leaf = add(
    mod,
    "writeScalars",
    [other],
    [],
    fields.flatMap((_, index): NeutralInstr[] => [get(0), n(index), { op: "record.set", type: 4, field: index }]),
  );
  const bridge = add(mod, "writeThrough", [other], [], [get(0), tail(leaf)]);
  mod.functions[0]!.body = [
    ...branchValue(),
    box,
    tee(1),
    load,
    set(2),
    ...fields.map(() => n(0)),
    { op: "record.new", type: 4 },
    call(bridge),
    get(1),
    load,
    isNull,
  ];
  const after = carryLocalReferenceFacts(mod);
  expect(fieldLoads(after.functions[0]!)).toBe(1);
  for (const mode of [0, 1]) expect(runner(after)(mode)).toBe(runner(mod)(mode));
});

it("stores through the evaluated receiver and reuses an exactly typed RHS tee through its alias", () => {
  const eq: ValType = { kind: "eqref" };
  const mod = cells(true, eq, [owner, owner, owner, eq]);
  mod.functions[0]!.body = [
    nil,
    box,
    set(1),
    nil,
    box,
    set(3),
    get(1),
    tee(2),
    get(3),
    set(1), // RHS evaluation changes the already evaluated LHS local.
    get(0),
    n(2),
    { op: "i32.add" },
    { op: "integer.box" },
    tee(4),
    clear,
    get(2),
    load,
    { op: "object.as", type: -20 },
    { op: "integer.unbox" },
    get(1),
    load,
    isNull,
    { op: "i32.add" },
  ];
  const after = carryLocalReferenceFacts(mod);
  expect(fieldLoads(after.functions[0]!)).toBe(1);
  expect(after.functions[0]!.body).toContainEqual(tee(4));
  expect(after.functions[0]!.body).toContainEqual(clear);
  for (const mode of [0, 5]) {
    expect(runner(after)(mode)).toBe(mode + 3);
    expect(runner(after)(mode)).toBe(runner(mod)(mode));
  }
});

it("remembers a computed RHS after a nested call writes the same cell and its result local changes", () => {
  const eq: ValType = { kind: "eqref" };
  const mod = cells(true, eq, [owner, eq]);
  const compute = add(mod, "compute", [owner, i32], [eq], [get(0), nil, clear, get(1), { op: "integer.box" }]);
  mod.functions[0]!.body = [
    nil,
    box,
    set(1),
    get(1),
    get(1),
    get(0),
    call(compute),
    tee(2),
    clear,
    nil,
    set(2),
    get(1),
    load,
    { op: "object.is", type: -20 },
  ];
  const after = carryLocalReferenceFacts(mod);
  expect(count(after)).toBe(0);
  expect(fieldLoads(after.functions[0]!)).toBe(1);
  for (const mode of [0, 9]) {
    expect(runner(after)(mode)).toBe(1);
    expect(runner(after)(mode)).toBe(runner(mod)(mode));
  }
});

it("caches the first actual read of an unsaved stored result only on dominated paths", () => {
  for (const conditional of [false, true]) {
    const eq: ValType = { kind: "eqref" };
    const mod = cells(true, eq, [owner]);
    const produce = add(mod, "produce", [i32], [eq], [get(0), n(1), { op: "i32.add" }, { op: "integer.box" }]);
    const read: NeutralInstr[] = [get(1), load, { op: "object.as", type: -20 }, { op: "integer.unbox" }];
    mod.functions[0]!.body = [
      nil,
      box,
      tee(1),
      get(0),
      call(produce),
      clear,
      ...(conditional
        ? [get(0), { op: "if", blockType: empty, then: [get(1), load, { op: "drop" }] } as NeutralInstr]
        : []),
      ...read,
      ...read,
      ...read,
      { op: "i32.add" },
      { op: "i32.add" },
    ];
    const after = carryLocalReferenceFacts(mod);
    expect(fieldLoads(after.functions[0]!)).toBe(conditional ? 2 : 1);
    expect(after.functions[0]!.locals).toHaveLength(2);
    expect(after.functions[0]!.body).toContainEqual(tee(2));
    if (conditional) {
      const branch = after.functions[0]!.body.find((op) => op.op === "if");
      expect(branch?.then).toEqual([get(1), load, { op: "drop" }]);
    }
    for (const mode of [0, 7]) {
      expect(runner(after)(mode)).toBe((mode + 1) * 3);
      expect(runner(after)(mode)).toBe(runner(mod)(mode));
    }
  }
});
