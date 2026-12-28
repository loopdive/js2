// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import {
  literalExclusions,
  specializeLiteralArguments,
} from "../src/backend/wasmgc/program/literal-string-equality.js";
import { buildNativeWtf16LiteralInitializer } from "../src/runtime/wasmgc/values/string-literal-bodies.js";
import { createConsStringShape } from "../src/runtime/wasmgc/values/string-layouts.js";
import { literalFixtureTypes } from "./helpers/prepared-scope-scan-guard-witness.js";
import { walkInstructions } from "../src/wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import {
  constant as n,
  declines,
  emitGc,
  I32,
  neutralModule,
  nullable,
  onColumns,
} from "./helpers/neutral-programs.js";

const get = (index: number): NeutralInstr => ({ op: "local.get", index });
const read = (index: number): NeutralInstr => ({ op: "global.get", index });
const any = { kind: "anyref" } as const;
const folded = new Map([[2, 0]]);
const specialize: Parameters<typeof onColumns>[0] = (mod) => specializeLiteralArguments(mod, folded, 0);
const layout = {
  nativeStrDataTypeIdx: 0,
  anyStrTypeIdx: 1,
  nativeStrTypeIdx: 2,
  hashedStrTypeIdx: 3,
  consStrTypeIdx: 4,
  utf8StrDataTypeIdx: -1,
  utf8StrTypeIdx: -1,
};

function fixture(word = "\ud800π", mutable = false, prefix: NeutralInstr[] = []) {
  const m = neutralModule();
  const string = nullable(1);
  const { parent, ...rope } = createConsStringShape(
    { kind: "ref" as const, typeIdx: layout.anyStrTypeIdx },
    layout.anyStrTypeIdx,
  );
  m.types.push(
    ...literalFixtureTypes(layout),
    { ...rope, superTypeIdx: parent },
    { kind: "func", params: [any, any], results: [I32] },
    { kind: "func", params: [string, string], results: [I32] },
    { kind: "func", params: [any, any, I32], results: [I32] },
    { kind: "func", params: [I32, I32], results: [I32] },
  );
  m.literalStringEquality = { strictEq: 0, equals: 1, string: 1, hashedString: 3 };
  m.globals.push(
    {
      name: "literal",
      type: { kind: "ref", typeIdx: 3 },
      mutable,
      init: buildNativeWtf16LiteralInitializer(layout, word),
    },
    { name: "effects", type: I32, mutable: true, init: [n(0)] },
    {
      name: "empty",
      type: { kind: "ref", typeIdx: 3 },
      mutable: false,
      init: buildNativeWtf16LiteralInitializer(layout, ""),
    },
  );
  const check: NeutralInstr[] = [get(0), get(1), { op: "call", funcIdx: 0 }];
  // Independent reference for the fixture's two-unit strings. The rope
  // has an empty right child, so all of its text is in the left one.
  const unit = (local: number, i: number): NeutralInstr[] => [
    get(local),
    { op: "object.as", type: 2 },
    { op: "record.get", type: 2, field: 2 },
    get(local),
    { op: "object.as", type: 2 },
    { op: "record.get", type: 2, field: 1 },
    n(i),
    { op: "i32.add" },
    { op: "sequence.get_unsigned", type: 0 },
  ];
  m.functions.push(
    {
      name: "strict",
      typeIdx: 5,
      exported: false,
      locals: [],
      body: [
        get(0),
        { op: "object.is", type: 4 },
        {
          op: "if",
          blockType: { kind: "val", type: string },
          then: [get(0), { op: "object.as", type: 4 }, { op: "record.get", type: 4, field: 1 }],
          else: [get(0), { op: "object.as", type: 1 }],
        },
        get(1),
        { op: "object.as", type: 1 },
        { op: "call", funcIdx: 1 },
      ],
    },
    {
      name: "equalStrings",
      typeIdx: 6,
      exported: false,
      locals: [],
      body: [
        ...unit(0, 0),
        ...unit(1, 0),
        { op: "i32.eq" },
        ...unit(0, 1),
        ...unit(1, 1),
        { op: "i32.eq" },
        { op: "i32.and" },
      ],
    },
    {
      name: "predicate",
      typeIdx: 7,
      exported: false,
      locals: [],
      body: [
        ...prefix,
        read(1),
        n(1),
        { op: "i32.add" },
        { op: "global.set", index: 1 },
        get(2),
        { op: "if", blockType: { kind: "val", type: I32 }, then: check, else: [n(17)] },
      ],
    },
    {
      name: "run",
      typeIdx: 8,
      exported: true,
      locals: [],
      body: [
        get(1),
        n(2),
        { op: "i32.eq" },
        {
          op: "if",
          blockType: { kind: "val", type: any },
          then: [n(2), read(0), read(2), { op: "record.new", type: 4 }],
          // The slice starts at one, both code units must match exactly.
          else: [
            n(2),
            n(1),
            n(0),
            n(0xd800),
            n(0x3c0),
            get(1),
            { op: "i32.add" },
            { op: "sequence.new_fixed", type: 0, length: 3 },
            { op: "record.new", type: 2 },
          ],
        },
        read(0),
        get(0),
        { op: "call", funcIdx: 2 },
      ],
    },
  );
  m.exports.push(
    { name: "run", desc: { kind: "func", index: 3 } },
    { name: "effects", desc: { kind: "global", index: 1 } },
  );
  return m;
}

