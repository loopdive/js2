// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { specializeGuardedFieldPredicates } from "../src/backend/wasmgc/program/guarded-field-predicates.js";
import { groupGuardedFieldMisses } from "../src/backend/wasmgc/program/grouped-field-misses.js";
import { inlineReceiverPredicates } from "../src/backend/wasmgc/program/receiver-arguments.js";
import type { NativeReceiverSlots } from "../src/backend/wasmgc/program/receiver-layout-bodies.js";
import { walkChildren, walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import {
  i32Const as n,
  localGet as get,
  localSet as set,
  localTee as tee,
} from "../src/runtime/wasmgc/values/emit-idioms.js";
import { PROP_ENTRY_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import { COMPARABLE_OBJECT, SMALL_INTEGER } from "../src/wasm/model/neutral-instructions.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { callersOf, mayContain, seek } from "../src/wasm/physical/code-columns.js";
import { emitGc, neutralModule } from "./helpers/neutral-programs.js";

const anyref = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
const empty = { kind: "empty" } as const;
const nil = { op: "object.null", type: COMPARABLE_OBJECT } as const;
const ret = { op: "return" } as const;
const global = (index: number): PlainInstr => ({ op: "global.get", index });
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const cast = (typeIdx: number): NeutralInstr => ({ op: "object.as", type: typeIdx });
const test = (typeIdx: number): NeutralInstr => ({ op: "object.is", type: typeIdx });
const ref = (typeIdx: number) => ({ kind: "ref_null" as const, typeIdx });
const bump = (index: number): NeutralInstr[] => [global(index), n(1), { op: "i32.add" }, { op: "global.set", index }];
const box = (value: number): NeutralInstr[] => [n(value), { op: "integer.box" }];
const binder = 0,
  comparator = 1,
  method = 2,
  wrapper = 3,
  dynamic = 4;
const carrier = 2;
const slots: NativeReceiverSlots = {
  propEntry: 0,
  propMap: 1,
  object: 0,
  hashedString: 0,
  state: 0,
  receiver: 0,
  initialize: 0,
  createWithPrototype: 0,
  findOwn: 0,
  insert: 0,
  grow: 0,
  initializers: [],
};
const bridges = new Map([[wrapper, { entry: method, receiver: 2, call: 15 }]]);

function fixture() {
  const mod = neutralModule();
  mod.types.push(
    {
      kind: "struct",
      fields: [
        { name: "key", type: anyref, mutable: false },
        { name: "value", type: anyref, mutable: true },
      ],
    },
    { kind: "array", element: ref(slots.propEntry), mutable: true },
    { kind: "struct", fields: [{ name: "tag", type: i32, mutable: false }] },
    { kind: "func", params: [ref(carrier), anyref, anyref, ref(slots.propMap)], results: [i32] },
    { kind: "func", params: [anyref, anyref, anyref, ref(slots.propMap)], results: [i32] },
    { kind: "func", params: [anyref, anyref, i32, i32], results: [anyref] },
    { kind: "func", params: [anyref, anyref], results: [i32] },
    { kind: "func", params: [], results: [anyref] },
    { kind: "func", params: [i32], results: [i32] },
  );
  mod.globals.push({ name: "key", type: anyref, mutable: false, init: [nil] });
  const counters = ["reads", "hits", "coldHits", "replaced", "entries"];
  for (const [i, name] of counters.entries()) {
    mod.globals.push({ name, type: i32, mutable: true, init: [n(0)] });
    mod.exports.push({ name, desc: { kind: "global", index: i + 1 } });
  }
  const read: NeutralInstr[] = [
    get(3),
    n(0),
    { op: "sequence.get", type: slots.propMap },
    { op: "record.get", type: slots.propEntry, field: PROP_ENTRY_FIELD.value },
    tee(4),
    { op: "object.is_null" },
    {
      op: "if",
      blockType: { kind: "val", type: anyref },
      then: [get(2), global(0), n(1), n(0), call(binder)],
      else: [get(4)],
    },
  ];
  const checked: NeutralInstr = {
    op: "block",
    blockType: empty,
    body: [
      get(1),
      test(carrier),
      { op: "i32.eqz" },
      { op: "br_if", depth: 0 },
      get(1),
      cast(carrier),
      { op: "record.get", type: carrier, field: 0 },
      n(1),
      { op: "i32.ne" },
      { op: "br_if", depth: 0 },
      get(1),
      cast(carrier),
      get(2),
      get(0),
      get(3),
      call(method),
      ret,
    ],
  };

  mod.functions.push(
    { name: "binder", typeIdx: 5, locals: [], exported: false, body: [...bump(1), get(0)] },
    {
      name: "comparator",
      typeIdx: 6,
      locals: [],
      exported: false,
      body: [get(0), cast(COMPARABLE_OBJECT), get(1), cast(COMPARABLE_OBJECT), { op: "object.same" }],
    },
    {
      name: "original",
      typeIdx: 3,
      locals: [{ name: "cellValue", type: anyref }],
      exported: false,
      body: [
        ...read,
        get(1),
        call(comparator),
        {
          op: "if",
          blockType: empty,
          then: [
            ...bump(2),
            get(4),
            { op: "object.is_null" },
            { op: "if", blockType: empty, then: bump(3) },
            n(1),
            ret,
          ],
          else: [n(0), ret],
        },
        { op: "unreachable" },
      ],
    },
    {
      name: "wrapper",
      typeIdx: 4,
      locals: [],
      exported: false,
      body: [checked, call(dynamic), { op: "object.is_null" }, { op: "i32.eqz" }],
    },
    {
      name: "dynamic",
      typeIdx: 7,
      locals: [],
      exported: false,
      body: [...bump(4), n(7), { op: "record.new", type: carrier }],
    },
    {
      name: "probe",
      typeIdx: 8,
      locals: [],
      exported: true,
      body: [
        ...box(42),
        get(0),
        n(4),
        { op: "i32.ne" },
        { op: "record.new", type: carrier },
        n(42),
        get(0),
        n(1),
        { op: "i32.and" },
        { op: "i32.add" },
        { op: "integer.box" },
        nil,
        get(0),
        n(2),
        { op: "i32.lt_u" },
        { op: "if", blockType: { kind: "val", type: anyref }, then: box(42), else: [nil] },
        { op: "record.new", type: slots.propEntry },
        { op: "sequence.new_fixed", type: slots.propMap, length: 1 },
        call(wrapper),
      ],
    },
  );
  mod.exports.push({ name: "probe", desc: { kind: "func", index: 5 } });
  return { mod, counters };
}

it("returns a checked field miss directly and shares the effectful hit without replaying the read", () => {
  for (const optimized of [false, true]) {
    const { mod, counters } = fixture();
    if (optimized) {
      expect(specializeGuardedFieldPredicates(mod, slots, binder, comparator, bridges)).toEqual([
        { original: method, wrapper, hit: 6 },
      ]);
    }
    // Count original body calls after planning so this probe does not alter the matched shape.
    mod.functions[method]!.body.unshift(...bump(5));
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(mod))));
    const probe = exports.probe as (kind: number) => number;
    expect([0, 1, 2, 3, 4].map(probe)).toEqual([1, 0, 1, 0, 1]);
    expect(counters.map((name) => (exports[name] as WebAssembly.Global).value)).toEqual([
      2,
      2,
      1,
      1,
      optimized ? 0 : 4,
    ]);
  }
});

