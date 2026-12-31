// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { emitBinary } from "../src/emit/binary.js";
import { askExactTypes } from "../src/emit/exact-type-tests.js";
import { GC, SECTION } from "../src/emit/opcodes.js";
import { createEmptyModule, type Instr, type StructTypeDef, type ValType } from "../src/ir/types.js";
import { requestedOptimization } from "../src/optimize.js";
import { codeImmediates, Reader } from "../src/wasm/code-immediates.js";
import { runWasiCommand } from "./helpers/wasi-command.js";

const i32 = { kind: "i32" } as const;
const field = { name: "value", type: i32, mutable: true };
const n = (value: number): Instr => ({ op: "i32.const", value });
/** `leaf` and `open` have the fields of `base`: only their names tell them apart. */
const TYPES = ["base", "leaf", "sibling", "open", "unrelated"] as const;
const ASKED = ["base", "leaf", "open"] as const;
const NULL = TYPES.length;

/**
 * `is_T(kind)` tests an object of each type, or null, for `T`. `as_T(kind)` casts it and reads its field.
 * No two types are equal, as behind Binaryen.
 */
function fixture({ operand = "eqref", more = 0, handsOut = false } = {}) {
  const m = createEmptyModule();
  const reference = { kind: operand } as ValType;
  m.types.push(
    { kind: "struct", name: "base", fields: [field], superTypeIdx: -1 },
    { kind: "struct", name: "leaf", fields: [field], superTypeIdx: 0, final: true },
    { kind: "struct", name: "sibling", fields: [field, { ...field, name: "extra" }], superTypeIdx: 0 },
    { kind: "struct", name: "open", fields: [field], superTypeIdx: 0 },
    { kind: "struct", name: "unrelated", fields: [{ ...field, mutable: false }], superTypeIdx: -1 },
    { kind: "func", params: [i32], results: [i32] },
    { kind: "func", params: [i32], results: [reference] },
  );
  const made = [0, 1, 2, 3, 4];
  for (let count = 0; count < more; count++) {
    made.push(m.types.length);
    const fields = [field, ...Array.from({ length: count + 2 }, () => ({ ...field, name: "extra" }))];
    m.types.push({ kind: "struct", name: `more${count}`, fields, superTypeIdx: 0 });
  }
  // A global makes the object of `open`.
  m.globals.push({ name: "kept", type: reference, mutable: false, init: [n(13), { op: "struct.new", typeIdx: 3 }] });
  const kindIs = (kind: number, body: Instr[]): Instr[] => [
    { op: "local.get", index: 0 },
    n(kind),
    { op: "i32.eq" },
    { op: "if", blockType: { kind: "empty" }, then: [...body, { op: "return" }] },
  ];
  const makes = (typeIdx: number): Instr[] => {
    if (typeIdx === 3) return [{ op: "global.get", index: 0 }];
    const { fields } = m.types[typeIdx] as StructTypeDef;
    return [...fields.map((_, at) => n(at ? 99 : 10 + typeIdx)), { op: "struct.new", typeIdx }];
  };
  m.functions.push({
    name: "make",
    typeIdx: 6,
    locals: [],
    body: [
      ...made.flatMap((typeIdx, at) => kindIs(at < NULL ? at : at + 1, makes(typeIdx))),
      { op: operand === "eqref" ? "ref.null.eq" : "ref.null", typeIdx: 0 } as Instr,
    ],
  });
  const object: Instr[] = [
    { op: "local.get", index: 0 },
    { op: "call", funcIdx: 0 },
  ];
  for (const name of ASKED) {
    const typeIdx = TYPES.indexOf(name);
    const reads: Instr[] = [
      { op: "ref.cast", typeIdx },
      { op: "struct.get", typeIdx, fieldIdx: 0 },
    ];
    m.functions.push(
      { name: `is_${name}`, typeIdx: 5, locals: [], body: [...object, { op: "ref.test", typeIdx }] },
      { name: `as_${name}`, typeIdx: 5, locals: [], body: [...object, ...reads] },
    );
  }
  for (const [index, { name }] of m.functions.entries())
    if (index || handsOut) m.exports.push({ name, desc: { kind: "func", index } });
  return emitBinary(m);
}

