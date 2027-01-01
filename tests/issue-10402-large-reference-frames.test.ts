// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { lowerPreparedProgram } from "../src/compiler/prepared-lowering.js";
import { resolveCompileTargetProfile } from "../src/target-profile.js";
import { emitBinary } from "../src/emit/binary.js";
import { createEmptyModule } from "../src/ir/types.js";
import { SOURCE_POS, type ValType } from "../src/wasm/model/instructions.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { withoutFinishedSetups } from "../src/wasm/physical/finished-setups.js";
import { compactReferenceFrames } from "../src/wasm/physical/large-reference-frames.js";
import { neutralProgram } from "../src/wasm/physical/neutral-program.js";
import { gcProgram } from "../src/wasm/physical/neutral-to-gc.js";
import { packModule, unpackModule } from "../src/wasm/physical/packed-code.js";
import { toGcModule } from "../src/wasm/physical/packed-gc-form.js";
import { shareLocals } from "../src/wasm/physical/shared-locals.js";

const int = { kind: "i32" } as const;
const box: ValType = { kind: "ref_null", typeIdx: 0 };
const get = (index: number): NeutralInstr => ({ op: "local.get", index });
const set = (index: number): NeutralInstr => ({ op: "local.set", index });
const num = (value: number): NeutralInstr => ({ op: "i32.const", value });
const repeat = <T>(n: number, x: T): T[] => Array.from({ length: n }, () => x);
const long = repeat<NeutralInstr>(65_536, { op: "nop" });
const many = repeat(4096, box);

function source(types: ValType[], body: NeutralInstr[]) {
  const module = createEmptyModule();
  const mod = neutralProgram(module);
  mod.types.push(
    {
      kind: "rec",
      types: [
        { kind: "struct", name: "Box", fields: [{ name: "n", type: int, mutable: true }] },
        { kind: "struct", name: "Other", fields: [] },
      ],
    },
    { kind: "func", params: [int], results: [int] },
  );
  const locals = types.map((type, i) => ({ name: "v" + i, type }));
  mod.functions.push({ name: "f", typeIdx: 2, exported: true, locals, body });
  mod.exports.push({ name: "f", desc: { kind: "func", index: 0 } });
  return module;
}

function program(types: ValType[], body: NeutralInstr[]) {
  return packModule(neutralProgram(source(types, body)), true, "neutral");
}

function execute(mod: ReturnType<typeof program>) {
  const bytes = emitBinary(gcProgram(unpackModule(toGcModule(mod))));
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(bytes));
  return exports.f as (n: number) => number;
}

it("gives each recursive invocation its own slots, preserving tee, aliases and uninitialized reads", () => {
  const position = { file: "wide.js", line: 12, column: 8 };
  const again: NeutralInstr[] = [get(0), num(1), { op: "i32.sub" }, { op: "call", funcIdx: 0 }];
  const body: NeutralInstr[] = [
    ...long,
    get(1),
    { op: "object.is_null" },
    set(4097),
    get(0),
    { op: "record.new", type: 0 },
    { op: "local.tee", index: 1, [SOURCE_POS]: position },
    set(4096),
    get(1),
    get(0),
    get(4097),
    { op: "i32.add" },
    { op: "record.set", type: 0, field: 0 },
    num(7),
    { op: "record.new", type: 0 },
    set(1),
    get(0),
    { op: "if", blockType: { kind: "val", type: int }, then: again, else: [num(0)] },
    get(4096),
    { op: "record.get", type: 0, field: 0 },
    { op: "i32.add" },
    get(1),
    { op: "record.get", type: 0, field: 0 },
    { op: "i32.add" },
  ];
  const original = program([...many, int], body);
  const compact = compactReferenceFrames(original);
  expect(original.functions[0]!.locals).toHaveLength(4097);
  expect(compact.functions[0]!.locals).toHaveLength(3);
  const rows = compact.code.shallowOps(compact.functions[0]!.list);
  expect(rows.find((op) => op.op === "sequence.set")?.[SOURCE_POS]).toEqual(position);
  const f = execute(compact);
  expect([f(3), f(0), f(1)]).toEqual([38, 8, 17]);
});

it("remaps shared branches, separating nullable types while retaining hot and non-null locals", () => {
  const other: ValType = { kind: "ref_null", typeIdx: 1 };
  const specific: ValType = { kind: "ref", typeIdx: 0 };
  const arm: NeutralInstr[] = [get(4353), set(1), get(4352), { op: "object.is_null" }];
  const six = (body: NeutralInstr[]) => repeat<NeutralInstr>(6, { op: "block", blockType: { kind: "empty" }, body });
  const body: NeutralInstr[] = [
    ...long,
    ...six(six([get(2), { op: "drop" }])),
    num(6),
    { op: "record.new", type: 0 },
    set(4353),
    get(0),
    { op: "if", blockType: { kind: "val", type: int }, then: arm, else: arm },
    get(1),
    { op: "record.get", type: 0, field: 0 },
    { op: "i32.add" },
  ];
  const compact = compactReferenceFrames(program([...many, ...repeat(256, other), specific], body));
  expect(compact.types.slice(-2)).toMatchObject([{ element: box }, { element: other }]);
  const names = compact.functions[0]!.locals.map(({ name }) => name);
  expect(new Set(names).size).toBe(names.length);
  expect(compact.functions[0]!.locals.slice(-2).map((local) => local.type)).toEqual([box, specific]);
  const f = execute(compact);
  expect([f(0), f(1)]).toEqual([7, 7]);
});

