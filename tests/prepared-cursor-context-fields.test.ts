// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { specializeCursorContext } from "../src/backend/wasmgc/program/cursor-context-fields.js";
import {
  extendOwnDataRow,
  fixedStartupLayout,
  reserveOwnDataRow,
  startedOwnDataRows,
} from "../src/backend/wasmgc/startup/own-data-rows.js";
import type { StartedHeap, StartedValue } from "../src/backend/wasmgc/startup/started-heap.js";
import { asciiTokenRegionOperand } from "../src/shared/contracts/ascii-token-region.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../src/runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import {
  globalGet as global,
  globalSet,
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  recordGet,
  recordSet,
} from "../src/runtime/wasmgc/values/emit-idioms.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import type { ValType } from "../src/wasm/model/instructions.js";
import { gcProgram } from "../src/wasm/physical/neutral-to-gc.js";
import { emitGc, neutralModule, nullable } from "./helpers/neutral-programs.js";

const i32 = { kind: "i32" } as const;
const any = { kind: "anyref" } as const;
const field = (type: ValType) => ({ name: "f", type, mutable: true });
const make = (type: number): NeutralInstr => ({ op: "record.new", type });
const call = (funcIdx: number): NeutralInstr => ({ op: "call", funcIdx });
const first = asciiTokenRegionOperand("override"),
  last = asciiTokenRegionOperand("preserve");
const owner = last + 1,
  cell = owner + 1,
  left = cell + 1;
const plan = { target: 0, owners: new Map([[2, 0]]) };
const block = (body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: { kind: "empty" }, body });

function fixture() {
  const m = neutralModule();
  m.types.push(
    { kind: "struct", name: "entry", fields: [field(i32), field(i32), field(i32)] },
    { kind: "array", name: "map", element: nullable(0), mutable: true },
    {
      kind: "struct",
      name: "base",
      role: "js-object",
      superTypeIdx: -1,
      final: false,
      fields: [field(any), field(nullable(1))],
    },
    { kind: "struct", name: "key", fields: [] },
  );
  for (const name of ["left", "right", "extra"])
    m.globals.push({ name, type: { kind: "ref", typeIdx: 3 }, init: [make(3)], mutable: false });
  m.globals.push({ name: "lookups", type: i32, init: [n(0)], mutable: true });
  const fn = (params: ValType[], results: ValType[], body: NeutralInstr[]) =>
    m.functions.push({
      typeIdx: m.types.push({ kind: "func", params, results }) - 1,
      exported: false,
      locals: [],
      body,
      name: "f" + m.functions.length,
    });
  fn([any], [], []);
  const table = (index: number): NeutralInstr[] => [get(index), recordGet(2, 1)];
  const slot = (index: number): NeutralInstr[] => [...table(index), n(1), { op: "sequence.get", type: 1 }];
  fn(
    [nullable(2), { kind: "eqref" }],
    [nullable(0)],
    [
      global(3),
      n(1),
      { op: "i32.add" },
      globalSet(3),
      ...table(0),
      get(1),
      global(1),
      { op: "object.same" },
      { op: "sequence.get", type: 1 },
    ],
  );
  const mode = (k: number): NeutralInstr[] => [get(1), n(k), { op: "i32.eq" }];
  fn(
    [nullable(2), i32],
    [],
    [
      ...mode(1),
      ifEmpty([...slot(0), n(44), recordSet(0, 1)]),
      ...mode(2),
      ifEmpty([...slot(0), n(flags.accessor), get(0), call(0), recordSet(0, 2)]),
      ...mode(3),
      ifEmpty([...slot(0), n(flags.tombstone), get(0), call(0), recordSet(0, 2)]),
      ...mode(5),
      ifEmpty([get(0), call(0)]),
      ...mode(6),
      ifEmpty<NeutralInstr>([{ op: "unreachable" }]),
    ],
  );
  const probe = (key: number): NeutralInstr[] => [
    get(owner),
    { op: "object.non_null" },
    get(key),
    call(1),
    set(cell),
    get(cell),
    { op: "object.is_null" },
    { op: "br_if", depth: 0 },
    get(cell),
    recordGet(0, 2),
    n(flags.tombstone | flags.accessor),
    { op: "i32.and" },
    n(0),
    { op: "i32.ne" },
    { op: "br_if", depth: 0 },
    get(cell),
    recordGet(0, 1),
  ];
  const later: NeutralInstr[] = [...probe(last), get(left), { op: "i32.add" }, { op: "return" }];
  const body: NeutralInstr[] = [
    get(1),
    set(owner),
    ...probe(first),
    set(left),
    get(owner),
    get(0),
    call(2),
    block(later),
  ];
  const params = Array.from(
    { length: owner },
    (_, i): ValType => (i === 1 ? nullable(2) : i === first || i === last ? { kind: "eqref" } : i32),
  );
  fn(params, [i32], [block(body), n(-1)]);
  m.functions[3]!.locals = [
    { name: "owner", type: nullable(2) },
    { name: "cell", type: nullable(0) },
    { name: "left", type: i32 },
  ];
  fn([i32], [i32], []);
  m.exports.push(
    { name: "probe", desc: { kind: "func", index: 4 } },
    { name: "count", desc: { kind: "global", index: 3 } },
  );
  const keys = new Map([
    [first, 0],
    [last, 1],
  ]);
  const install = (stable = false) =>
    specializeCursorContext(m, { object: 2, propEntry: 0, findOwn: 1 }, 3, keys, plan, stable);
  return { m, install, keys, later, body };
}

