// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { simplifyCommandFunctions } from "../src/compiler/command-functions.js";
import type { NeutralProgram } from "../src/compiler/library-bodies.js";
import { emitBinary } from "../src/emit/binary.js";
import { createEmptyModule } from "../src/ir/types.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { STABLE_FUNC_BASE } from "../src/wasm/physical/function-handles.js";
import { neutralProgram } from "../src/wasm/physical/neutral-program.js";
import { gcProgram } from "../src/wasm/physical/neutral-to-gc.js";

const get = (index: number): NeutralInstr => ({ op: "local.get", index });
const call = (funcIdx: number): NeutralInstr => ({ op: "call", funcIdx });
const number = (value: number): NeutralInstr => ({ op: "f64.const", value });
const ret: NeutralInstr = { op: "return" };
const increment: NeutralInstr[] = [get(0), number(1), { op: "f64.add" }, ret];
const f64 = { kind: "f64" } as const;

function program(...bodies: NeutralInstr[][]): NeutralProgram {
  const mod = neutralProgram(createEmptyModule());
  mod.types.push({ kind: "func", params: [f64], results: [f64] }, { kind: "func", params: [f64, f64], results: [f64] });
  mod.functions = bodies.map((body, index) => ({
    name: "f" + index,
    typeIdx: 0,
    exported: false,
    ofProgram: true,
    locals: [],
    body,
  }));
  mod.exports.push({ name: "run", desc: { kind: "func", index: 0 } });
  return mod;
}

function run(mod: NeutralProgram, ...args: number[]) {
  const binary = emitBinary(gcProgram(mod));
  const module = new WebAssembly.Module(binary as BufferSource);
  const instance = new WebAssembly.Instance(module);
  return (instance.exports.run as (...xs: number[]) => number)(...args);
}

describe("private arithmetic in a closed command", () => {
  it("uses the arguments in their original order and a stable handle, preserving the order of arithmetic", () => {
    const mod = program(
      [get(0), get(1), call(STABLE_FUNC_BASE), ret],
      [get(0), get(1), call(2), number(5), { op: "f64.mul" }, ret],
      [get(0), get(1), { op: "f64.sub" }, ret],
      [get(0), get(1), call(2), ret],
    );
    for (const fn of mod.functions) fn.typeIdx = 1;
    mod.funcOrdinalToPosition = [1];
    const changed = simplifyCommandFunctions(mod);
    expect(changed.functions[0]!.body).toEqual([get(0), get(1), { op: "f64.sub" }, number(5), { op: "f64.mul" }, ret]);
    for (const fn of changed.functions.slice(1)) expect(fn.body).toEqual([{ op: "unreachable" }]);
    expect(mod.functions[1]!.body).toHaveLength(6);
    expect(changed.funcOrdinalToPosition).toEqual([1]);
    for (const [a, b] of [
      [4, 7],
      [-0, 0],
      [Infinity, Infinity],
      [1e100, 1e-100],
    ] as const) {
      expect(run(changed, a, b)).toBe(run(mod, a, b));
    }
  });

  it("keeps a second caller, a tail target and a function referenced by a shared nested list", () => {
    const branch = [get(0), call(2)];
    const mod = program(
      [
        get(0),
        call(1),
        call(1),
        { op: "i32.const", value: 1 },
        { op: "if", blockType: { kind: "val", type: f64 }, then: branch, else: branch },
        { op: "f64.add" },
        { op: "return_call", funcIdx: 3 },
      ],
      increment,
      increment,
      increment,
    );
    const changed = simplifyCommandFunctions(mod);
    expect(changed.functions).toEqual(mod.functions);
    expect(run(changed, 7)).toBe(18);
  });

  it("keeps every entry reachable from outside the call graph and follows its calls", () => {
    const mod = program([get(0), call(1), ret], ...Array.from({ length: 14 }, () => increment));
    mod.startFuncIdx = 1;
    mod.stackOverflow = 2;
    mod.declaredFuncRefs = [3];
    mod.elements = [{ tableIdx: 0, funcIndices: [4], offset: [] }];
    mod.functions[5]!.runsLoopPasses = true;
    mod.functions[6]!.exported = true;
    mod.functions[7]!.ofProgram = undefined;
    mod.functions[7]!.body = [
      { op: "function.value", function: 8 },
      {
        op: "record.new",
        type: 0,
        sourceClosure: { target: 9 },
        factory: { state: 0, initialize: 10, createWithPrototype: 11, object: 0, record: 0 },
      },
    ];
    mod.globals.push({ name: "held", type: f64, mutable: false, init: [{ op: "function.value", function: 12 }] });
    mod.functions[12]!.body = [get(0), { op: "return_call", funcIdx: 13 }];
    const changed = simplifyCommandFunctions(mod);
    expect(changed.functions.slice(0, 14)).toEqual(mod.functions.slice(0, 14));
    expect(changed.functions[14]!.body).toEqual([{ op: "unreachable" }]);
  });

  it("leaves recursion and parameter reordering alone", () => {
    const mod = program([get(0), call(1), ret], [get(0), call(2), ret], [get(0), call(1), ret]);
    expect(simplifyCommandFunctions(mod).functions).toEqual(mod.functions);
    const reordered = program([get(0), get(1), call(1), ret], [get(1), get(0), { op: "f64.sub" }, ret]);
    for (const fn of reordered.functions) fn.typeIdx = 1;
    expect(simplifyCommandFunctions(reordered).functions).toEqual(reordered.functions);
  });

  it("keeps every body when calls may be hidden in encoded code or refer to imports", () => {
    const encoded = program([get(0), ret], increment);
    encoded.functions[0]!.code = Uint8Array.of(0, 0x20, 0, 0x10, 1, 0x0b);
    expect(simplifyCommandFunctions(encoded)).toBe(encoded);
    const open = program([get(0), call(0), ret], increment);
    open.imports.push({ name: "convert", module: "env", desc: { kind: "func", typeIdx: 0 } });
    expect(simplifyCommandFunctions(open)).toBe(open);
  });

  it("keeps an integer trap at the call site and the caller's earlier operands on the stack", () => {
    const mod = program(
      [{ op: "i32.const", value: 9 }, get(0), call(1), { op: "i32.sub" }, ret],
      [get(0), { op: "i32.const", value: -1 }, { op: "i32.div_s" }, ret],
    );
    const i32 = { kind: "i32" } as const;
    mod.types[0] = { kind: "func", params: [i32], results: [i32] };
    const changed = simplifyCommandFunctions(mod);
    expect(changed.functions[1]!.body).toEqual([{ op: "unreachable" }]);
    expect(run(changed, 13)).toBe(22);
    for (const program of [mod, changed]) expect(() => run(program, -(2 ** 31))).toThrow(WebAssembly.RuntimeError);
  });

  it("bounds the size of expressions and walks long chains without recursion", () => {
    const mod = program(
      ...Array.from({ length: 5000 }, (_, i) => [get(0), call(i + 1), number(1), { op: "f64.add" } as const, ret]),
      increment,
    );
    expect(simplifyCommandFunctions(mod).functions[0]).toBe(mod.functions[0]);
  });
});
