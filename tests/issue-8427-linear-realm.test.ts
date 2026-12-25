// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import {
  buildAnyValueType,
  buildBoxBooleanType,
  buildBoxNumberType,
  buildUndefinedInitializer,
} from "../src/runtime/wasmgc/values/primitive-layouts.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { SMALL_INTEGER, type NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import type { ValType } from "../src/wasm/model/instructions.js";
import type { CompileOptions } from "../src/index.js";
import { laneOptions, observe, observeProgram } from "./helpers/backend-parity.js";
import {
  BACKENDS,
  type Backend,
  type Exports,
  I32,
  INPUT,
  constant,
  nullable,
  outcome,
  run,
} from "./helpers/neutral-programs.js";
import { provingPrograms } from "./helpers/prepared-proving-programs.js";

const F64: ValType = { kind: "f64" };
const DYNAMIC: ValType = { kind: "anyref" };
const HELD: NeutralInstr = { op: "local.get", index: 1 };

interface Types {
  readonly number: number;
  readonly boolean: number;
  readonly undefined: number;
  /** Globals: `undefined`, a number and a Boolean. */
  readonly constants: { readonly undefined: number; readonly number: number; readonly boolean: number };
}

/** One exported function `[i32] -> [result]` per body. Local 1 holds a dynamic value. */
function runValues(backend: Backend, bodies: (types: Types) => Record<string, NeutralInstr[]>, result = I32): Exports {
  return run(backend, (tx) => {
    const number = tx.reserveType("type:number", buildBoxNumberType()).typeIndex;
    const boolean = tx.reserveType("type:boolean", buildBoxBooleanType()).typeIndex;
    const any = tx.reserveType("type:undefined", buildAnyValueType()).typeIndex;
    const initializers: NeutralInstr[][] = [
      buildUndefinedInitializer(any),
      [
        { op: "f64.const", value: -2.5 },
        { op: "record.new", type: number },
      ],
      [constant(1), { op: "record.new", type: boolean }],
    ];
    const globals = initializers.map((_, index) => tx.reserveGlobal(`g${index}`, `g${index}`, DYNAMIC, false));
    const constants = { undefined: 0, number: 1, boolean: 2 };
    const functions = Object.entries(bodies({ number, boolean, undefined: any, constants })).map(([name, body]) => ({
      name,
      body,
      reserved: tx.reserveFunction(name, name, { params: [I32], results: [result] }),
    }));
    tx.freezeReservations();
    initializers.forEach((body, index) => tx.fillGlobal(globals[index]!, body));
    for (const { name, body, reserved } of functions) {
      tx.defineExport(`export:${name}`, name, reserved);
      tx.fillFunction(reserved, { locals: [{ name: "held", type: DYNAMIC }], body });
    }
  });
}

