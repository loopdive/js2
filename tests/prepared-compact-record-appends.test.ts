// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { specializeCompactRecordAppends } from "../src/backend/wasmgc/program/compact-record-appends.js";
import { installParentAbsence } from "../src/backend/wasmgc/program/compact-record-parents.js";
import { compactReadPositions } from "../src/backend/wasmgc/program/compact-record-reads.js";
import { installRecordShapes, LOOKUP_ONLY_ORDINAL } from "../src/backend/wasmgc/program/compact-record-shapes.js";
import { fuseFieldTests } from "../src/backend/wasmgc/program/literal-field-tests.js";
import type { RecordLayout } from "../src/backend/wasmgc/program/compact-record-storage.js";
import { localGet as get, localSet as set, i32Const as n } from "../src/runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import { rewriteChildren, walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { neutralModule } from "./helpers/neutral-programs.js";

const anyref = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const global = (index: number): PlainInstr => ({ op: "global.get", index });
const d: RecordLayout = {
  record: 1,
  shape: 2,
  tail: 3,
  object: 4,
  propMap: 5,
  propEntry: 6,
  hashedString: 7,
  transition: 2,
  offset: 6,
  emptyShape: 4,
  leftShape: 4,
  receiver: 0,
  state: 0,
  initialize: 0,
  createWithPrototype: 0,
  findOwn: 0,
  insert: 0,
  grow: 0,
  initializers: [],
};

function fixture() {
  const mod = neutralModule();
  mod.types.push(
    { kind: "func", params: [anyref, anyref, anyref, anyref], results: [i32] },
    { kind: "func", params: [], results: [anyref] },
  );
  for (const name of ["first", "second"])
    mod.globals.push({
      name,
      type: anyref,
      mutable: false,
      init: [{ op: "record.new", type: d.hashedString }],
    });
  const put = (key: number, receiver: number = 0): NeutralInstr[] => [
    get(0),
    global(key),
    get(1),
    get(receiver),
    call(1),
    { op: "drop" },
  ];
  mod.functions = [1, 0, 1, 1, 1].map((typeIdx, i) => ({
    typeIdx,
    name: "method" + i,
    exported: false,
    locals:
      i === 4
        ? [
            { name: "result", type: anyref },
            { name: "value", type: anyref },
          ]
        : [],
    body: [],
  }));
  mod.functions[4]!.body = [call(0), set(0), ...put(0), ...put(1), ...put(1), get(0)];
  return mod;
}

it("keeps duplicate literal identities on the original predicate path even across a hash collision", () => {
  const mod = fixture();
  for (const text of ["x", "y", "x", "x"]) {
    mod.globals.push({
      name: "key" + mod.globals.length,
      type: { kind: "ref", typeIdx: d.hashedString },
      mutable: false,
      init: [
        n(1),
        n(0),
        n(text.charCodeAt(0)),
        { op: "sequence.new_fixed", type: 0, length: 1 },
        n(29),
        n(0),
        ...Array.from({ length: 3 }, (): NeutralInstr => ({ op: "object.null", type: 0 })),
        { op: "record.new", type: d.hashedString },
      ],
    });
  }
  const layout = { ...d, emptyShape: mod.globals.length, leftShape: mod.globals.length };
  const { unique } = installRecordShapes(layout, mod, 8, 8);
  expect([...unique]).toEqual([3]);
  const test = (key: number) => [get(0), global(key), n(54), call(0), call(1)];
  mod.functions[4]!.body = [...test(2), { op: "drop" }, ...test(3)];
  const result = fuseFieldTests(mod, layout, { truth: 1, boolean: 0 }, 0, rewriteChildren, {
    layout,
    unique,
    absent: 2,
  });
  const body = result.functions[4]!.body;
  expect(body.slice(0, 5)).toEqual(test(2));
  expect(body.at(-1)).toEqual(call(result.functions.findIndex((fn) => fn.name === "__test_literal_field")));
});

