// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it, vi } from "vitest";
import { compile } from "../src/index.js";
import * as compatibility from "../src/ir/lower.js";
import * as generic from "../src/ir/lower-generic.js";
import { bufferHasBrLabel } from "../src/ir/core/labels.js";
import { collectBufferUses } from "../src/ir/lowering/buffer-walks.js";
import { lowerIrTypeToValType } from "../src/ir/lowering/value-types.js";
import * as wasm from "../src/ir/backend/wasm-lowering.js";
import { emitConstInstr } from "../src/ir/backend/wasm-constants.js";
import type { IrLowerResolver } from "../src/ir/backend/lower-contracts.js";
import { NeutralEmitter } from "../src/ir/backend/neutral-emitter.js";
import { BytecodeEmitter, BytecodeSink, BytecodeTypeConverter } from "../src/experimental/bytecode/bytecode-emitter.js";
import { runSink } from "../src/experimental/bytecode/bytecode-vm.js";
import { irRuntimeFuncRef } from "../src/ir/callable-bindings.js";
import { asBlockId, asValueId, irVal, type IrFunction, type IrInstr } from "../src/ir/nodes.js";
import type { Instr, ValType } from "../src/ir/types.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import type { LoweredInstr } from "../src/wasm/model/neutral-instructions.js";
const identities = createTestIrFunctionIdentityFactory("issue-3518-lowering-cycle");
const F64 = irVal({ kind: "f64" });

function constant(value: Extract<IrInstr, { kind: "const" }>["value"]): Extract<IrInstr, { kind: "const" }> {
  return { kind: "const", value, result: asValueId(0), resultType: F64 };
}

function constantFunction(): IrFunction {
  return {
    ...identities.next("answer"),
    params: [],
    resultTypes: [F64],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [constant({ kind: "f64", value: 42 })],
        terminator: { kind: "return", values: [asValueId(0)] },
      },
    ],
    valueCount: 1,
    exported: true,
  };
}

function resolver(events: string[] = []): IrLowerResolver {
  return {
    resolveFunc: () => {
      events.push("call");
      return 7;
    },
    resolveGlobal: () => {
      throw new Error("unexpected global");
    },
    resolveType: () => {
      throw new Error("unexpected type");
    },
    resolveParamPhysicalType: () => {
      events.push("parameter");
      return undefined;
    },
    internFuncType: () => {
      events.push("intern");
      return 11;
    },
  };
}