describe("#8427 values without an object", () => {
  const kinds = (type: Types, value: NeutralInstr[]): NeutralInstr[] => [
    ...value,
    { op: "local.set", index: 1 },
    ...[type.number, type.boolean, type.undefined, SMALL_INTEGER].flatMap((tested, index): NeutralInstr[] => [
      HELD,
      { op: "object.is", type: tested },
      constant(1 << index),
      { op: "i32.mul" },
      ...(index ? [{ op: "i32.add" } as const] : []),
    ]),
  ];
  const global = (index: number): NeutralInstr[] => [{ op: "global.get", index }];

  it.each(BACKENDS)("are told apart by type tests: %s", (backend) => {
    const exports = runValues(backend, (type) => ({
      number: kinds(type, [INPUT, { op: "f64.convert_i32_s" }, { op: "record.new", type: type.number }]),
      boolean: kinds(type, [INPUT, { op: "record.new", type: type.boolean }]),
      integer: kinds(type, [INPUT, { op: "integer.box" }]),
      none: kinds(type, [{ op: "object.null" }]),
      constantNumber: kinds(type, global(type.constants.number)),
      constantBoolean: kinds(type, global(type.constants.boolean)),
      constantUndefined: kinds(type, global(type.constants.undefined)),
    }));
    expect(
      Object.fromEntries(Object.entries(exports).map(([name, f]) => [name, f instanceof Function && f(1)])),
    ).toEqual(
      expect.objectContaining({
        number: 1,
        boolean: 2,
        integer: 8,
        none: 0,
        constantNumber: 1,
        constantBoolean: 2,
        constantUndefined: 4,
      }),
    );
  });

  it.each(BACKENDS)("give their field back, and trap where there is none: %s", (backend) => {
    const read = (type: number, value: NeutralInstr[]): NeutralInstr[] => [
      ...value,
      { op: "object.as", type },
      { op: "record.get", type, field: 0 },
    ];
    const number = runValues(
      backend,
      (type) => ({
        own: read(type.number, [INPUT, { op: "f64.convert_i32_s" }, { op: "record.new", type: type.number }]),
        constant: read(type.number, global(type.constants.number)),
        undefined: read(type.number, global(type.constants.undefined)),
        none: [
          { op: "object.null", type: type.number },
          { op: "record.get", type: type.number, field: 0 },
        ],
      }),
      F64,
    );
    expect([number.own!(-7), number.constant!(0)]).toEqual([-7, -2.5]);
    expect(outcome(() => number.undefined!(0))).toBe("trap");
    expect(outcome(() => number.none!(0))).toBe("trap");
    const boolean = runValues(backend, (type) => ({
      constant: read(type.boolean, global(type.constants.boolean)),
      tag: read(type.undefined, global(type.constants.undefined)),
      number: read(type.boolean, global(type.constants.number)),
    }));
    expect([boolean.constant!(0), boolean.tag!(0)]).toEqual([1, 1]);
    expect(outcome(() => boolean.number!(0))).toBe("trap");
  });

  // High words of a NaN: quiet and signaling, of both signs, with the payload of every tag and of none.
  const HIGH = [0x7ff80000, 0x7ff00000, 0xfff80000, 0xfff00000].flatMap((nan) =>
    Array.from({ length: 24 }, (_, payload) => nan + payload),
  );
  it.each(BACKENDS)("stay numbers for every NaN a program can make from bits: %s", (backend) => {
    for (const change of [
      [],
      [{ op: "f64.neg" }],
      [{ op: "f64.const", value: 1 }, { op: "f64.add" }],
    ] as NeutralInstr[][]) {
      const { f } = runValues(backend, (type) => ({
        f: kinds(type, [
          INPUT,
          { op: "i64.extend_i32_u" },
          { op: "i64.const", value: 32n },
          { op: "i64.shl" },
          { op: "i64.const", value: 5n },
          { op: "i64.or" },
          { op: "f64.reinterpret_i64" },
          ...change,
          { op: "record.new", type: type.number },
        ]),
      }));
      expect(HIGH.filter((high) => f!(high) !== 1)).toEqual([]);
    }
  });

  // The payload of an f32 NaN lands three bits higher in the high word of the f64.
  const NARROW = [0x7fc00000, 0x7f800000, 0xffc00000, 0xff800000].flatMap((nan) =>
    Array.from({ length: 24 }, (_, payload) => nan + payload * 8 + 1),
  );
  it.each(BACKENDS)("stay numbers for every NaN widened from 32 bits: %s", (backend) => {
    const { f } = runValues(backend, (type) => ({
      f: kinds(type, [
        INPUT,
        { op: "f32.reinterpret_i32" },
        { op: "f64.promote_f32" },
        { op: "record.new", type: type.number },
      ]),
    }));
    expect(NARROW.filter((bits) => f!(bits) !== 1)).toEqual([]);
  });
});

describe("#8427 a reference declared without null", () => {
  it("takes no value that may be null", () => {
    const program = () =>
      run("linear", (tx) => {
        // Output lets every other reference be null.
        const held = { name: "held", type: { kind: "ref_extern" }, mutable: false } as const;
        const outer = tx.reserveType("outer", { kind: "struct", name: "Outer", fields: [held] }).typeIndex;
        const f = tx.reserveFunction("f", "f", { params: [], results: [I32] });
        tx.freezeReservations();
        tx.defineExport("export:f", "f", f);
        tx.fillFunction(f, {
          locals: [{ name: "unset", type: { kind: "externref" } }],
          body: [{ op: "local.get", index: 0 }, { op: "record.new", type: outer }, { op: "object.is_null" }],
        });
      });
    expect(program).toThrow("may be null");
  });
});