it("leaves an unproven false arm or binder in the original method", () => {
  const { mod } = fixture();
  const body = mod.functions[method]!.body;
  const branch = body.at(-2);
  if (branch?.op !== "if" || !branch.else) throw new Error("Missing false arm");
  expect(specializeGuardedFieldPredicates(mod, slots, dynamic, comparator, bridges)).toEqual([]);
  branch.else.unshift(...bump(1));
  expect(specializeGuardedFieldPredicates(mod, slots, binder, comparator, bridges)).toEqual([]);
  expect(mod.functions[method]!.body).toBe(body);
});

function groupFixture(terminal: "none" | "pure" | "mutated" = "none", own = false) {
  const { mod } = fixture();
  const box = 6,
    truth = 7,
    moduleBinder = 8,
    boxedWrapper = 9,
    group = 10;
  const moduleCalls = mod.globals.length;
  const firstValue = moduleCalls + 1,
    otherValue = moduleCalls + 2,
    table = moduleCalls + 3,
    probeMode = moduleCalls + 4,
    liveView = moduleCalls + 5;
  const make = (tag: number): NeutralInstr[] => [n(tag), { op: "record.new", type: carrier }];
  const entry = (value: NeutralInstr[]): NeutralInstr[] => [nil, ...value, { op: "record.new", type: slots.propEntry }];
  const readPayload = { op: "record.get", type: slots.propEntry, field: PROP_ENTRY_FIELD.value } as const;
  const setValue = { op: "record.set", type: slots.propEntry, field: PROP_ENTRY_FIELD.value } as const;
  const cell = { op: "sequence.get", type: slots.propMap } as const;
  const branch = (
    type: typeof anyref | typeof i32 | ReturnType<typeof ref>,
    then: NeutralInstr[],
    alternate: NeutralInstr[],
  ): NeutralInstr => ({
    op: "if",
    blockType: { kind: "val", type },
    then,
    else: alternate,
  });
  mod.functions[binder]!.body = [...bump(1), get(3), n(1), { op: "i32.eq" }, branch(anyref, make(1), [get(0)])];
  mod.globals.push(
    { name: "moduleReads", type: i32, mutable: true, init: [n(0)] },
    { name: "firstValue", type: ref(carrier), mutable: false, init: make(77) },
    { name: "otherValue", type: ref(carrier), mutable: false, init: make(88) },
    {
      name: "moduleTable",
      type: { kind: "ref", typeIdx: slots.propMap },
      mutable: false,
      init: [...entry([global(otherValue)]), n(4), { op: "sequence.new", type: slots.propMap }],
    },
    { name: "probeMode", type: i32, mutable: true, init: [n(0)] },
    { name: "liveView", type: ref(slots.propMap), mutable: true, init: [{ op: "object.null", type: slots.propMap }] },
  );
  const firstType = mod.types.length;
  mod.types.push(
    { kind: "func", params: [i32], results: [anyref] },
    { kind: "func", params: [anyref], results: [i32] },
    { kind: "func", params: [anyref, anyref, anyref, ref(slots.propMap)], results: [anyref] },
    { kind: "func", params: [anyref, ref(slots.propMap), i32], results: [i32] },
    { kind: "func", params: [], results: [] },
  );
  mod.tags.push({ name: "getterError", typeIdx: firstType + 4 });
  const carrierBlock = mod.functions[wrapper]!.body[0];
  const hit = mod.functions[method]!.body.at(-2);
  if (carrierBlock?.op !== "block" || hit?.op !== "if") throw new Error("Missing test bridges");
  // A true first comparison can change the next comparison's receiver field.
  hit.then.unshift(get(3), n(0), cell, global(otherValue), setValue);
  const boxedBody = [...carrierBlock.body];
  boxedBody.splice(-1, 0, call(box));
  const read = (view: NeutralInstr, slot: number, scratch: number, owner: number, bind: number): NeutralInstr[] => [
    view,
    n(slot),
    cell,
    readPayload,
    tee(scratch),
    { op: "object.is_null" },
    branch(anyref, [get(owner), global(0), n(0), n(slot), call(bind)], [get(scratch)]),
  ];
  const site = (slot: number, target: number): NeutralInstr[] => [
    ...read(get(1), 1, 3, 0, binder),
    set(4),
    global(0),
    set(5),
    get(0),
    get(4),
    ...read(global(table), slot, 6, 5, moduleBinder),
    get(1),
    call(target),
  ];
  mod.functions.push(
    { name: "box", typeIdx: firstType, locals: [], exported: false, body: [get(0), { op: "integer.box" }] },
    {
      name: "toBoolean",
      typeIdx: firstType + 1,
      locals: [],
      exported: false,
      body: [
        get(0),
        test(SMALL_INTEGER),
        branch(
          i32,
          [get(0), cast(SMALL_INTEGER), { op: "integer.unbox" }, { op: "i32.eqz" }, { op: "i32.eqz" }],
          [n(1)],
        ),
      ],
    },
    {
      name: "moduleBinder",
      typeIdx: 5,
      locals: [],
      exported: false,
      body: [
        ...bump(moduleCalls),
        global(probeMode),
        n(7),
        { op: "i32.eq" },
        global(probeMode),
        n(12),
        { op: "i32.eq" },
        global(probeMode),
        n(17),
        { op: "i32.eq" },
        { op: "i32.or" },
        { op: "i32.or" },
        { op: "if", blockType: empty, then: [{ op: "throw", tagIdx: 0 }] },
        global(probeMode),
        n(6),
        { op: "i32.eq" },
        global(probeMode),
        n(13),
        { op: "i32.eq" },
        global(probeMode),
        n(16),
        { op: "i32.eq" },
        { op: "i32.or" },
        { op: "i32.or" },
        { op: "if", blockType: empty, then: [global(liveView), n(0), cell, global(otherValue), setValue] },
        global(probeMode),
        n(19),
        { op: "i32.eq" },
        branch(anyref, [n(8), { op: "integer.box" }], [global(otherValue)]),
      ],
    },
    {
      name: "boxedWrapper",
      typeIdx: firstType + 2,
      locals: [],
      exported: false,
      body: [{ ...carrierBlock, body: boxedBody }, call(dynamic)],
    },
    {
      name: "group",
      typeIdx: firstType + 3,
      exported: false,
      locals: [anyref, anyref, anyref, anyref, anyref, i32, anyref].map((type, i) => ({ name: "v" + i, type })),
      body: [
        get(2),
        call(box),
        set(9),
        get(2),
        branch(anyref, site(0, boxedWrapper), [get(9)]),
        set(7),
        get(7),
        call(truth),
        { op: "if", blockType: empty, then: bump(2) },
        ...site(1, wrapper),
        set(8),
        get(8),
        branch(i32, [get(8)], site(2, wrapper)),
        ...(terminal === "none"
          ? []
          : [
              set(8),
              get(8),
              branch(
                i32,
                [...bump(2), get(8)],
                [
                  ...(terminal === "mutated" ? [get(1), n(0), cell, global(otherValue), setValue] : []),
                  ...site(3, wrapper),
                  // An arbitrary continuation is outside the proved prefix.
                  set(8),
                  ...bump(3),
                  get(8),
                ],
              ),
            ]),
      ],
    },
  );
  const select = (mode: number, yes: NeutralInstr[], no: NeutralInstr[]): NeutralInstr[] => [
    get(0),
    n(mode),
    { op: "i32.eq" },
    branch(anyref, yes, no),
  ];
  const moduleValue = (modes: readonly number[]) =>
    modes.flatMap((mode, i): NeutralInstr[] => [
      get(0),
      n(mode),
      { op: "i32.eq" },
      ...(i ? [{ op: "i32.or" } as const] : []),
    ]);
  mod.functions.push({
    name: "groupProbe",
    typeIdx: 8,
    locals: [{ name: "view", type: ref(slots.propMap) }, ...(own ? [{ name: "own", type: ref(slots.propEntry) }] : [])],
    exported: true,
    body: [
      get(0),
      { op: "global.set", index: probeMode },
      ...(own
        ? [
            global(table),
            n(2),
            ...entry([
              ...moduleValue([16, 17]),
              branch(anyref, [nil], select(0, [global(otherValue)], [global(firstValue)])),
            ]),
            { op: "sequence.set", type: slots.propMap } as const,
          ]
        : []),
      global(table),
      n(0),
      ...entry([
        ...moduleValue([1, 4, 8]),
        branch(
          anyref,
          [global(firstValue)],
          [
            ...moduleValue([2, 5, 6, 7, 19]),
            branch(anyref, [nil], select(18, [n(8), { op: "integer.box" }], [global(otherValue)])),
          ],
        ),
      ]),
      { op: "sequence.set", type: slots.propMap },
      global(table),
      n(3),
      ...entry([
        ...moduleValue([10]),
        branch(
          anyref,
          [global(firstValue)],
          [
            ...moduleValue([11, 12, 13]),
            branch(anyref, [nil], select(18, [n(8), { op: "integer.box" }], [global(otherValue)])),
          ],
        ),
      ]),
      { op: "sequence.set", type: slots.propMap },
      global(firstValue),
      ...entry(select(8, [nil], [global(firstValue)])),
      ...(own ? [tee(2)] : []),
      ...entry(select(3, make(4), select(9, [nil], make(1)))),
      ...(own
        ? [
            get(0),
            n(15),
            { op: "i32.eq" } as const,
            branch(ref(slots.propEntry), entry([global(firstValue)]), [get(2)]),
          ]
        : []),
      { op: "sequence.new_fixed", type: slots.propMap, length: own ? 3 : 2 },
      tee(1),
      { op: "global.set", index: liveView },
      get(1),
      ...moduleValue([4, 5]),
      { op: "i32.eqz" },
      call(group),
    ],
  });
  mod.exports.push({ name: "groupProbe", desc: { kind: "func", index: group + 1 } });
  mod.exports.push({ name: "moduleReads", desc: { kind: "global", index: moduleCalls } });
  const paired = new Map(bridges);
  paired.set(boxedWrapper, { entry: method, receiver: 2, call: 15 });
  return { mod, group, moduleBinder, boolean: { check: truth, box }, paired, table };
}