it("shares an ordinal helper and uses a lookup-only shape cache", () => {
  const mod = fixture();
  const result = specializeCompactRecordAppends(mod, d, 1, 3, new Map(), undefined);
  const added = result.functions.slice(5);
  expect(added).toHaveLength(2);
  expect(result.globals).toHaveLength(mod.globals.length + 1);
  expect(result.types.at(-2)).toMatchObject({ kind: "array", element: { kind: "ref_null", typeIdx: d.shape } });
  const original = result.functions[4]!.body;
  expect(original.filter((op) => op.op === "call")).toEqual([call(0), call(5), call(6), call(6)]);
  for (const [i, fn] of added.entries()) {
    const fast = fn.body[0];
    if (fast?.op !== "block") throw new Error("Missing guarded Append");
    expect(fast.body).toContainEqual(n(3 + i));
    expect(fast.body).toContainEqual(call(3));
    expect(fast.body.filter((op) => op.op === "record.set").map((op) => [op.type, op.field])).toEqual([
      [d.record, d.offset + 1 + 3 + i],
      [d.record, d.offset],
      [d.object, OBJECT_FIELD.count],
      [d.object, OBJECT_FIELD.nextSeq],
    ]);
    let lookups = 0;
    walkInstructionDag(fast.body, (op) => {
      if (op.op === "if" && op.then.some((item) => item.op === "call" && item.funcIdx === d.transition)) {
        const transition = op.then.findIndex((item) => item.op === "call" && item.funcIdx === d.transition);
        expect(op.then[transition - 2]).toEqual(n(LOOKUP_ONLY_ORDINAL));
        lookups++;
      }
    });
    expect(lookups).toBe(1);
    expect(fn.body.slice(-5)).toEqual([get(0), get(1), get(2), get(3), call(1)]);
  }
});

it("keeps dynamic keys, different receivers, and unstable call results with the original setter", () => {
  for (const change of ["receiver", "key", "producer"] as const) {
    const mod = fixture();
    const body = mod.functions[4]!.body;
    if (change === "receiver") body[5] = get(1);
    if (change === "key") body[3] = get(1);
    if (change === "producer") body.unshift(get(1), set(0));
    else {
      // The two other literal sites are independently eligible, even
      // when the first is dynamic. Only those two may change.
      const mixed = specializeCompactRecordAppends(mod, d, 1, 3, new Map(), undefined);
      expect(mixed.functions[4]!.body.slice(0, 8)).toEqual(body.slice(0, 8));
      expect(mixed.functions[4]!.body.filter((op) => op.op === "call")).toEqual([call(0), call(1), call(5), call(5)]);
      const others = [...body];
      for (const i of [8, 14]) others[i + (change === "receiver" ? 3 : 1)] = get(1);
      mod.functions[4]!.body = others;
    }
    expect(specializeCompactRecordAppends(mod, d, 1, 3, new Map(), undefined)).toBe(mod);
  }
});

it("inlines only unshared groups with literal keys and checks a bypassed assignment", () => {
  function prepare(mode: "local" | "parameter" | "shared") {
    const mod = fixture();
    const fn = mod.functions[4]!;
    mod.globals.push({ ...mod.globals[0]!, name: "third" });
    fn.locals.push({ name: "key", type: anyref });
    if (mode === "parameter") {
      fn.typeIdx = mod.types.push({ kind: "func", params: [anyref, anyref, anyref], results: [anyref] }) - 1;
    }
    const writes: NeutralInstr[] = [0, 1, 2].flatMap((key): NeutralInstr[] => [
      get(0),
      key === 0 ? get(2) : global(key),
      get(1),
      get(0),
      call(1),
      { op: "drop" },
    ]);
    const empty = { kind: "empty" } as const;
    fn.body = [
      call(0),
      set(0),
      n(0),
      { op: "if", blockType: empty, then: [global(0), set(2)] },
      n(1),
      { op: "if", blockType: empty, then: writes, ...(mode === "shared" && { else: writes }) },
      get(0),
    ];
    const parents = installParentAbsence(d, mod, 3, rewriteChildren);
    const result = specializeCompactRecordAppends(mod, d, 1, 3, new Map(), parents);
    const hits: NeutralInstr[][] = [];
    walkInstructionDag(result.functions[4]!.body, (op) => {
      if (op.op === "block" && op.body[0]?.op === "block") hits.push(op.body[0].body);
    });
    return hits;
  }
  const copies = prepare("local");
  expect(copies).toHaveLength(3);
  expect(copies[0]!.slice(0, 3)).toEqual([get(2), { op: "object.is_null" }, { op: "br_if", depth: 0 }]);
  for (const fast of copies) {
    expect(fast.some((op) => op.op === "call")).toBe(false);
    const reads = fast.flatMap((op) => (op.op === "record.get" ? [[op.type, op.field]] : []));
    expect(reads).not.toContainEqual([d.object, OBJECT_FIELD.props]);
    expect(reads).not.toContainEqual([d.object, OBJECT_FIELD.count]);
    expect(reads).toContainEqual([d.object, OBJECT_FIELD.flags]);
    expect(reads).toContainEqual([d.object, OBJECT_FIELD.proto]);
    expect(reads.filter(([type]) => type === d.shape)).toEqual([[d.shape, 0]]);
    expect(reads).toContainEqual([d.record, d.offset]);
    expect(fast.at(-1)).toEqual({ op: "br", depth: 1 });
  }
  expect(prepare("parameter")).toHaveLength(2);
  expect(prepare("shared")).toHaveLength(0);
});