/** The forms of the types a module declares, up to the first that is no function type. */
function typeForms(binary: Uint8Array): string[] {
  let at = 8;
  const integer = (): number => {
    const byte = binary[at++]!;
    return byte < 0x80 ? byte : byte - 0x80 + 0x80 * integer();
  };
  expect(integer(), "the type section comes first").toBe(1);
  integer();
  const forms: string[] = [];
  for (let left = integer(); left > 0; left--) {
    const form = integer();
    if (form !== 0x60) return [...forms, `0x${form.toString(16)}`];
    forms.push("func");
    // Every parameter and result of a linear module is one byte: a number type.
    for (const _ of ["parameters", "results"]) {
      const count = integer();
      at += count;
    }
  }
  return forms;
}

describe("#8427 source programs on both backends", () => {
  const strict = { wholeProgram: { kind: "prepared-program-required", version: 1 } as const };
  const build = async (source: string, backend: Backend, options: CompileOptions = {}): Promise<Uint8Array> => {
    const lane = { ...options, ...laneOptions(backend), optimize: false, ...strict };
    const result = await compile(source, lane, undefined, "refuse");
    expect(result.errors, `${backend}: ${source}`).toEqual([]);
    return result.binary;
  };

  it.each([
    ["an object", "export function f(n: number): number { const o = { a: n, b: 2 }; return o.a + o.b; }", "f(1): 3"],
    [
      "an exception with a message",
      `export function f(n: number): number {
        try { if (n > 1) throw new Error("x" + n); return n; } catch (e: any) { return e.message.length; }
      }`,
      "f(2.5): 4",
    ],
  ])("%s", async (_name, source, expected) => {
    const observed = await Promise.all(BACKENDS.map(async (backend) => observe(await build(source, backend))));
    expect(observed[1]).toEqual(observed[0]);
    expect(observed[0]).toContain(expected);
  });

  it("keeps a NaN of the host a number", async () => {
    const source =
      "export function f(n: number): number { const o: any = { a: n }; return typeof o.a === 'number' ? 1 : 0; }";
    const observed = await Promise.all(BACKENDS.map(async (backend) => observe(await build(source, backend))));
    expect(observed[1]).toEqual(observed[0]);
    expect(observed[0]).toContain("f(NaN): 1");
  });

  // What the front door does to a JavaScript Script does not depend on the backend.
  const SCRIPT: CompileOptions = {
    allowJs: true,
    fileName: "input.js",
    scriptGoal: true,
    inferModuleStrictArguments: false,
  };
  it.each([
    ["a direct eval of fixed text", 'var r = eval("1+1"); if (r !== 2) throw 1;'],
    ["an eval that declares", 'eval("var q = 5;"); if (q !== 5) throw 1;'],
    ["an indirect eval", 'var r = (0, eval)("2*3"); if (r !== 6) throw 1;'],
    ["an HTML-like comment", "var a = 1; <!-- comment\nif (a !== 1) throw 1;"],
    ["a dead binding it could not compile", 'var dead = function () { return new.target ? import("x") : 0; };'],
    [
      "private names of a class (#8385, #8458)",
      `class A { #x = 1; #m() { return this.#x + 1; } get() { return this.#m(); } static has(o) { return #x in o; } }
var a = new A(); if (a.get() !== 2) throw 1; if (!A.has(a) || A.has({})) throw 2;`,
    ],
    ["a dead async binding", "var dead = async function () { for await (var x of y) {} };"],
  ])("runs a Script with %s", async (_name, source) => {
    const options = { ...SCRIPT, skipSemanticDiagnostics: true };
    for (const backend of BACKENDS) expect(observe(await build(source, backend, options))[0]).toBe("start: nothing");
  });

  it("holds no GC type in the linear module", async () => {
    const binary = await build("export function f(n: number): number { return { a: n }.a; }", "linear");
    expect(new Set(typeForms(binary))).toEqual(new Set(["func"]));
  });

  // scripts/prepared-backend-parity.mts compares all of them.
  const sample = provingPrograms.filter((_, row) => row % 40 === 7);
  it.each(sample.map((program) => [program.files[program.entryFile]!.slice(0, 60), program] as const))(
    "behaves the same: %s",
    async (_name, program) => {
      expect(await observeProgram(program, "linear")).toEqual(await observeProgram(program, "wasmgc"));
    },
  );
});