it("recovers after benign getters and preserves conflicting mutations, throws and skipped reads", () => {
  const s = { ...slots, object: carrier };
  const reference: number[][] = [];
  for (const optimized of [false, true]) {
    const { mod, group, moduleBinder, boolean, paired } = groupFixture();
    if (optimized) {
      const finish = groupGuardedFieldMisses(mod, s, binder, moduleBinder, comparator, boolean, paired);
      const hits = specializeGuardedFieldPredicates(mod, s, binder, comparator, paired);
      finish?.(hits ?? []);
      expect(mod.functions[group]!.locals.some(({ name }) => name === "fieldMissGroup")).toBe(true);
    }
    mod.functions[method]!.body.unshift(...bump(5));
    const binary = new WebAssembly.Module(Uint8Array.from(emitGc(mod)));
    for (let mode = 0; mode < 10; mode++) {
      const { exports } = new WebAssembly.Instance(binary);
      const probe = exports.groupProbe as (mode: number) => number;
      const count = (name: string) => (exports[name] as WebAssembly.Global).value as number;
      let value = -1;
      if (mode === 7) expect(() => probe(mode)).toThrow(WebAssembly.Exception);
      else value = probe(mode);
      const result = [value, count("hits"), count("moduleReads"), count("replaced"), count("reads"), count("coldHits")];
      if (!optimized) reference.push(result);
      else {
        expect(result).toEqual(reference[mode]);
        expect(count("entries")).toBe(mode === 8 ? 1 : 0);
      }
    }
  }
  expect(reference).toEqual([
    [0, 0, 0, 0, 0, 0],
    [1, 3, 0, 0, 0, 0],
    [0, 0, 1, 0, 0, 0],
    [1, 1, 0, 2, 0, 0],
    [0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0],
    [1, 3, 1, 0, 0, 0],
    [-1, 0, 1, 0, 0, 0],
    [1, 3, 0, 0, 1, 1],
    [0, 0, 0, 0, 3, 0],
  ]);
});