it("retires the very same edge table on structural writes and realm resets", () => {
  const mod = fixture();
  mod.functions[d.initialize]!.body = [n(1), { op: "global.set", index: d.state }];
  const parents = installParentAbsence(d, mod, 3, rewriteChildren);
  const witness = parents.append;
  if (!witness) throw new Error("Missing append table");
  const result = specializeCompactRecordAppends(mod, d, 1, 3, new Map(), parents);
  expect(mod.globals[witness.cache]!.init[0]).toEqual(n(0));
  expect(result.globals[witness.cache]!.init[0]).toEqual(n(2));
  for (const index of [d.initialize, 3]) {
    const clears: NeutralInstr[] = [];
    walkInstructionDag(result.functions[index]!.body, (op) => {
      if (op.op === "sequence.fill" && op.type === witness.type) clears.push(op);
    });
    expect(clears).toHaveLength(1);
  }
  for (const fn of result.functions.slice(5)) {
    const fast = fn.body[0];
    if (fast?.op !== "block") throw new Error("Missing append body");
    const cold = fast.body.find((op) => op.op === "if" && op.then.some((x) => x.op === "call" && x.funcIdx === 3));
    if (cold?.op !== "if") throw new Error("Missing absence check");
    const last = cold.then.at(-1);
    if (last?.op !== "if") throw new Error("Missing conditional cache publication");
    expect(last.then[0]).toEqual(global(witness.cache));
    expect(last.then.at(-1)).toEqual({ op: "sequence.set", type: witness.type });
  }
});

it("plans incoming record writes separately from local factories and declines rebound parameters", () => {
  function prepare(rebind: boolean) {
    const mod = fixture();
    const fn = mod.functions[4]!;
    fn.typeIdx = mod.types.push({ kind: "func", params: [anyref, anyref], results: [anyref] }) - 1;
    const store = (owner: number): NeutralInstr[] => [
      get(owner),
      global(0),
      get(1),
      get(owner),
      call(1),
      { op: "drop" },
    ];
    fn.body = [call(0), set(2), ...store(2), ...(rebind ? [get(1), set(0)] : []), ...store(0), get(0)];
    const parents = installParentAbsence(d, mod, 3, rewriteChildren);
    const result = specializeCompactRecordAppends(mod, d, 1, 3, new Map(), parents);
    const body = result.functions[4]!.body;
    const targets = body.flatMap((op, i) =>
      op.op === "call" && op.funcIdx !== 0 ? [{ target: op.funcIdx, operand: body[i - 1] }] : [],
    );
    return { targets, size: result.globals[parents.append!.cache]!.init[0] };
  }
  expect(prepare(false)).toEqual({
    targets: [
      { target: 5, operand: n(0) },
      { target: 5, operand: n(1) },
    ],
    size: n(2),
  });
  expect(prepare(true)).toEqual({
    targets: [
      { target: 5, operand: n(0) },
      { target: 1, operand: get(0) },
    ],
    size: n(1),
  });
});

it("reserves initialized parameter slots for replacement and keeps incoming append hints local", () => {
  const mod = fixture();
  const fn = mod.functions[4]!;
  fn.typeIdx = mod.types.push({ kind: "func", params: [anyref, anyref], results: [anyref] }) - 1;
  const store = (key: number): NeutralInstr[] => [get(0), global(key), get(1), get(0), call(1), { op: "drop" }];
  fn.body = [...store(0), ...store(1), get(0)];
  const prediction = compactReadPositions(mod, d, [[0]]);
  const parents = installParentAbsence(d, mod, 3, rewriteChildren);
  const result = specializeCompactRecordAppends(mod, d, 1, 3, new Map(), parents, prediction);
  expect(result.functions[4]!.body.filter((op) => op.op === "call")).toEqual([call(1), call(5)]);
  expect(result.functions[5]!.name).toBe("__append_compact_record_3");
  expect([...prediction.incoming]).toEqual([[0, { helper: 5, key: 1 }]]);
  expect(prediction.position(1, false)).toBeUndefined();
  expect(prediction.independent(1)).toBe(false);
});

