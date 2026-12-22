// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { lowerToLinearMemory } from "../src/backend/linear/module-lowering.js";
import {
  fillNativeStringEqualityResources,
  reserveNativeStringEqualityResources,
} from "../src/backend/wasmgc/resources/native-string-equality.js";
import {
  fillNativeStringFlattenResources,
  reserveNativeStringFlattenResources,
} from "../src/backend/wasmgc/resources/native-string-flatten.js";
import {
  fillNativeStringLiteralResources,
  nativeStringLiteralInstrs,
  reserveNativeStringLiteralResources,
} from "../src/backend/wasmgc/resources/native-string-literals.js";
import { widenNonDefaultableTypes } from "../src/compiler/output.js";
import { emitBinary } from "../src/emit/binary.js";
import { createEmptyModule, type WasmModule } from "../src/ir/types.js";
import { stringRecordRoles } from "../src/runtime/wasmgc/values/string-layouts.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import type { Instr, ValType } from "../src/wasm/model/instructions.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";

const BACKENDS = ["wasmgc", "linear"] as const;
type Backend = (typeof BACKENDS)[number];
type Exports = Record<string, (...args: number[]) => number | bigint>;
const I32: ValType = { kind: "i32" };
const EMPTY = { kind: "empty" } as const;

const instantiate = (binary: Uint8Array): Exports =>
  new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource)).exports as Exports;

async function compileFor(backend: Backend, source: string) {
  const options = {
    backend,
    target: backend === "linear" ? "linear" : "standalone",
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  } as const;
  return compile(source, options, undefined, "refuse");
}

describe("#8381 one source on both backends", () => {
  it.each<[string, string, number[], number[]]>([
    ["length", `const s = "abcd"; return s.length + n;`, [3], [7]],
    ["equality", `const s = n > 1 ? "abc" : "abd"; return s === "abc" ? 1 : 0;`, [0, 3], [0, 1]],
    ["inequality", `const s = n > 1 ? "abc" : "ab"; return s !== "abc" ? s.length : 9;`, [0, 3], [2, 9]],
    [
      "a string result",
      `const s = pick(n); return s === "über" ? s.length : s === "" ? -1 : -2;`,
      [0, 1, 3],
      [-1, -2, 4],
    ],
    [
      "a switch",
      `const s = n > 1 ? "a" : "c"; switch (s) { case "a": return 1; case "c": return 2; default: return 3; }`,
      [0, 3],
      [2, 1],
    ],
    [
      "a condition",
      `const s = n > 1 ? "a" : ""; const t = s || "zzz"; return s ? t.length : t.length + 10;`,
      [0, 3],
      [13, 1],
    ],
    ["no string", `let s = 0; for (let i = 0; i < n; i++) s += i * i; return s;`, [4], [14]],
  ])("%s", async (_name, body, inputs, expected) => {
    const pick = body.includes("pick")
      ? `function pick(n: number): string { return n > 1 ? "über" : n > 0 ? "x" : ""; }`
      : "";
    for (const backend of BACKENDS) {
      const result = await compileFor(backend, `${pick} export function f(n: number): number { ${body} }`);
      expect(result.errors.map((error) => error.message)).toEqual([]);
      const { f } = instantiate(result.binary);
      expect(
        inputs.map((n) => f!(n)),
        backend,
      ).toEqual(expected);
    }
  });

  it.each([
    ["concatenation", `const s = n > 1 ? "x" : "y"; return (s + "abc").length;`, /string\.concat/],
    ["charCodeAt", `return "abc".charCodeAt(n);`, /charCodeAt/],
    ["an object", `const o = { x: n }; return o.x;`, /\.x/],
    ["an array", `const a = [n]; return a[0];`, /array literal/],
  ])("linear refuses %s", async (_name, body, reason) => {
    const result = await compileFor("linear", `export function f(n: number): number { ${body} }`);
    expect(result.success).toBe(false);
    expect(result.errors.map((error) => error.message).join("\n")).toMatch(reason);
  });
});