function exercise(stable = false, ordinary = false) {
  const { m, install, body } = fixture();
  if (ordinary) {
    const base = m.types[2]!;
    if (base.kind !== "struct") throw new Error("Missing base type");
    base.fields.push(field(i32), field(i32), field(i32));
    const raw = left + 1;
    m.functions[3]!.locals.push({ name: "raw", type: any });
    body.splice(
      1,
      1,
      { op: "local.tee", index: raw },
      { op: "object.is", type: 2 },
      { op: "i32.eqz" },
      { op: "br_if", depth: 0 },
      get(raw),
      { op: "object.as", type: 2 },
      { op: "local.tee", index: owner },
      recordGet(2, 4),
      { op: "br_if", depth: 0 },
    );
  }
  const type = m.types.length;
  if (stable) {
    // Retain the payload mutation alone. The entry and its flags are stable.
    m.functions[2]!.body = m.functions[2]!.body.slice(0, 4);
  }
  install(stable);
  expect(m.types.length).toBe(type + 1);
  let validations = 0;
  walkInstructionDag(m.functions[3]!.body, (op) => {
    if (op.op === "record.get" && op.type === type && op.field === (ordinary ? 5 : 2)) validations++;
  });
  expect(validations).toBe(stable ? 1 : 2);
  if (ordinary) {
    const root = m.functions[3]!.body[0];
    if (root?.op !== "block") throw new Error("Missing dispatch");
    expect(root.body[2]).toEqual({ op: "object.is", type });
    const check = root.body[3];
    if (check?.op !== "if") throw new Error("Missing row guard");
    expect(check.then).toContainEqual(recordGet(2, 4));
    expect(check.then).not.toContainEqual({ op: "object.is", type: 2 });
    expect(check.else).toContainEqual({ op: "object.is", type: 2 });
  }
  // Construct the same object and handles as evaluated startup. A second
  // ordinary owner uses the very same table representation without a row.
  const table: NeutralInstr[] = [
    n(0),
    n(20),
    n(0),
    make(0),
    n(1),
    n(21),
    n(0),
    make(0),
    { op: "sequence.new_fixed", type: 1, length: 2 },
    set(1),
  ];
  const base: NeutralInstr[] = [{ op: "object.null", type: 2 }, get(1)];
  if (ordinary) base.push(n(0), n(0), get(0), n(8), { op: "i32.eq" });
  const ref = (i: number): NeutralInstr[] => [get(1), n(i), { op: "sequence.get", type: 1 }, { op: "object.non_null" }];
  const wrapper = m.functions[4]!;
  wrapper.locals = [{ name: "table", type: nullable(1) }];
  wrapper.body = [
    n(0),
    globalSet(3),
    ...table,
    get(0),
    get(0),
    n(4),
    { op: "i32.eq" },
    {
      op: "if",
      blockType: { kind: "val", type: nullable(2) },
      then: [...base, make(2)],
      else: [...base, get(0), n(7), { op: "i32.eq" }, ...ref(0), ...ref(1), make(type)],
    },
    ...Array.from({ length: owner - 2 }, (_, i) => (i + 2 === first ? global(0) : i + 2 === last ? global(1) : n(0))),
    call(3),
  ];
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(m))));
  const run = (mode: number) => [
    (exports.probe as (i: number) => number)(mode),
    (exports.count as WebAssembly.Global).value,
  ];
  return run;
}