it("keeps abstract anyref and eqref groups distinct and initialized to null", () => {
  const any: ValType = { kind: "anyref" };
  const eq: ValType = { kind: "eqref" };
  const types = [...repeat(2048, any), ...repeat(2048, eq)];
  const mod = program(types, [
    ...long,
    get(0),
    { op: "record.new", type: 0 },
    set(2049),
    get(2049),
    set(1),
    get(1),
    { op: "object.is_null" },
    get(4096),
    { op: "object.is_null" },
    { op: "i32.sub" },
  ]);
  const compact = compactReferenceFrames(mod);
  expect(compact.types.slice(-2)).toMatchObject([{ element: any }, { element: eq }]);
  expect(execute(compact)(4)).toBe(-1);
});

it.each(["wasi", "standalone"] as const)("shares slots only in oversized functions of a quick build (%s)", (target) => {
  const body: NeutralInstr[] = [...long];
  for (let i = 1; i <= many.length; i++)
    body.push(num(i), { op: "record.new", type: 0 }, set(i), get(i), { op: "record.get", type: 0, field: 0 }, set(0));
  body.push(get(0));
  const mod = source(many, body);
  const small = source([box, box], [get(0)]).functions[0]!;
  mod.functions.push({ ...small, name: "small" });
  mod.exports.push({ name: "small", desc: { kind: "func", index: 1 } });
  const result = lowerPreparedProgram(mod, resolveCompileTargetProfile({ target }), { prefer: "quick-build" });
  const lengths = new Map(result.module.functions.map((fn) => [fn.name, fn.locals.length]));
  expect(lengths.get("f")).toBe(1);
  expect(lengths.get("small")).toBe(2);
  const exports = runCommand(result.module);
  expect((exports.f as (n: number) => number)(0)).toBe(many.length);
  expect((exports.small as (n: number) => number)(7)).toBe(7);
});

function simultaneousReads() {
  const body: NeutralInstr[] = [...long];
  for (let i = 1; i <= many.length; i++) body.push(num(i), { op: "record.new", type: 0 }, set(i));
  body.push(get(0));
  for (let i = 1; i <= many.length; i++) body.push(get(i), { op: "record.get", type: 0, field: 0 }, { op: "i32.add" });
  return body;
}

it("keeps all simultaneously live references distinct after slot reuse", () => {
  const mod = program(many, simultaneousReads());
  mod.functions.push({ ...mod.functions[0]!, name: "same", exported: false });
  const compact = compactReferenceFrames(shareLocals(mod));
  expect(compact.types).toHaveLength(3); // one recursive group, the signature and one shared array type
  expect(compact.functions.map((fn) => fn.locals.length)).toEqual([2, 2]);
  const f = execute(compact);
  expect(f(9)).toBe(9 + (4096 * 4097) / 2);
});

it("leaves the completed setup check ahead of the first frame allocation", () => {
  const mod = program(many, [
    { op: "global.get", index: 0 },
    num(2),
    { op: "i32.eq" },
    { op: "if", blockType: { kind: "empty" }, then: [{ op: "return" }] },
    num(2),
    { op: "global.set", index: 0 },
    ...long,
    get(1),
    { op: "drop" },
  ]);
  mod.types[1] = { kind: "func", params: [int], results: [] };
  mod.globals.push({ name: "progress", type: int, mutable: true, init: [num(2)] });
  const compact = compactReferenceFrames(mod);
  expect(compact.functions[0]!.locals).toHaveLength(2);
  const finished = withoutFinishedSetups(toGcModule(compact), () => 2);
  expect(finished.code.isEmpty(finished.functions[0]!.list)).toBe(true);
});

it("bounds expansion by the emitted uses of a shared list", () => {
  const reads = many.flatMap((_, i): NeutralInstr[] => [get(i + 1), { op: "drop" }]);
  const copies = repeat<NeutralInstr>(250, { op: "block", blockType: { kind: "empty" }, body: reads });
  const mod = program(many, [...long, ...copies, get(0)]);
  expect(compactReferenceFrames(mod)).toBe(mod);
  const bytes = emitBinary(gcProgram(unpackModule(toGcModule(mod))));
  expect(WebAssembly.validate(bytes)).toBe(true);
});

it("keeps the original frame when expanding distinct accesses would exceed the body budget", () => {
  const uses = many.flatMap((_, i): NeutralInstr[] => [get(i + 1), { op: "drop" }]);
  const mod = program(many, [...long, ...long, ...repeat(32, uses).flat(), get(0)]);
  expect(compactReferenceFrames(mod)).toBe(mod);
});

it("leaves small frames, short bodies and numeric slots untouched", () => {
  for (const mod of [
    program([box], [...long, get(0)]),
    program(many, [get(0)]),
    program(repeat(4096, int), [...long, get(0)]),
  ])
    expect(compactReferenceFrames(mod)).toBe(mod);
});

it.each([undefined, "quick-build"] as const)("compacts the WASI frame before wrapping the command (%s)", (prefer) => {
  const target = resolveCompileTargetProfile({ target: "wasi" });
  const result = lowerPreparedProgram(source(many, simultaneousReads()), target, { prefer });
  expect(result.started).toBe(false);
  expect(result.module.functions.find((fn) => fn.name === "f")?.locals).toHaveLength(2);
  const exports = runCommand(result.module);
  const f = exports.f as (seed: number) => number;
  const sum = (4096 * 4097) / 2;
  expect([f(3), f(9)]).toEqual([sum + 3, sum + 9]);
});

function runCommand(command: Parameters<typeof emitBinary>[0]) {
  const module = new WebAssembly.Module(emitBinary(command));
  const wasi = Object.fromEntries(
    WebAssembly.Module.imports(module).map(({ name }) => [
      name,
      () => {
        throw new Error(name);
      },
    ]),
  );
  const { exports } = new WebAssembly.Instance(module, { wasi_snapshot_preview1: wasi });
  (exports._start as (() => void) | undefined)?.();
  return exports;
}