describe("lowering cycle separation", () => {
  it("forwards all eight public function objects from their owners", () => {
    const owners = {
      lowerIrFunctionBody: generic.lowerIrFunctionBody,
      lowerIrTypeToValType,
      bufferHasBrLabel,
      collectBufferUses,
      wasmValueTypeConverter: wasm.wasmValueTypeConverter,
      projectIrFunctionSignature: wasm.projectIrFunctionSignature,
      lowerIrFunctionToWasm: wasm.lowerIrFunctionToWasm,
      emitConstInstr,
    };
    expect(Object.keys(compatibility).sort()).toEqual(Object.keys(owners).sort());
    for (const name of Object.keys(owners) as (keyof typeof owners)[]) expect(compatibility[name]).toBe(owners[name]);
  });

  it.each([
    [
      { kind: "i32", value: -2147483648 },
      { op: "i32.const", value: -2147483648 },
    ],
    [
      { kind: "i64", value: -9223372036854775808n },
      { op: "i64.const", value: -9223372036854775808n },
    ],
    [
      { kind: "f32", value: -0 },
      { op: "f32.const", value: -0 },
    ],
    [
      { kind: "f32", value: NaN },
      { op: "f32.const", value: NaN },
    ],
    [
      { kind: "f64", value: -0 },
      { op: "f64.const", value: -0 },
    ],
    [
      { kind: "f64", value: NaN },
      { op: "f64.const", value: NaN },
    ],
    [
      { kind: "bool", value: true },
      { op: "i32.const", value: 1 },
    ],
    [
      { kind: "bool", value: false },
      { op: "i32.const", value: 0 },
    ],
  ] as const)("preserves scalar constant case %#", (value, expected) => {
    const out: Instr[] = [];
    emitConstInstr(constant(value), out, "constant");
    expect(out).toEqual([expected]);
  });

  it("preserves exact constant failures and the emitter's separate typed-null path", () => {
    const out: LoweredInstr[] = [];
    expect(() => emitConstInstr(constant({ kind: "null" }), out, "nullish")).toThrow(
      "ir/lower: const null must be emitted through BackendEmitter.emitNull (nullish)",
    );
    expect(() => emitConstInstr(constant({ kind: "undefined" }), out, "nullish")).toThrow(
      "ir/lower: Phase 1 does not materialize 'undefined' constants (nullish)",
    );
    expect(out).toEqual([]);
    new NeutralEmitter(resolver()).emitConst(
      { ...constant({ kind: "null" }), resultType: irVal({ kind: "externref" }) },
      "nullish",
      out,
    );
    expect(out).toEqual([{ op: "value.null" }]);
  });

  it("keeps default/explicit Wasm wrappers equivalent and signature projection body-free", () => {
    const fn: IrFunction = {
      ...constantFunction(),
      params: [{ name: "arg", type: F64, value: asValueId(1) }],
      valueCount: 2,
      blocks: [
        {
          id: asBlockId(0),
          blockArgs: [],
          blockArgTypes: [],
          instrs: [
            {
              kind: "call",
              target: irRuntimeFuncRef("provider"),
              args: [asValueId(1)],
              result: asValueId(0),
              resultType: F64,
            },
          ],
          terminator: { kind: "return", values: [asValueId(0)] },
        },
      ],
    };
    const events: string[] = [];
    const defaultResult = wasm.lowerIrFunctionToWasm(fn, resolver(events));
    expect(events.at(-1)).toBe("intern");
    expect(events.indexOf("call")).toBeLessThan(events.lastIndexOf("parameter"));
    const explicitResolver = resolver();
    expect(wasm.lowerIrFunctionToWasm(fn, explicitResolver, new NeutralEmitter(explicitResolver))).toEqual(
      defaultResult,
    );
    events.length = 0;
    expect(wasm.projectIrFunctionSignature(fn, resolver(events))).toEqual({
      params: [{ name: "arg", slots: [{ kind: "f64" }] }],
      results: [[{ kind: "f64" }]],
    });
    expect(events).toEqual(["parameter"]);
  });

  it("retains foreign sinks, slot grouping and loud contract mismatch/empty-slot failures", () => {
    const fn = constantFunction();
    const emitter = new BytecodeEmitter();
    const lowered = generic.lowerIrFunctionBody(fn, resolver(), emitter, new BytecodeTypeConverter());
    expect(lowered.body).toBeInstanceOf(BytecodeSink);
    expect(lowered.results).toEqual([["number"]]);
    expect(runSink(lowered.body, [])).toBe(42);
    const pair = generic.lowerIrFunctionBody(fn, resolver(), emitter, {
      backend: "bytecode",
      convertType: () => ["lo", "hi"],
    });
    expect(pair.results).toEqual([["lo", "hi"]]);
    expect(() =>
      generic.lowerIrFunctionBody(fn, resolver(), emitter, { backend: "wasmgc", convertType: () => ["number"] }),
    ).toThrow("backend contract mismatch");
    expect(() =>
      generic.lowerIrFunctionBody(fn, resolver(), emitter, { backend: "bytecode", convertType: () => [] }),
    ).toThrow("type converter produced no slots");
  });

  it("assembles multi-slot Wasm names and preserves the sink object at the wrapper seam", () => {
    const body: Instr[] = [{ op: "unreachable" }];
    const types: ValType[] = [{ kind: "i32" }, { kind: "f64" }];
    const spy = vi.spyOn(generic, "lowerIrFunctionBody").mockReturnValue({
      name: "pair",
      body,
      params: [{ name: "arg", slots: types }],
      locals: [{ name: "scratch", slots: types }],
      results: [types],
      exported: true,
    });
    try {
      const seen: unknown[] = [];
      const result = wasm.lowerIrFunctionToWasm(constantFunction(), {
        ...resolver(),
        internFuncType: (type) => {
          seen.push(type);
          return 9;
        },
      });
      expect(spy).toHaveBeenCalledOnce();
      expect(result.func.body).toBe(body);
      expect(result.func.locals).toEqual([
        { name: "scratch", type: types[0] },
        { name: "scratch$1", type: types[1] },
      ]);
      expect(seen).toEqual([{ kind: "func", params: types, results: types }]);
      expect(result.func.typeIdx).toBe(9);
    } finally {
      spy.mockRestore();
    }
  });

  it("executes standalone scalar branches and loops through the unchanged public compiler", async () => {
    const result = await compile(
      "export function branch(a: number): number { if (a > 0) return a + 2; return a - 2; }" +
        "export function loop(n: number): number { let total = 0; for (let i = 0; i < n; i++) total += i; return total; }",
      { fileName: "lowering-cycle.ts", target: "standalone" },
    );
    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    const module = await WebAssembly.compile(result.binary);
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    const instance = await WebAssembly.instantiate(module, {});
    const branch = instance.exports.branch as (a: number) => number;
    const loop = instance.exports.loop as (n: number) => number;
    expect([branch(5), branch(0), branch(-5)]).toEqual([7, -2, -7]);
    expect([loop(0), loop(1), loop(5)]).toEqual([0, 0, 10]);
  });
});