/** The exports of the program `build` writes into a ledger, for the backend that lowers it. */
function run(backend: Backend, build: (tx: PhysicalModuleReservations, module: WasmModule) => void): Exports {
  const module = createEmptyModule();
  const tx = new PhysicalModuleReservations(module, backend === "linear" ? "neutral" : "gc");
  build(tx, module);
  tx.seal();
  if (backend === "wasmgc") widenNonDefaultableTypes(module);
  const lowered = backend === "linear" ? lowerToLinearMemory(module) : module;
  if (backend === "linear") lowered.exports.push({ name: "memory", desc: { kind: "memory", index: 0 } });
  return instantiate(emitBinary(lowered));
}
/** What a call answers, or that it traps. */
function outcome(call: () => number | bigint): number | bigint | "trap" {
  try {
    return call();
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) return "trap";
    throw error;
  }
}

/** `ropes(left, right)`: whether "ab" repeated left + 1 times, hung to the left, equals one hung to the right. */
function buildRopes(tx: PhysicalModuleReservations, module: WasmModule): void {
  const literals = reserveNativeStringLiteralResources(tx, {
    key: "strings",
    utf8Storage: false,
    literals: [
      { value: "", encoding: "wtf16" },
      { value: "ab", encoding: "wtf16" },
    ],
  });
  const flatten = reserveNativeStringFlattenResources(tx, "flatten", literals);
  const equality = reserveNativeStringEqualityResources(tx, "equality", flatten, false);
  const { layout } = literals;
  const string: ValType = { kind: "ref", typeIdx: layout.anyStrTypeIdx };
  const ropes = tx.reserveFunction("ropes", "ropes", { params: [I32, I32], results: [I32] });
  const literal = tx.reserveFunction("literal", "literal", { params: [], results: [string] });
  tx.freezeReservations();
  tx.defineExport("export:ropes", "ropes", ropes);
  tx.defineExport("export:literal", "literal", literal);
  fillNativeStringLiteralResources(tx, literals);
  fillNativeStringFlattenResources(tx, flatten);
  fillNativeStringEqualityResources(tx, equality);

  const ab = nativeStringLiteralInstrs(tx, literals, "ab");
  const grow = (count: number, rope: number, parts: Instr[]): (Instr | NeutralInstr)[] => [
    ...ab,
    { op: "local.set", index: rope },
    {
      op: "block",
      blockType: EMPTY,
      body: [
        {
          op: "loop",
          blockType: EMPTY,
          body: [
            { op: "local.get", index: count },
            { op: "i32.eqz" },
            { op: "br_if", depth: 1 },
            { op: "local.get", index: count },
            { op: "i32.const", value: 1 },
            { op: "i32.sub" },
            { op: "local.set", index: count },
            { op: "local.get", index: rope },
            { op: "record.get", type: layout.anyStrTypeIdx, field: 0 },
            { op: "i32.const", value: 2 },
            { op: "i32.add" },
            ...(parts as NeutralInstr[]),
            { op: "record.new", type: layout.consStrTypeIdx },
            { op: "local.set", index: rope },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
  ];
  const [left, right] = [2, 3];
  tx.fillFunction(ropes, {
    locals: [left, right].map((index) => ({ name: `rope${index}`, type: string })),
    body: [
      ...grow(0, left, [{ op: "local.get", index: left }, ...ab]),
      ...grow(1, right, [...ab, { op: "local.get", index: right }]),
      { op: "local.get", index: left },
      { op: "local.get", index: right },
      { op: "call", funcIdx: equality.equals.handle },
    ] as Instr[],
  });
  tx.fillFunction(literal, { locals: [], body: ab });
  module.recordRoles = stringRecordRoles(layout);
}

describe("#8381 the string runtime on both backends", () => {
  it.each(BACKENDS)("flattens ropes deeper than the first worklist: %s", (backend) => {
    const { ropes } = run(backend, buildRopes);
    expect([ropes!(0, 0), ropes!(1, 1), ropes!(40, 40), ropes!(40, 39), ropes!(2, 41)]).toEqual([1, 1, 1, 0, 0]);
  });

  it("lays a literal out as a wide JSString that is a slice of its parent", () => {
    const { literal, memory } = run("linear", buildRopes);
    const view = new DataView((memory as unknown as WebAssembly.Memory).buffer);
    const read = (address: number): number => view.getInt32(address, true);
    const value = literal!() as bigint;
    const address = Number(value & 0xffffffffn);
    expect(value >> 32n, "JS_TAG_STRING").toBe(-7n);
    expect(read(address) >>> 0, "len:31, is_wide_char:1").toBe(0x80000002);
    expect(read(address + 4), "JS_STRING_SLICE").toBe(1 << 28);
    const parent = read(address + 16);
    expect(read(address + 20), "slice start").toBe(0);
    expect(read(parent) >>> 0).toBe(0x80000002);
    expect([view.getUint16(parent + 16, true), view.getUint16(parent + 18, true)]).toEqual([97, 98]);
  });
});

/** A program of its own types, with one exported function `[i32] -> [i32]` per body. */
function runBodies(backend: Backend, bodies: (types: Types) => Record<string, NeutralInstr[]>): Exports {
  return run(backend, (tx) => {
    const x = { name: "x", type: I32, mutable: true };
    const base = tx.reserveType("base", { kind: "struct", name: "base", superTypeIdx: -1, fields: [x] });
    const sub = (name: string, type: ValType) =>
      tx.reserveType(name, {
        kind: "struct",
        name,
        superTypeIdx: base.typeIndex,
        fields: [x, { name: "own", type, mutable: true }],
      }).typeIndex;
    const types: Types = {
      base: base.typeIndex,
      left: sub("left", { kind: "f64" }),
      right: sub("right", { kind: "ref_null", typeIdx: base.typeIndex }),
      shorts: tx.reserveType("shorts", { kind: "array", name: "shorts", element: { kind: "i16" }, mutable: true })
        .typeIndex,
      values: tx.reserveType("values", { kind: "array", name: "values", element: { kind: "anyref" }, mutable: true })
        .typeIndex,
    };
    const functions = Object.entries(bodies(types)).map(([name, body]) => ({
      name,
      body,
      reserved: tx.reserveFunction(name, name, { params: [I32], results: [I32] }),
    }));
    tx.freezeReservations();
    for (const { name, body, reserved } of functions) {
      tx.defineExport(`export:${name}`, name, reserved);
      tx.fillFunction(reserved, { locals: [], body });
    }
  });
}
type Types = Record<"base" | "left" | "right" | "shorts" | "values", number>;
const constant = (value: number): NeutralInstr => ({ op: "i32.const", value });
const INPUT: NeutralInstr = { op: "local.get", index: 0 };

describe("#8381 object operations answer and trap alike", () => {
  const programs = ({ base, left, right, shorts, values }: Types): Record<string, NeutralInstr[]> => {
    const newLeft: NeutralInstr[] = [INPUT, { op: "f64.const", value: 1.5 }, { op: "record.new", type: left }];
    const newRight: NeutralInstr[] = [INPUT, { op: "object.null", type: base }, { op: "record.new", type: right }];
    const threeShorts: NeutralInstr[] = [
      constant(70_000),
      constant(-1),
      constant(7),
      { op: "sequence.new_fixed", type: shorts, length: 3 },
    ];
    const choose = (then: NeutralInstr[], otherwise: NeutralInstr[]): NeutralInstr[] => [
      INPUT,
      { op: "if", blockType: { kind: "val", type: { kind: "anyref" } }, then, else: otherwise },
    ];
    return {
      inherited: [...newLeft, { op: "record.get", type: base, field: 0 }],
      wrongCast: [
        ...choose(newLeft, newRight),
        { op: "object.as", type: left },
        { op: "record.get", type: left, field: 0 },
      ],
      castsNull: [
        ...choose(newLeft, [{ op: "object.null" }]),
        { op: "object.as", type: base },
        { op: "record.get", type: base, field: 0 },
      ],
      isLeft: [...choose(newLeft, newRight), { op: "object.is", type: left }],
      isBase: [...choose(newRight, [{ op: "object.null" }]), { op: "object.is", type: base }],
      readsNull: [...newRight, { op: "record.get", type: right, field: 1 }, { op: "record.get", type: base, field: 0 }],
      element: [...threeShorts, INPUT, { op: "sequence.get_unsigned", type: shorts }],
      length: [INPUT, { op: "sequence.new_default", type: values }, { op: "sequence.length" }],
      defaultIsNull: [
        constant(3),
        { op: "sequence.new_default", type: values },
        INPUT,
        { op: "sequence.get", type: values },
        { op: "object.is_null" },
      ],
      copy: [
        constant(4),
        { op: "sequence.new_default", type: shorts },
        INPUT,
        ...threeShorts,
        constant(1),
        constant(2),
        { op: "sequence.copy", to: shorts, from: shorts },
        constant(1),
      ],
    };
  };
  const inputs = [0, 1, 2, 3, -1];

  it("on every operation", () => {
    const [gc, linear] = BACKENDS.map((backend) => {
      const exports = runBodies(backend, programs);
      const names = Object.keys(exports).filter((name) => name !== "memory");
      return Object.fromEntries(names.map((name) => [name, inputs.map((n) => outcome(() => exports[name]!(n)))]));
    });
    expect(linear).toEqual(gc);
    expect(gc).toMatchObject({
      inherited: [0, 1, 2, 3, -1],
      wrongCast: ["trap", 1, 2, 3, -1],
      castsNull: ["trap", 1, 2, 3, -1],
      isLeft: [0, 1, 1, 1, 1],
      isBase: [0, 1, 1, 1, 1],
      readsNull: Array(5).fill("trap"),
      element: [4464, 65535, 7, "trap", "trap"],
      length: [0, 1, 2, 3, "trap"],
      defaultIsNull: [1, 1, 1, "trap", "trap"],
      copy: [1, 1, 1, "trap", "trap"],
    });
  });
});

describe("#8381 the neutral ledger", () => {
  const fill = (body: Instr[] | NeutralInstr[]) => {
    const tx = new PhysicalModuleReservations(createEmptyModule(), "neutral");
    const point = tx.reserveType("point", { kind: "struct", name: "point", fields: [] });
    const reader = tx.reserveFunction("reader", "reader", { params: [], results: [] });
    tx.freezeReservations();
    tx.fillFunction(reader, { locals: [], body });
    return { point, stored: reader.object.body };
  };

  it("keeps a neutral body as it was written", () => {
    const body: NeutralInstr[] = [{ op: "record.new", type: 0 }, { op: "drop" }];
    expect(fill(body).stored).toEqual(body);
  });

  it.each<[string, Instr[] | NeutralInstr[], RegExp]>([
    ["a GC instruction", [{ op: "struct.new", typeIdx: 0 }, { op: "drop" }], /reader: struct\.new is not a neutral/],
    ["a memory instruction", [{ op: "i32.const", value: 0 }, { op: "memory.grow" }, { op: "drop" }], /memory/],
    [
      "a nested one",
      [{ op: "block", blockType: EMPTY, body: [{ op: "ref.null", typeIdx: 0 }, { op: "drop" }] }],
      /ref\.null/,
    ],
    [
      "a field the type lacks",
      [
        { op: "record.new", type: 0 },
        { op: "record.get", type: 0, field: 0 },
      ],
      /field/,
    ],
    ["a type of another kind", [{ op: "sequence.new_fixed", type: 0, length: 0 }], /reader: sequence\.new_fixed/],
  ])("refuses %s", (_name, body, reason) => {
    expect(() => fill(body)).toThrow(reason);
  });
});