it("keeps the same final property after different predecessors in separate guarded edges", () => {
  const mod = fixture();
  const fn = mod.functions[4]!;
  mod.globals.push({ ...mod.globals[0]!, name: "third" });
  fn.typeIdx = mod.types.push({ kind: "func", params: [anyref, anyref], results: [anyref] }) - 1;
  const store = (owner: number, key: number): NeutralInstr[] => [
    get(owner),
    global(key),
    get(2),
    get(owner),
    call(1),
    { op: "drop" },
  ];
  fn.body = [...store(0, 0), ...store(0, 2), ...store(1, 1), ...store(1, 2), get(0)];
  const layout = { ...d, retireBeforeFlags: true };
  const parents = installParentAbsence(layout, mod, 3, rewriteChildren);
  const result = specializeCompactRecordAppends(mod, layout, 1, 3, new Map(), parents);
  const body = result.functions[4]!.body;
  const helper = result.functions.findIndex((fn) => fn.name === "__append_compact_record_4");
  const slots = body.flatMap((op, i) => (op.op === "call" && op.funcIdx === helper ? [body[i - 1]] : []));
  expect(slots).toEqual([n(1), n(3)]);
  const guard = result.functions[helper]!.body[0];
  if (guard?.op !== "block") throw new Error("Missing append guard");
  const cold = guard.body.find(
    (op) => op.op === "if" && op.then.some((next) => next.op === "call" && next.funcIdx === d.transition),
  );
  if (cold?.op !== "if") throw new Error("Missing append refill");
  const shape = cold.then.findIndex((op) => op.op === "global.get" && op.index === layout.leftShape);
  expect(shape).toBeGreaterThanOrEqual(0);
  expect(cold.then.slice(shape + 1, shape + 3)).toEqual([{ op: "object.same" }, { op: "br_if", depth: 1 }]);
});

it("moves the ordinary-carrier check behind only a matching first inline append", () => {
  function prepare(mode: "match" | "other" | "prefix" | "branch" | "effect") {
    const mod = fixture();
    const fn = mod.functions[4]!;
    mod.globals.push({ ...mod.globals[0]!, name: "third" });
    const check =
      mod.functions.push({
        typeIdx: mod.types.push({ kind: "func", params: [anyref], results: [i32] }) - 1,
        name: "test",
        exported: false,
        locals: [],
        body: [
          ...(mode === "effect" ? [call(0), { op: "drop" } as const] : []),
          get(0),
          { op: "object.is", type: d.object },
        ],
      }) - 1;
    const layout: RecordLayout = {
      ...d,
      records: {
        ownElements: {},
        set: 1,
        create: 0,
        initFunctions: [],
        prototypeKey: 0,
        undefinedGlobal: 0,
        construction: { constructible: 0, isFunction: 0, isUndefined: 0, primitive: new Set(), isOrdinary: check },
      },
    };
    fn.body = [
      call(0),
      set(0),
      ...[0, 1, 2].flatMap((key): NeutralInstr[] => [
        get(mode === "other" ? 1 : 0),
        call(check),
        {
          op: "if",
          blockType: { kind: "val", type: i32 },
          then: [
            ...(mode === "prefix" ? [get(1), set(1)] : []),
            get(0),
            global(key),
            get(1),
            get(0),
            call(1),
            { op: "i32.eqz" },
          ],
          else: mode === "branch" ? [n(1), { op: "br", depth: 0 }] : [call(0), set(1), get(1), call(check)],
        },
        { op: "drop" },
      ]),
      get(0),
    ];
    const parents = installParentAbsence(layout, mod, 3, rewriteChildren);
    return specializeCompactRecordAppends(mod, layout, 1, 3, new Map(), parents).functions[4]!.body;
  }
  const moved = prepare("match");
  expect(moved).toHaveLength(9);
  for (const index of [2, 4, 6]) {
    const dispatch = moved[index];
    if (dispatch?.op !== "block") throw new Error("Missing shared dispatch");
    expect(dispatch.body[1]).toEqual({ op: "i32.eqz" });
    const attempt = dispatch.body[0];
    if (attempt?.op !== "block") throw new Error("Missing append attempt");
    expect(attempt.body[0]?.op).toBe("block");
    expect(attempt.body.slice(1, 4)).toEqual([get(0), call(5), { op: "i32.eqz" }]);
    expect(attempt.body[4]).toMatchObject({
      op: "if",
      then: [call(0), set(1), get(1), call(5), { op: "br", depth: 2 }],
    });
  }
  for (const mode of ["other", "prefix", "branch", "effect"] as const) {
    const kept = prepare(mode);
    expect(kept[3]).toEqual(call(5));
    expect(kept[4]?.op).toBe("if");
  }
});