function checkGroup(fixture: ReturnType<typeof groupFixture>, fold: boolean, expected: number) {
  const { mod, group, moduleBinder, boolean, paired } = fixture;
  const s = { ...slots, object: carrier };
  const finish = groupGuardedFieldMisses(mod, s, binder, moduleBinder, comparator, boolean, paired);
  if (fold) {
    expect(inlineReceiverPredicates(mod, paired)).toEqual(new Map([[wrapper, method]]));
    expect(paired.size).toBe(1);
    expect(paired.has(wrapper)).toBe(false);
  }
  // A pass that asks what the group contains before the hits are shared must get another answer afterwards (#9807).
  mayContain(mod.functions[group]!.body, seek(["call"]));
  const hits = specializeGuardedFieldPredicates(mod, s, binder, comparator, paired);
  finish?.(hits ?? []);
  if (!fold) expect(callersOf(mod, [hits?.[0]?.hit])(mod.functions[group]!.body)).toBe(true);
  let sites = 0;
  walkInstructionDag(mod.functions[group]!.body, (op) => {
    if (op.op !== "call") return;
    if (fold ? mod.functions[op.funcIdx]!.name.endsWith("__recover_field_miss") : op.funcIdx === hits?.[0]?.hit)
      sites++;
  });
  expect(sites).toBe(expected);
}

