// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { createEmptyModule } from "../src/ir/types.js";
import type { Instr } from "../src/wasm/model/instructions.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { neutralToGc } from "../src/wasm/physical/neutral-to-gc.js";

const EMPTY = { kind: "empty" } as const;

describe("#8380 neutral operations on WasmGC", () => {
  it.each<[NeutralInstr, Instr]>([
    [
      { op: "record.new", type: 7 },
      { op: "struct.new", typeIdx: 7 },
    ],
    [
      { op: "record.get", type: 7, field: 2 },
      { op: "struct.get", typeIdx: 7, fieldIdx: 2 },
    ],
    [
      { op: "record.set", type: 7, field: 2 },
      { op: "struct.set", typeIdx: 7, fieldIdx: 2 },
    ],
    [
      { op: "sequence.new_default", type: 8 },
      { op: "array.new_default", typeIdx: 8 },
    ],
    [
      { op: "sequence.get", type: 8 },
      { op: "array.get", typeIdx: 8 },
    ],
    [
      { op: "sequence.get_unsigned", type: 8 },
      { op: "array.get_u", typeIdx: 8 },
    ],
    [
      { op: "sequence.set", type: 8 },
      { op: "array.set", typeIdx: 8 },
    ],
    [{ op: "sequence.length" }, { op: "array.len" }],
    [{ op: "object.same" }, { op: "ref.eq" }],
    [
      { op: "sequence.new_fixed", type: 8, length: 3 },
      { op: "array.new_fixed", typeIdx: 8, length: 3 },
    ],
    [
      { op: "sequence.copy", to: 8, from: 9 },
      { op: "array.copy", dstTypeIdx: 8, srcTypeIdx: 9 },
    ],
    [{ op: "object.null" }, { op: "ref.null", typeIdx: -18 }],
    [
      { op: "object.null", type: 7 },
      { op: "ref.null", typeIdx: 7 },
    ],
    [
      { op: "object.is", type: 7 },
      { op: "ref.test", typeIdx: 7 },
    ],
    [
      { op: "object.as", type: 7 },
      { op: "ref.cast", typeIdx: 7 },
    ],
    [{ op: "value.to_object" }, { op: "any.convert_extern" }],
    [{ op: "value.from_object" }, { op: "extern.convert_any" }],
  ])("resolves %o", (neutral, gc) => {
    expect(neutralToGc([neutral])).toEqual([gc]);
  });

  it("resolves operations in nested bodies and keeps the instructions around them", () => {
    const get: NeutralInstr = { op: "local.get", index: 0 };
    const resolved = neutralToGc([
      {
        op: "block",
        blockType: EMPTY,
        body: [{ op: "loop", blockType: EMPTY, body: [get, { op: "object.is_null" }] }],
      },
      { op: "if", blockType: EMPTY, then: [{ op: "return" }], else: [{ op: "object.non_null" }] },
    ]);
    expect(resolved).toEqual([
      { op: "block", blockType: EMPTY, body: [{ op: "loop", blockType: EMPTY, body: [get, { op: "ref.is_null" }] }] },
      { op: "if", blockType: EMPTY, then: [{ op: "return" }], else: [{ op: "ref.as_non_null" }] },
    ]);
  });

  it("returns a body without neutral operations as it is", () => {
    const body: Instr[] = [
      { op: "if", blockType: EMPTY, then: [{ op: "ref.null", typeIdx: 3 }, { op: "drop" }] },
      { op: "loop", blockType: EMPTY, body: [{ op: "br", depth: 0 }] },
    ];
    expect(neutralToGc(body)).toBe(body);
  });

  it("cannot be written with a WasmGC or a memory instruction", () => {
    const rejected = [
      '{ op: "struct.get", typeIdx: 0, fieldIdx: 0 }',
      '{ op: "ref.func", funcIdx: 0 }',
      '{ op: "i32.load", align: 2, offset: 0 }',
      '{ op: "memory.grow" }',
      '{ op: "block", blockType: { kind: "empty" }, body: [{ op: "array.len" }] }',
    ];
    const accepted = ['{ op: "i32.add" }', '{ op: "record.get", type: 0, field: 0 }'];
    const path = fileURLToPath(new URL("../src/wasm/model/probe.ts", import.meta.url));
    const lines = [...rejected, ...accepted].map((text, index) => `export const p${index}: NeutralInstr = ${text};`);
    const text = ['import type { NeutralInstr } from "./neutral-instructions.js";', ...lines].join("\n");
    const options: ts.CompilerOptions = {
      strict: true,
      noEmit: true,
      types: [],
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
    };
    const host = ts.createCompilerHost(options);
    const { getSourceFile, fileExists } = host;
    host.fileExists = (name) => name === path || fileExists(name);
    host.getSourceFile = (name, target) =>
      name === path ? ts.createSourceFile(name, text, target) : getSourceFile(name, target);
    const program = ts.createProgram([path], options, host);
    const probe = program.getSourceFile(path)!;
    const failing = program
      .getSemanticDiagnostics(probe)
      .map(({ start }) => probe.getLineAndCharacterOfPosition(start!).line);
    expect([...new Set(failing)]).toEqual(rejected.map((_, index) => index + 1));
  });
});

describe("#8380 the ledger", () => {
  it("resolves a neutral body when it is filled and validates the result", () => {
    const module = createEmptyModule();
    const tx = new PhysicalModuleReservations(module);
    const point = tx.reserveType("point", {
      kind: "struct",
      name: "point",
      fields: [{ name: "x", type: { kind: "i32" }, mutable: false }],
    });
    const read = (field: number): NeutralInstr[] => [
      { op: "i32.const", value: 5 },
      { op: "record.new", type: point.typeIndex },
      { op: "record.get", type: point.typeIndex, field },
    ];
    const [good, bad] = ["good", "bad"].map((key) =>
      tx.reserveFunction(key, key, { params: [], results: [{ kind: "i32" }] }),
    );
    tx.freezeReservations();
    tx.fillFunction(good!, { locals: [], body: read(0) });
    expect(good!.object.body.map(({ op }) => op)).toEqual(["i32.const", "struct.new", "struct.get"]);
    expect(() => tx.fillFunction(bad!, { locals: [], body: read(1) })).toThrow(/field/);
  });

  it("resolves a neutral global initializer", () => {
    const tx = new PhysicalModuleReservations(createEmptyModule());
    const point = tx.reserveType("point", { kind: "struct", name: "point", fields: [] });
    const global = tx.reserveGlobal("none", "none", { kind: "ref_null", typeIdx: point.typeIndex }, true);
    tx.freezeReservations();
    tx.fillGlobal(global, [{ op: "object.null", type: point.typeIndex }]);
    expect(global.object.init).toEqual([{ op: "ref.null", typeIdx: point.typeIndex }]);
  });

  it("fails on a malformed body and cannot be filled further", () => {
    const tx = new PhysicalModuleReservations(createEmptyModule());
    const [first, second] = ["first", "second"].map((key) => tx.reserveFunction(key, key, { params: [], results: [] }));
    tx.freezeReservations();
    const malformed = [undefined] as unknown as NeutralInstr[];
    expect(() => tx.fillFunction(first!, { locals: [], body: malformed })).toThrow();
    expect(() => tx.fillFunction(second!, { locals: [], body: [] })).toThrow(/failed/);
  });
});