it("tests the context row first, preserving owner flags and both fallback branches", () => {
  const run = exercise(false, true);
  expect(run(0)).toEqual([41, 0]);
  expect(run(1)).toEqual([64, 0]);
  expect(run(2)).toEqual([-1, 1]);
  expect(run(3)).toEqual([-1, 1]);
  expect(run(4)).toEqual([41, 2]);
  expect(run(7)).toEqual([41, 2]);
  expect(run(8)).toEqual([-1, 0]);
});

it("reuses a layout proof across payload writes but never revives a retired row", () => {
  const run = exercise(true);
  expect(run(0)).toEqual([41, 0]);
  expect(run(1)).toEqual([64, 0]);
  expect(run(4)).toEqual([41, 2]);
  expect(run(7)).toEqual([41, 2]);
});

it("retains a typed owner across calls but observes live values and falls back at the affected lookup", () => {
  const run = exercise();
  expect(run(0)).toEqual([41, 0]);
  expect(run(1)).toEqual([64, 0]);
  expect(run(2)).toEqual([-1, 1]);
  expect(run(3)).toEqual([-1, 1]);
  expect(run(4)).toEqual([41, 2]);
  expect(run(5)).toEqual([41, 1]);
  expect(() => run(6)).toThrow(WebAssembly.RuntimeError);
  expect(run(0)).toEqual([41, 0]);
});

it("requires a stable owner, both literal keys, the exact data mask and covered writers", () => {
  for (const change of ["receiver", "key", "mask", "writer", "repeat"]) {
    const { m, install, keys, later } = fixture();
    const before = m.functions[3];
    if (change === "receiver") later.unshift(get(1), set(owner));
    if (change === "repeat") m.functions[3]!.body.push(m.functions[3]!.body[0]!);
    if (change === "key") keys.delete(last);
    if (change === "mask") later[10] = n(flags.tombstone);
    if (change === "writer") m.functions[2]!.body.push(recordSet(0, 2));
    install();
    expect(m.functions[3]).toBe(before);
  }
});

it("materializes primary and fixed rows independently, including shared key globals", () => {
  const { m } = fixture();
  const fixed = reserveOwnDataRow(m, 2, 0, [0, 1], plan, true)!;
  const primary = reserveOwnDataRow(m, 2, 0, [0], plan)!;
  const widened = extendOwnDataRow(m, 2, 0, [0, 1, 2])!;
  expect(widened.type).toBe(primary.type);
  const ref = (object: number): StartedValue => ({ kind: "object", object });
  const nil: StartedValue = { kind: "null" };
  const heap: StartedHeap = {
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
      { type: 0, values: [ref(0), nil, { kind: "number", value: 0 }] },
      { type: 0, values: [ref(1), nil, { kind: "number", value: 0 }] },
      { type: 1, values: [ref(2), ref(3)] },
      { type: 2, values: [nil, ref(4)] },
    ],
  };
  const program = gcProgram(widened.module);
  expect(startedOwnDataRows(program, heap, 100)?.objects[5]?.type).toBe(primary.type);
  const missing = { ...heap, globals: new Map([[0, ref(0)]]) };
  expect(startedOwnDataRows(program, missing, 100)?.objects[5]?.type).toBe(primary.type);
  // 48 bytes for the heap, 9 more for the fixed row or 12 for the primary.
  expect(startedOwnDataRows(program, heap, 56)).toBeUndefined();
  expect(startedOwnDataRows(program, heap, 57)?.objects[5]?.type).toBe(fixed.type);
  expect(startedOwnDataRows(program, heap, 60)?.objects[5]?.type).toBe(primary.type);
});

it("prefers ordinary startup allocation only for a complete fixed key set", () => {
  const { m } = fixture();
  expect(fixedStartupLayout(m)).toBeUndefined();
  reserveOwnDataRow(m, 2, 0, [0, 1], plan, true);
  const admit = fixedStartupLayout(m)!;
  expect(admit([1, 2, 0])).toBe(true);
  expect(admit([1, 2])).toBe(false);
  expect(admit([0, 0, 2])).toBe(false);
  m.globals[0] = { ...m.globals[0]!, mutable: true };
  expect(admit([0, 1])).toBe(false);
});