it.each([false, true])("shares reached hits up to an alias write (nested block %s)", (nested) => {
  for (const terminal of ["pure", "mutated"] as const) {
    const reference: number[][] = [];
    for (const strategy of ["original", "shared", "folded"] as const) {
      const fixture = groupFixture(terminal);
      const { mod, group } = fixture;
      if (nested) {
        const ops = mod.functions[group]!.body;
        // Put the third comparison and its result store inside an empty
        // block. The fourth comparison consumes that local after the join.
        ops.splice(-5, 3, { op: "block", blockType: empty, body: ops.slice(-5, -2) });
      }
      if (strategy !== "original") checkGroup(fixture, strategy === "folded", terminal === "pure" ? 4 : 3);
      const binary = new WebAssembly.Module(Uint8Array.from(emitGc(mod)));
      for (const [i, mode] of [0, 1, 10, 11, 12, 13].entries()) {
        const { exports } = new WebAssembly.Instance(binary);
        const probe = exports.groupProbe as (mode: number) => number;
        const count = (name: string) => (exports[name] as WebAssembly.Global).value as number;
        let value = -1;
        if (mode === 12) expect(() => probe(mode)).toThrow(WebAssembly.Exception);
        else value = probe(mode);
        const result = [value, count("hits"), count("moduleReads"), count("replaced"), count("coldHits")];
        if (strategy === "original") reference.push(result);
        else expect(result).toEqual(reference[i]);
      }
    }
    expect(reference).toEqual(
      terminal === "pure"
        ? [
            [0, 0, 0, 0, 1],
            [1, 4, 0, 0, 0],
            [1, 1, 0, 0, 1],
            [0, 0, 1, 0, 1],
            [-1, 0, 1, 0, 0],
            [1, 1, 1, 0, 1],
          ]
        : [
            [1, 1, 0, 0, 1],
            [1, 4, 0, 0, 0],
            [0, 0, 0, 0, 1],
            [1, 1, 1, 0, 1],
            [-1, 0, 1, 0, 0],
            [1, 1, 1, 0, 1],
          ],
    );
  }
});

it("keeps earlier pure misses and probes later arguments only on their actual edge", () => {
  const s = { ...slots, object: carrier };
  const { mod, group, moduleBinder, boolean, paired, table } = groupFixture("pure", true);
  const finish = groupGuardedFieldMisses(mod, s, binder, moduleBinder, comparator, boolean, paired);
  expect(finish).toBeDefined();
  finish!(specializeGuardedFieldPredicates(mod, s, binder, comparator, paired) ?? []);
  expect(mod.functions[group]!.locals.some(({ name }) => name === "fieldMissGroup")).toBe(true);
  for (const fn of mod.functions) if (fn.name.endsWith("__recover_field_miss")) fn.body.unshift(...bump(5));
  const counters = Array.from({ length: 4 }, (_, i) => {
    const index = mod.globals.length;
    mod.globals.push({ name: "readsArg" + i, type: i32, mutable: true, init: [n(0)] });
    mod.exports.push({ name: "readsArg" + i, desc: { kind: "global", index } });
    return index;
  });
  const lists = new Set([mod.functions[group]!.body]);
  for (const ops of lists) {
    for (let i = ops.length - 1; i >= 0; i--) {
      const op = ops[i]!;
      walkChildren(op, (child) => lists.add(child));
      const slot = ops[i + 1];
      if (
        op.op === "global.get" &&
        op.index === table &&
        slot?.op === "i32.const" &&
        counters[slot.value] !== undefined
      )
        ops.splice(i, 0, ...bump(counters[slot.value]!));
    }
  }
  const binary = new WebAssembly.Module(Uint8Array.from(emitGc(mod)));
  for (const mode of [4, 14, 15, 16, 17]) {
    const { exports } = new WebAssembly.Instance(binary);
    const probe = exports.groupProbe as (mode: number) => number;
    const count = (name: string) => (exports[name] as WebAssembly.Global).value;
    if (mode === 17) expect(() => probe(mode)).toThrow(WebAssembly.Exception);
    else expect(probe(mode)).toBe(1);
    expect(count("entries")).toBe(mode === 16 ? 1 : 0);
    expect(count("moduleReads")).toBe(mode >= 16 ? 1 : 0);
    if (mode === 4) expect(count("readsArg0")).toBe(0);
    else {
      expect(count("readsArg0")).toBe(1);
      expect(count("readsArg1")).toBe(1);
      expect(count("readsArg3")).toBe(0);
    }
  }
});