/** How often the code tests for, or casts to, each type. */
function askedTypes(binary: Uint8Array): Map<number, number> {
  const r = new Reader(binary);
  r.skip(8);
  const asked = new Map<number, number>();
  while (r.pos < binary.length) {
    const id = r.byte();
    const payload = r.blob();
    if (id !== SECTION.code) continue;
    codeImmediates(
      payload,
      (start, opcode, sub) => {
        if (opcode !== GC.prefix || (sub !== GC.ref_test && sub !== GC.ref_cast)) return;
        const at = new Reader(payload);
        at.pos = start + 1;
        at.u32();
        const type = at.sleb();
        asked.set(type, (asked.get(type) ?? 0) + 1);
      },
      false,
    );
  }
  return asked;
}

function answers(binary: Uint8Array, kinds: number) {
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
  return ASKED.flatMap((name) =>
    Array.from({ length: kinds }, (_, kind) => {
      const ask = (what: string) => (exports[`${what}_${name}`] as (kind: number) => number)(kind);
      try {
        return `${name} ${kind}: ${ask("is")} ${ask("as")}`;
      } catch (error) {
        expect(error).toBeInstanceOf(WebAssembly.RuntimeError);
        return `${name} ${kind}: ${ask("is")} traps`;
      }
    }),
  );
}

describe("#9938 exact types first", () => {
  it("gives the same answers for each type, for null and for a failed cast", () => {
    const binary = fixture();
    const next = askExactTypes(binary);
    expect(next).not.toBe(binary);
    const expected = answers(binary, NULL + 1);
    expect(expected).toContain("leaf 0: 0 traps");
    expect(expected).toContain("open 3: 1 13");
    expect(expected).toContain("base 5: 0 traps");
    expect(answers(next, NULL + 1)).toEqual(expected);
  });

  it("asks for a type with subtypes only where a cast has failed", () => {
    const next = askedTypes(askExactTypes(fixture()));
    expect(askedTypes(fixture()).get(0)).toBe(2);
    expect(next.get(0)).toBe(1);
    // `open` has objects of one type only.
    expect(next.has(3)).toBe(false);
  });

  it("keeps the general test behind the first types of a wide family", () => {
    const binary = fixture({ more: 20 });
    const next = askExactTypes(binary);
    expect(askedTypes(next).get(0)).toBe(2);
    expect(answers(next, NULL + 21)).toEqual(answers(binary, NULL + 21));
  });

  it("takes a reference of any kind", () => {
    const binary = fixture({ operand: "anyref" });
    const next = askExactTypes(binary);
    expect(next).not.toBe(binary);
    expect(answers(next, NULL)).toEqual(answers(binary, NULL));
  });

  it("leaves a module alone that hands objects out", () => {
    const binary = fixture({ handsOut: true });
    expect(askExactTypes(binary)).toBe(binary);
  });

  it("leaves a module alone whose table is filled by expressions", () => {
    const binary = fixture();
    // One declared segment of `funcref` expressions: `ref.func 0`.
    const segment = Uint8Array.of(SECTION.element, 7, 1, 7, 0x70, 1, 0xd2, 0, 0x0b);
    const r = new Reader(binary);
    r.skip(8);
    while (binary[r.pos] !== SECTION.code) {
      r.byte();
      r.blob();
    }
    const more = new Uint8Array([...binary.subarray(0, r.pos), ...segment, ...binary.subarray(r.pos)]);
    expect(WebAssembly.validate(more)).toBe(true);
    expect(askExactTypes(more)).toBe(more);
  });

  it("is for a fast WASI build", () => {
    const isOn = (target: string, prefer?: "compact") =>
      requestedOptimization({ optimize: 3, target, prefer })?.exactTypeTests;
    expect([isOn("wasi"), isOn("wasi", "compact"), isOn("standalone"), isOn("linear")]).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });

  it("keeps the output of a program with classes, closures and collections", async () => {
    const source = `
      class Shape { area() { return 0; } }
      class Square extends Shape { constructor(a) { super(); this.a = a; } area() { return this.a * this.a; } }
      class Named extends Square { constructor(a, name) { super(a); this.name = name; } }
      const shapes = [new Shape(), new Square(3), new Named(4, "n"), { area: () => 5 }];
      let sum = 0;
      for (const shape of shapes) sum += shape.area();
      const counts = new Map();
      for (const word of "a b a c b a".split(" ")) counts.set(word, (counts.get(word) ?? 0) + 1);
      let failure = "";
      try { shapes[0].missing(); } catch (error) { failure = error.name; }
      console.log(sum, [...counts].join(";"), shapes[2] instanceof Square, shapes[3] instanceof Shape, failure);
    `;
    const { out } = await runWasiCommand(source, { compile: { optimize: 3, fileName: "a.js" } });
    expect(out.trim()).toBe("30 a,3;b,2;c,1 true false TypeError");
  });
});