it.each(["ref", "ref_null"] as const)("retains effects and the rope fallback for a %s backing", (kind) => {
  const mod = fixture();
  for (const index of [2, 3]) {
    const shape = mod.types[index];
    if (shape?.kind !== "struct") throw new Error("expected flat string shape");
    const data = shape.fields[2]!;
    shape.fields[2] = { ...data, type: { kind, typeIdx: 0 } };
  }
  const after = onColumns(specialize, mod);
  expect(after.functions).toHaveLength(5);
  expect(mod.functions[3]!.body.at(-1)).toEqual({ op: "call", funcIdx: 2 });
  expect(after.functions[3]!.body.at(-1)).toEqual({ op: "call", funcIdx: 4 });
  const reads: NeutralInstr[] = [];
  walkInstructions(after.functions[4]!.body, (op) => {
    if (op.op === "sequence.get_unsigned") reads.push(op);
  });
  expect(reads).toHaveLength(2);
  for (const program of [mod, after]) {
    const e = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(program)))).exports;
    const run = e.run as (guard: number, change: number) => number;
    expect([run(1, 0), run(1, 1), run(1, 2), run(0, 0)]).toEqual([1, 0, 1, 17]);
    expect((e.effects as WebAssembly.Global).value).toBe(4);
  }
});

it("requires the exact native data array type and tracks nullable inputs when excluding literals", () => {
  expect(literalExclusions(fixture(), 0)?.([0])?.words).toEqual([[0xd800, 0x03c0]]);
  for (const type of [nullable(0), any]) {
    const mod = fixture();
    const native = mod.types[2];
    if (native?.kind !== "struct") throw new Error("expected flat input fixture");
    native.fields[2] = { ...native.fields[2]!, type };
    if (type === any) {
      expect(literalExclusions(mod, 0)).toBeUndefined();
      expect(declines(specialize, mod)).toBe(true);
    } else expect(literalExclusions(mod, 0)?.([0])?.nullable).toBe(true);
  }
});

it("calls the original comparison once when a matching-length flat string has no backing", () => {
  const mod = fixture();
  const native = mod.types[2];
  const input = mod.functions[3]!.body[3];
  if (native?.kind !== "struct" || input?.op !== "if") throw new Error("expected flat input fixture");
  native.fields[2] = { ...native.fields[2]!, type: nullable(0) };
  input.then = [n(2), n(0), { op: "object.null", type: 0 }, { op: "record.new", type: 2 }];

  // Widening permits a missing array in Wasm. Give the reference helper a
  // defined result for this synthetic case and count calls on that edge.
  const calls = mod.globals.length;
  mod.globals.push({ name: "missing", type: I32, mutable: true, init: [n(0)] });
  mod.exports.push({ name: "missing", desc: { kind: "global", index: calls } });
  mod.functions[0]!.body.unshift(
    get(0),
    { op: "object.as", type: 2 },
    { op: "record.get", type: 2, field: 2 },
    { op: "object.is_null" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [read(calls), n(1), { op: "i32.add" }, { op: "global.set", index: calls }, n(0), { op: "return" }],
    },
  );
  const after = onColumns(specialize, mod);
  expect(after.functions[3]!.body.at(-1)).toEqual({ op: "call", funcIdx: 4 });
  for (const program of [mod, after]) {
    const e = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(program)))).exports;
    const run = e.run as (guard: number, change: number) => number;
    expect([run(1, 0), run(0, 2), run(1, 2)]).toEqual([1, 17, 0]);
    expect((e.missing as WebAssembly.Global).value).toBe(1);
    expect((e.effects as WebAssembly.Global).value).toBe(3);
  }
});

it("declines mutable literals, reassignments and oversized constants", () => {
  for (const mod of [
    fixture("a", true),
    fixture("a", false, [get(0), { op: "local.tee", index: 1 }, { op: "drop" }]),
    fixture("a", false, [
      get(2),
      { op: "if", blockType: { kind: "empty" }, then: [get(0), { op: "local.set", index: 1 }] },
    ]),
    fixture("123456789"),
  ])
    expect(declines(specialize, mod)).toBe(true);
});

it("keeps loop metadata and shared comparisons out of the private variants", () => {
  const marked = fixture();
  marked.functions[2]!.runsLoopPasses = true;
  const shared = fixture();
  const arm = shared.functions[2]!.body.at(-1);
  if (arm?.op !== "if") throw new Error("missing predicate");
  arm.else = arm.then;
  for (const program of [marked, shared]) expect(declines(specialize, program)).toBe(true);
});