it("selects a pair of reached comparisons without requiring a third call", () => {
  const s = { ...slots, object: carrier };
  for (const optimize of [false, true]) {
    const { mod, group, moduleBinder, boolean, paired } = groupFixture();
    const fn = mod.functions[group]!;
    const terminal = fn.body.at(-1);
    if (terminal?.op !== "if" || !terminal.else) throw new Error("Missing comparison suffix");
    terminal.else = [n(0)];
    if (optimize) {
      const finish = groupGuardedFieldMisses(mod, s, binder, moduleBinder, comparator, boolean, paired);
      expect(finish).toBeDefined();
      finish!(specializeGuardedFieldPredicates(mod, s, binder, comparator, paired) ?? []);
      expect(mod.functions[group]!.locals.some(({ name }) => name === "fieldMissGroup")).toBe(true);
    }
    const binary = new WebAssembly.Module(Uint8Array.from(emitGc(mod)));
    for (const [mode, expected] of [
      [0, 0],
      [1, 1],
      [3, 1],
      [4, 0],
    ]) {
      const { exports } = new WebAssembly.Instance(binary);
      expect((exports.groupProbe as (mode: number) => number)(mode!)).toBe(expected);
    }
  }
});

it("uses the subject as sole object witness through the fourth live argument", () => {
  const { mod, group, moduleBinder, boolean, paired } = groupFixture("pure");
  const s = { ...slots, object: carrier };
  const finish = groupGuardedFieldMisses(mod, s, binder, moduleBinder, comparator, boolean, paired);
  const hits = specializeGuardedFieldPredicates(mod, s, binder, comparator, paired);
  finish?.(hits ?? []);
  let checked = 0;
  walkInstructionDag(mod.functions[group]!.body, (op) => {
    if (op.op === "object.is" && op.type === COMPARABLE_OBJECT) checked++;
  });
  expect(checked).toBe(4);
  for (const fn of mod.functions) if (fn.name.endsWith("__recover_field_miss")) fn.body.unshift(...bump(5));
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(mod))));
  expect((exports.groupProbe as (mode: number) => number)(18)).toBe(0);
  expect((exports.entries as WebAssembly.Global).value).toBe(0);
  expect((exports.moduleReads as WebAssembly.Global).value).toBe(0);
});

it("compares the already evaluated primitive after a module getter without re-entering the method", () => {
  const { mod, moduleBinder, boolean, paired } = groupFixture("pure");
  const s = { ...slots, object: carrier };
  const finish = groupGuardedFieldMisses(mod, s, binder, moduleBinder, comparator, boolean, paired);
  expect(finish).toBeDefined();
  const hits = specializeGuardedFieldPredicates(mod, s, binder, comparator, paired);
  finish?.(hits ?? []);
  for (const id of paired.keys()) mod.functions[id]!.body.unshift(...bump(5));
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(mod))));
  expect((exports.groupProbe as (mode: number) => number)(19)).toBe(0);
  expect((exports.moduleReads as WebAssembly.Global).value).toBe(1);
  expect((exports.entries as WebAssembly.Global).value).toBe(0);
});

it("re-reads a method replaced by the first boxed hit before the next predicate", () => {
  const s = { ...slots, object: carrier };
  for (const strategy of ["original", "wrapper", "shared"] as const) {
    const { mod, moduleBinder, boolean, paired } = groupFixture();
    const hit = mod.functions[method]!.body.at(-2);
    if (hit?.op !== "if") throw new Error("Missing first hit");
    hit.then.unshift(
      get(3),
      n(1),
      { op: "sequence.get", type: slots.propMap },
      n(4),
      { op: "record.new", type: carrier },
      { op: "record.set", type: slots.propEntry, field: PROP_ENTRY_FIELD.value },
    );
    if (strategy !== "original") {
      const finish = groupGuardedFieldMisses(mod, s, binder, moduleBinder, comparator, boolean, paired);
      expect(finish).toBeDefined();
      if (strategy === "shared") {
        const hits = specializeGuardedFieldPredicates(mod, s, binder, comparator, paired);
        expect(hits?.length).toBeGreaterThan(0);
        finish!(hits!);
      }
    }
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(mod))));
    expect((exports.groupProbe as (mode: number) => number)(1)).toBe(1);
    const count = (name: string) => (exports[name] as WebAssembly.Global).value;
    expect([count("hits"), count("replaced"), count("reads"), count("moduleReads")]).toEqual([2, 1, 0, 0]);
  }
});

it("preserves each live argument read and the result through every sequential branch", () => {
  const s = { ...slots, object: carrier };
  for (const terminal of ["pure", "mutated", "none"] as const) {
    const reference: number[][] = [];
    for (const strategy of ["original", "wrapper", "shared"] as const) {
      const { mod, moduleBinder, boolean, paired } = groupFixture(terminal, terminal === "none");
      if (strategy !== "original") {
        const finish = groupGuardedFieldMisses(mod, s, binder, moduleBinder, comparator, boolean, paired);
        expect(finish).toBeDefined();
        if (strategy === "shared") finish!(specializeGuardedFieldPredicates(mod, s, binder, comparator, paired) ?? []);
      }
      const binary = new WebAssembly.Module(Uint8Array.from(emitGc(mod)));
      for (let mode = 0; mode <= 19; mode++) {
        const { exports } = new WebAssembly.Instance(binary);
        const probe = exports.groupProbe as (mode: number) => number;
        const count = (name: string) => (exports[name] as WebAssembly.Global).value as number;
        let value = -1;
        try {
          value = probe(mode);
        } catch (e) {
          expect(e).toBeInstanceOf(WebAssembly.Exception);
        }
        const result = [
          value,
          count("hits"),
          count("moduleReads"),
          count("replaced"),
          count("reads"),
          count("coldHits"),
        ];
        if (strategy === "original") reference.push(result);
        else expect(result).toEqual(reference[mode]);
      }
    }
  }
});

