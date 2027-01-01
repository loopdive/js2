// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { type Instr, SOURCE_POS } from "../src/wasm/model/instructions.js";
import type { LoweredInstr, NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { withoutScans } from "../src/wasm/physical/neutral-to-gc.js";
import { opNumber } from "../src/wasm/physical/operation-numbers.js";
import {
  type CodeForm,
  stepsInColumns,
  PackedCode,
  type PackedStorage,
  packModule,
  unpackModule,
} from "../src/wasm/physical/packed-code.js";
import { withEmptiedArray } from "../src/wasm/physical/started-module.js";
import { neutralModule } from "./helpers/neutral-programs.js";
import { toGcModule } from "../src/wasm/physical/packed-gc-form.js";

const I32_RESULT = { kind: "val", type: { kind: "i32" } } as const;

const at = (line: number) => ({ file: "a.js", line, column: 0 });
const packedOnce = (body: LoweredInstr[], form: CodeForm = "gc") => {
  const code = new PackedCode(true, form, 1);
  const list = code.pack(body);
  return { code, list, read: () => code.unpack(list, new Map()) };
};

describe("#10007 code in columns", () => {
  it("gives back every operand as it was", () => {
    const body: Instr[] = [
      { op: "i32.const", value: -5 },
      { op: "i32.const", value: 0xffffffff },
      { op: "i64.const", value: -(2n ** 63n) },
      { op: "f64.const", value: -0 },
      { op: "f64.const", value: 0.1 },
      { op: "f32.const", value: 0.1 },
      { op: "i32.load", align: 2, offset: 2 ** 31 },
      { op: "struct.get", typeIdx: 7, fieldIdx: 2 },
      { op: "br_table", targets: [0, 1], defaultDepth: 2 },
      { op: "block", blockType: { kind: "empty" }, body: [{ op: "nop" }] },
      { op: "return" },
    ];
    expect(packedOnce(body).read()).toEqual(body);
  });

  it("holds object operations as GC instructions", () => {
    expect(packedOnce([{ op: "record.get", type: 7, field: 2 }, { op: "object.null" }]).read()).toEqual([
      { op: "struct.get", typeIdx: 7, fieldIdx: 2 },
      { op: "ref.null", typeIdx: -18 },
    ]);
  });

  it("(#10030) keeps what a program knows about its operations until they are GC instructions", () => {
    const body: LoweredInstr[] = [
      { op: "record.new", type: 7, isTemporary: true },
      { op: "record.new", type: 7, sourceClosure: { target: 3 } },
      { op: "object.as", type: 7, nullable: true, proven: true },
      { op: "object.as", type: 7 },
      { op: "object.null" },
      { op: "sequence.get", type: 8, inBounds: true },
      { op: "sequence.get", type: 8, maskedIndex: true },
      { op: "call", funcIdx: 1, keptByArgument: true },
      { op: "call", funcIdx: 1, sharedMethodArity: 2 },
      { op: "local.set", index: 4, nativeInvocationResult: true },
      { op: "return", properTail: true },
    ];
    const { code, read } = packedOnce(body, "neutral");
    expect(read()).toEqual(body);
    code.toGcForm();
    expect(read()).toEqual([
      { op: "struct.new", typeIdx: 7 },
      { op: "struct.new", typeIdx: 7 },
      { op: "ref.cast_null", typeIdx: 7 },
      { op: "ref.cast", typeIdx: 7 },
      { op: "ref.null", typeIdx: -18 },
      { op: "array.get", typeIdx: 8 },
      { op: "array.get", typeIdx: 8 },
      { op: "call", funcIdx: 1 },
      { op: "call", funcIdx: 1 },
      { op: "local.set", index: 4 },
      { op: "return" },
    ]);
  });

  it("(#10030) writes out a rare arm at the end of another arm as a rewrite of the whole body does", () => {
    const constant = (value: number): LoweredInstr => ({ op: "i32.const", value });
    const rare = (then: LoweredInstr[], other: LoweredInstr[]): LoweredInstr[] => [
      { op: "local.get", index: 0 },
      { op: "if", blockType: I32_RESULT, then: then as Instr[], else: other as Instr[], rare: "then" },
    ];
    const nested = rare([constant(1)], [constant(2)]);
    const bodies = [rare(nested, [constant(3)]), rare([constant(3)], nested)];
    for (const inner of bodies) {
      const body: LoweredInstr[] = [{ op: "block", blockType: I32_RESULT, body: inner as Instr[] }];
      const code = new PackedCode(false, "neutral", 1);
      const { functions } = toGcModule({ code, functions: [{ list: code.pack(body) }] } as unknown as PackedStorage);
      const written = code.unpack(functions[0]!.list, new Map());
      expect(written).not.toEqual(body);
      expect(written).toEqual(withoutScans(body));
    }
  });

  it("holds a shared list once, and refuses one that contains itself", () => {
    const shared: Instr[] = [{ op: "nop" }];
    const arms: Instr = { op: "if", blockType: { kind: "empty" }, then: shared, else: shared };
    const { code, read } = packedOnce([arms]);
    expect(code.lists).toBe(2);
    const [back] = read();
    expect(back).toEqual(arms);
    expect(back!.op === "if" && back.then === back.else).toBe(true);

    const cyclic: Instr[] = [];
    cyclic.push({ op: "block", blockType: { kind: "empty" }, body: cyclic });
    expect(() => packedOnce(cyclic)).toThrow("cyclic instruction-array graph");
  });

  it("puts new rows, at the position of the old one, into a list that keeps its number", () => {
    const inner: Instr[] = [
      { op: "global.get", index: 1, [SOURCE_POS]: at(1) },
      { op: "drop", [SOURCE_POS]: at(2) },
    ];
    const { code, read } = packedOnce([{ op: "block", blockType: { kind: "empty" }, body: inner }]);
    const global = opNumber("global.get");
    for (let list = 0; list < code.lists; list++)
      code.replaceRows(list, (row) =>
        code.op[row] === global
          ? [
              { op: "global.get", index: 9 },
              { op: "call", funcIdx: 3 },
            ]
          : undefined,
      );
    const [block] = read();
    const body = block!.op === "block" ? block.body : [];
    expect(body.map(({ op }) => op)).toEqual(["global.get", "call", "drop"]);
    expect(body[0]).toMatchObject({ index: 9 });
    expect(body.map((instr) => instr[SOURCE_POS]?.line)).toEqual([1, 1, 2]);
  });

  it("(#10043) extends the start of a module only, also where another function has the same body", () => {
    const module = neutralModule();
    const body: NeutralInstr[] = [{ op: "nop" }];
    module.types.push({ kind: "func", params: [], results: [] });
    module.types.push({ kind: "array", name: "texts", element: { kind: "ref_null", typeIdx: 1 }, mutable: true });
    module.globals.push({
      name: "texts",
      type: { kind: "ref_null", typeIdx: 1 },
      mutable: true,
      init: [{ op: "object.null", type: 1 }],
    });
    for (const name of ["start", "other"])
      module.functions.push({ name, typeIdx: 0, locals: [], body, exported: false });
    module.startFuncIdx = 0;
    const { functions } = unpackModule(withEmptiedArray(packModule(module, false, "neutral"), { texts: "texts" }));
    expect(functions.map((fn) => fn.body.length)).toEqual([7, 1]);
  });

  it("(#10043) visits each list behind those nested in it", () => {
    const shared: Instr[] = [{ op: "nop" }];
    const { code, list } = packedOnce([
      { op: "block", blockType: { kind: "empty" }, body: shared },
      { op: "if", blockType: { kind: "empty" }, then: [{ op: "return" }], else: shared },
    ]);
    const firsts = [...code.innerFirst(list)].map((inner) => code.instruction(code.start(inner)).op);
    expect(firsts).toEqual(["nop", "return", "block"]);
  });

  it("(#10043) finds the function of a call that a row cannot hold", () => {
    const { code, list } = packedOnce(
      [{ op: "call", funcIdx: 3 }, { op: "call", funcIdx: 4, sharedMethodArity: 2 }, { op: "nop" }],
      "neutral",
    );
    const start = code.start(list);
    expect([0, 1, 2].map((at) => code.callee(start + at))).toEqual([3, 4, undefined]);
  });

  it("holds what two words cannot say once for all instructions that say the same", () => {
    const i32 = { kind: "i32" } as const;
    const nested = (line: number): Instr[] => [
      { op: "if", blockType: { kind: "val", type: i32 }, then: [{ op: "nop" }], else: [], rare: "then" },
      { op: "if", blockType: { kind: "val", type: i32 }, then: [], [SOURCE_POS]: at(line) },
      {
        op: "try_table",
        blockType: { kind: "empty" },
        catches: [{ kind: "catch", tagIdx: 1, depth: 2 }],
        body: [{ op: "br_table", targets: [line], defaultDepth: 0 }],
      },
    ];
    const body = [...nested(1), ...nested(2)];
    const { code, list, read } = packedOnce(body);
    expect(read()).toEqual(body);
    expect(read()[4]![SOURCE_POS]).toEqual(at(2));
    const parts = Array.from(body, (_, row) => code.kept(code.start(list) + row)!.instr);
    expect(parts.slice(3)).toEqual(parts.slice(0, 3));
    expect(parts.slice(3).every((part, row) => part === parts[row])).toBe(true);
    expect(new Set(parts).size).toBe(3);
  });

  it("keeps wrong operands apart, for the encoder to report", () => {
    const body: LoweredInstr[] = [NaN, Infinity, -Infinity].map((value) => ({ op: "i32.const", value }));
    body.push({ op: "call", funcIdx: 1n as unknown as number });
    expect(packedOnce(body).read()).toEqual(body);
  });

  it("copies nested code while the columns grow", () => {
    let body: Instr[] = [{ op: "nop" }];
    for (let depth = 0; depth < 40; depth++)
      body = [
        { op: "local.get", index: depth },
        { op: "if", blockType: { kind: "empty" }, then: body, else: [{ op: "br", depth }] },
      ];
    const { code, list, read } = packedOnce(body);
    const copy = code.copyOf(list);
    code.extend(copy, [], [{ op: "return" }]);
    expect(code.unpack(copy, new Map())).toEqual([...body, { op: "return" }]);
    expect(read()).toEqual(body);
  });

  it("answers for a row the same whether two words hold it or not", () => {
    const access: NeutralInstr[] = [
      { op: "record.get", type: 7, field: 2 },
      { op: "object.as", type: 5, nullable: true },
      { op: "object.as", type: 5 },
      { op: "call", funcIdx: 9, keptByArgument: true },
      { op: "call", funcIdx: 9, keptByArgument: true, sharedMethodArity: 2 },
    ];
    const { code, list } = packedOnce(access, "neutral");
    const rows = access.map((_, row) => code.start(list) + row);
    expect(rows.map((row) => code.name(row))).toEqual(access.map(({ op }) => op));
    expect(rows.map((row) => code.word(row, 0))).toEqual([7, 5, 5, 9, 9]);
    expect(code.word(rows[0]!, 1)).toBe(2);
    expect(rows.map((row) => code.isMarked(row, "nullable"))).toEqual([false, true, false, false, false]);
    expect(rows.map((row) => code.isMarked(row, "keptByArgument"))).toEqual([false, false, false, true, true]);
    expect(rows.map((row) => code.part(row) !== undefined)).toEqual([false, false, false, false, true]);
    expect(code.nestedIn(rows[0]!)).toHaveLength(0);
  });

  it("rewrites a list from its rows and new instructions, and rows keep their positions", () => {
    const { code, list, read } = packedOnce([
      { op: "local.get", index: 0, [SOURCE_POS]: at(1) },
      { op: "drop", [SOURCE_POS]: at(2) },
      { op: "block", blockType: { kind: "empty" }, body: [{ op: "nop" }], [SOURCE_POS]: at(3) },
    ]);
    const first = code.start(list);
    code.rewrite(list, [first + 2, { op: "i32.const", value: 1 }, first]);
    expect(read()).toEqual([
      { op: "block", blockType: { kind: "empty" }, body: [{ op: "nop" }], [SOURCE_POS]: at(3) },
      { op: "i32.const", value: 1 },
      { op: "local.get", index: 0, [SOURCE_POS]: at(1) },
    ]);
    expect([0, 1, 2].map((row) => code.position(code.start(list) + row)?.line)).toEqual([3, undefined, 1]);
  });

  it("adds a list from a row with other lists nested in it, and leaves the list of that row alone", () => {
    const block: LoweredInstr = { op: "block", blockType: { kind: "empty" }, body: [{ op: "nop" }] };
    const { code, list, read } = packedOnce([block]);
    const inner = code.add([{ op: "unreachable" }]);
    const added = code.add([{ of: code.start(list), nested: [inner] }, { op: "drop" }]);
    expect(code.unpack(added, new Map())).toEqual([{ ...block, body: [{ op: "unreachable" }] }, { op: "drop" }]);
    expect(read()).toEqual([block]);
  });

  it("drops the factory of an allocation in GC form", () => {
    const factory = { state: 0, initialize: 0, object: 0, record: 1, createWithPrototype: 0 };
    const code = new PackedCode(false, "neutral");
    const list = code.pack([{ op: "record.new", type: 1, factory }]);
    code.toGcForm();
    expect(code.part(code.start(list))).toBeUndefined();
    expect(code.unpack(list, new Map())).toEqual([{ op: "struct.new", typeIdx: 1 }]);
  });

  it("changes an operand of a row and of a kept row, and a part of all rows that have it", () => {
    const block: LoweredInstr = { op: "block", blockType: { kind: "val", type: { kind: "anyref" } }, body: [] };
    const code = new PackedCode(false, "neutral");
    const list = code.pack([{ op: "object.null" }, { op: "object.as", type: 4, nullable: true }, block]);
    const [first, second] = code.rowsOf(list);
    code.setWord(first!, 0, 2);
    code.setWord(second!, 0, 3);
    const changed = { kind: "val", type: { kind: "eqref" } } as const;
    code.changeParts((part) => (part.op === "block" ? { ...part, blockType: changed } : part));
    expect(code.unpack(list, new Map())).toEqual([
      { op: "object.null", type: 2 },
      { op: "object.as", type: 3, nullable: true },
      { ...block, blockType: changed },
    ]);
  });

  it("finds what a list holds at any depth", () => {
    const { code, list } = packedOnce([
      { op: "block", blockType: { kind: "empty" }, body: [{ op: "nop" }] },
      { op: "block", blockType: { kind: "empty" }, body: [{ op: "unreachable" }] },
    ]);
    const traps = code.holding((row) => code.name(row) === "unreachable");
    const [first, second] = [code.start(list), code.start(list) + 1].map((row) => code.nestedIn(row)[0]!);
    expect([list, first!, second!].map(traps)).toEqual([true, false, true]);
  });
});

it("gives back the objects of code that a step leaves alone, for the steps that still recognize them", () => {
  const mod = neutralModule();
  mod.types.push({ kind: "func", params: [], results: [] });
  const inner: NeutralInstr[] = [{ op: "i32.const", value: 1 }, { op: "drop" }];
  const loop: NeutralInstr = { op: "loop", blockType: { kind: "empty" }, body: inner };
  const other: NeutralInstr = { op: "block", blockType: { kind: "empty" }, body: [{ op: "nop" }] };
  const body = [loop, other];
  mod.functions.push({ name: "f", typeIdx: 0, locals: [], exported: false, body });
  expect(stepsInColumns(mod, (packed) => packed)).toBe(mod);
  expect(stepsInColumns(mod, (packed) => ({ ...packed })).functions[0]!.body).toBe(body);

  const changed = stepsInColumns(mod, (packed) => {
    const { code, functions } = packed;
    const [first, second] = code.rowsOf(functions[0]!.list);
    const list = code.add([first!, { of: second!, nested: [code.add([{ op: "unreachable" }])] }]);
    return { ...packed, functions: [{ ...functions[0]!, list }] };
  }).functions[0]!.body;
  expect(changed[0]).toBe(loop);
  expect(changed[1]).toEqual({ ...other, body: [{ op: "unreachable" }] });
  expect(body[1]).toBe(other);
});

it("does not give back the object of a row that a step changes in place", () => {
  const code = new PackedCode(true, "neutral", 16, true);
  const list = code.pack([{ op: "local.get", index: 1 }]);
  code.setWord(code.start(list), 0, 7);
  expect(code.unpack(list, new Map())).toEqual([{ op: "local.get", index: 7 }]);
});