it("carries a checked subject only across an initialized, live method edge", () => {
  const { mod } = fixture();
  const types = mod.types.length;
  const hashed = types + 1;
  const state = mod.globals.length;
  const builtin = state + 1;
  const bootstraps = state + 2;
  mod.types.push(
    { kind: "array", element: i32, mutable: false },
    {
      kind: "struct",
      fields: [i32, i32, ref(types), i32, i32, anyref, anyref, anyref].map((type, i) => ({
        name: "s" + i,
        type,
        mutable: false,
      })),
    },
    { kind: "func", params: [], results: [] },
    { kind: "func", params: [ref(carrier), i32, anyref, ref(slots.propMap)], results: [anyref] },
    { kind: "func", params: [anyref, anyref, ref(slots.propMap)], results: [anyref] },
  );
  mod.globals[0] = {
    name: "field",
    type: ref(hashed),
    mutable: false,
    init: [
      n(1),
      n(0),
      n(120),
      { op: "sequence.new_fixed", type: types, length: 1 },
      n(1),
      n(0),
      nil,
      nil,
      nil,
      { op: "record.new", type: hashed },
    ],
  };
  mod.globals.push(
    { name: "state", type: i32, mutable: true, init: [n(2)] },
    { name: "builtin", type: anyref, mutable: false, init: box(99) },
    { name: "bootstraps", type: i32, mutable: true, init: [n(0)] },
  );
  mod.exports.push(
    { name: "state", desc: { kind: "global", index: state } },
    { name: "bootstraps", desc: { kind: "global", index: bootstraps } },
  );
  const init = 6,
    singleton = 7,
    target = 8,
    bridge = 9;
  const read = [...mod.functions[method]!.body.slice(0, 7)];
  const first = mod.functions[method]!.body.at(-2);
  if (first?.op !== "if") throw new Error("Missing hit");
  const methodRead = read.map((op): NeutralInstr => {
    if (op.op === "i32.const") return n(1);
    if (op.op === "if") return { ...op, then: [get(2), global(0), n(1), n(1), call(binder)] };
    return op;
  });
  const condition: NeutralInstr = {
    op: "if",
    blockType: { kind: "val", type: anyref },
    then: [nil],
    else: [
      get(2),
      get(5),
      get(3),
      { ...call(bridge), op: "call", funcIdx: bridge, callTargetProfile: { unitId: "caller", value: 7 } },
      set(6),
      get(6),
    ],
  };
  first.then = [
    ...methodRead,
    set(5),
    get(5),
    call(singleton),
    call(comparator),
    condition,
    ...box(42),
    call(comparator),
    { op: "if", blockType: empty, then: [], else: [{ op: "unreachable" }] },
    n(1),
    ret,
  ];
  mod.functions[method]!.locals.push({ name: "method", type: anyref }, { name: "result", type: anyref });
  const checked = mod.functions[wrapper]!.body[0];
  if (checked?.op !== "block") throw new Error("Missing guard");
  mod.functions.push(
    {
      name: "init",
      typeIdx: types + 2,
      exported: false,
      locals: [],
      body: [...bump(bootstraps), n(2), { op: "global.set", index: state }],
    },
    {
      name: "singleton",
      typeIdx: 7,
      exported: false,
      locals: [],
      body: [
        global(state),
        n(2),
        { op: "i32.ne" },
        { op: "if", blockType: empty, then: [call(init)] },
        global(builtin),
        { op: "object.non_null" },
      ],
    },
    {
      name: "target",
      typeIdx: types + 3,
      exported: false,
      locals: [{ name: "proof", type: anyref }],
      body: [
        get(1),
        { op: "i32.eqz" },
        { op: "if", blockType: { kind: "val", type: anyref }, then: read, else: [nil] },
      ],
    },
    {
      name: "bridge",
      typeIdx: types + 4,
      exported: false,
      locals: [],
      body: [
        { ...checked, body: [...checked.body.slice(0, 12), n(0), get(0), get(2), call(target), ret] },
        call(dynamic),
      ],
    },
  );
  const probe = mod.functions[5]!;
  const array = probe.body.findIndex((op) => op.op === "sequence.new_fixed");
  probe.body.splice(
    array,
    1,
    nil,
    n(1),
    { op: "record.new", type: carrier },
    { op: "record.new", type: slots.propEntry },
    { op: "sequence.new_fixed", type: slots.propMap, length: 2 },
  );
  mod.invocationContext = {
    globals: [0, 0, 0],
    adapters: [],
    sourceMethods: {
      undefinedGlobal: 0,
      dispatchers: [],
      targets: [{ handle: 1, allocation: carrier, self: carrier, arity: 0, unitId: "target" }],
    },
  };
  const lookup = new Map(bridges);
  lookup.set(bridge, { entry: target, receiver: 2, call: 15 });
  specializeGuardedFieldPredicates(
    mod,
    { ...slots, state, hashedString: hashed },
    binder,
    comparator,
    lookup,
    new Map([["caller", new Map([[7, new Map([["target", { conditionalReadKey: "x", hits: 50 }]])]])]]),
    comparator,
  );
  const lowered = mod.functions.find((fn) => fn.name === "target__predicate_subject");
  if (!lowered) throw new Error("Missing subject carrier");
  const branch = lowered.body[2];
  expect(branch?.op).toBe("if");
  if (branch?.op !== "if" || branch.then[2]?.op !== "if") throw new Error("Missing fallback read");
  branch.then[2].then.unshift(...bump(5));
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(mod))));
  const run = exports.probe as (kind: number) => number;
  expect(run(0)).toBe(1);
  expect((exports.entries as WebAssembly.Global).value).toBe(0);
  (exports.state as WebAssembly.Global).value = 1;
  expect(run(0)).toBe(1);
  expect((exports.bootstraps as WebAssembly.Global).value).toBe(1);
  expect((exports.entries as WebAssembly.Global).value).toBe(1);
  expect(run(2)).toBe(1);
  expect((exports.entries as WebAssembly.Global).value).toBe(2);
});

it("uses the trained false exit only after both lookups, including a getter that replaces the subject", () => {
  function build(kind: "plain" | "hot" | "cold" | "wrongKey" | "wrongSite" | "wrongTarget" | "shared") {
    const { mod, group, moduleBinder, boolean, paired } = groupFixture();
    const chars = mod.types.length,
      hashed = chars + 1;
    mod.types.push(
      { kind: "array", element: i32, mutable: false },
      {
        kind: "struct",
        fields: [i32, i32, ref(chars), i32, i32, anyref, anyref, anyref].map((type, i) => ({
          name: "s" + i,
          type,
          mutable: false,
        })),
      },
    );
    mod.globals[0] = {
      name: "key",
      type: ref(hashed),
      mutable: false,
      init: [
        n(1),
        n(0),
        n(120),
        { op: "sequence.new_fixed", type: chars, length: 1 },
        n(1),
        n(0),
        nil,
        nil,
        nil,
        { op: "record.new", type: hashed },
      ],
    };
    mod.invocationContext = {
      globals: [0, 0, 0],
      adapters: [],
      sourceMethods: {
        undefinedGlobal: 0,
        dispatchers: [],
        targets: [{ handle: 1, allocation: carrier, self: carrier, arity: 1, unitId: "target" }],
      },
    };
    const caller = mod.functions[group]!,
      first = caller.body[4];
    if (first?.op !== "if") throw Error("missing predicate arm");
    const arm = first.then.slice(0, -1);
    arm.push({ op: "call", funcIdx: wrapper, callTargetProfile: { unitId: "caller", value: 7 } });
    caller.body = [
      n(1),
      { op: "if", blockType: { kind: "val", type: i32 }, then: arm, else: kind === "shared" ? arm : [n(0)] },
    ];
    const heat = new Map([
      [
        "caller",
        new Map([
          [
            kind === "wrongSite" ? 8 : 7,
            new Map([
              [
                kind === "wrongTarget" ? "foreign" : "target",
                { hits: kind === "cold" ? 1 : 11000, falseExitReadKey: kind === "wrongKey" ? "y" : "x" },
              ],
            ]),
          ],
        ]),
      ],
    ]);
    groupGuardedFieldMisses(
      mod,
      { ...slots, object: carrier, hashedString: hashed },
      binder,
      moduleBinder,
      comparator,
      boolean,
      paired,
      kind === "plain" ? undefined : heat,
    );
    expect(mod.functions[group]!.locals.some((l) => l.name === "exitArgument")).toBe(kind === "hot");
    mod.functions[wrapper]!.body.unshift(...bump(5));
    return new WebAssembly.Module(Uint8Array.from(emitGc(mod)));
  }
  for (const kind of ["cold", "wrongSite", "wrongTarget", "wrongKey", "shared"] as const) build(kind);
  const plain = build("plain"),
    hot = build("hot");
  for (let mode = 0; mode < 20; mode++) {
    function run(binary: WebAssembly.Module) {
      const { exports } = new WebAssembly.Instance(binary);
      const n = (name: string) => (exports[name] as WebAssembly.Global).value;
      let value = -1;
      try {
        value = (exports.groupProbe as (m: number) => number)(mode);
      } catch (error) {
        expect(error).toBeInstanceOf(WebAssembly.Exception);
      }
      return {
        out: [value, n("hits"), n("reads"), n("moduleReads"), n("replaced"), n("coldHits")],
        calls: n("entries"),
      };
    }
    const before = run(plain),
      after = run(hot);
    expect(after.out).toEqual(before.out);
    if (mode === 0) expect([before.calls, after.calls]).toEqual([1, 0]);
    if (mode === 6) expect([after.out[0], after.out[3], after.calls]).toEqual([1, 1, 1]);
  }
});
