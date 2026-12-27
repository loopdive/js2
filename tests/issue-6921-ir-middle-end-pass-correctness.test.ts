// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #6921 — IR middle-end pass correctness.
//
// D1: `inlineSmall` spliced a callee's `slot.read` / `slot.write` into the
//     caller without remapping slot indices — a helper's mutable `let` (or a
//     reassigned parameter) aliased the caller's slot 0 (silent wrong answer,
//     t10) or indexed a slot the caller never declared (whole-module compile
//     failure, t11).
// D2: `dyn.to_number` and loose `dyn.eq` were classified pure, so DCE dropped
//     an unused `+o` / `o == 1` together with its user `valueOf` call (and its
//     throw); with `JS2WASM_IR_GVN=1`, GVN merged `(+o) + (+o)` into a single
//     ToNumber (D2b).
//
// Every program's answers are compared with Node's for the same source.
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";
import { effectsArePure, effectsOf } from "../src/ir/analysis/effects.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irDynamic, irVal } from "../src/ir/core/types.js";
import type { IrFunction } from "../src/ir/nodes.js";
import { deadCode } from "../src/ir/passes/dead-code.js";
import { inlineSmall } from "../src/ir/passes/inline-small.js";
import { irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const T10 = `function g(a: number): number {
  let x = a;
  x = x * 2;
  return x + 1;
}
export function main(): number {
  let s = 100;
  s = s + 5;
  const r = g(3);
  return s * 1000 + r;
}
`;

const T11 = `function g(a: number): number {
  a = a * 2;
  return a + 1;
}
export function main(): number {
  const r = g(3);
  return r * 10;
}
export function loop(n: number): number {
  let acc = 0;
  for (let i = 0; i < n; i++) {
    acc = acc + g(i);
  }
  return acc;
}
`;

const T12 = `function g(a: number): number {
  a = a * 2;
  return a + 1;
}
export function loop(n: number): number {
  let acc = 0;
  for (let i = 0; i < n; i++) {
    acc = acc + g(i);
  }
  return acc;
}
`;

const T9 = `export function getr(o: any): number {
  o.x;
  return 1;
}
export function tonum(o: any): number {
  +o;
  return 1;
}
export function eqq(o: any): number {
  o == 1;
  return 1;
}
export function twice(o: any): number {
  return (+o) + (+o);
}
`;

/** Slot-free single-block helper: must still be inlined (negative control). */
const SLOT_FREE = `function h(a: number): number {
  return a * 2 + 1;
}
export function main(): number {
  const r = h(3);
  return r * 10;
}
`;

/** Two inlined copies of a slot-bearing helper must not share state. */
const TWO_SITES = `function g(a: number): number {
  let x = a;
  x = x * 2;
  return x + 1;
}
export function main(): number {
  let s = 7;
  const p = g(3);
  s = s + p;
  const q = g(10);
  return s * 1000 + p * 100 + q;
}
`;

type Exports = Record<string, (...args: unknown[]) => unknown>;

/** Run the same TypeScript source in node: the reference result. */
function nodeExports(source: string): Exports {
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports: Exports = {};
  new Function("exports", js)(exports);
  return exports;
}

interface Compiled {
  readonly exports: Exports;
  readonly wat: string;
}

async function compileRun(source: string): Promise<Compiled> {
  const result = await compile(source, { fileName: "issue-6921.ts", emitWat: true });
  if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
  const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
  return { exports: wrapCompiledExports(result, instance) as Exports, wat: result.wat };
}

/** The body of `$<name>` in the emitted WAT. */
function watFunc(wat: string, name: string): string {
  const match = wat.match(new RegExp(`\\(func \\$${name}\\b[\\s\\S]*?\\n  \\)`));
  expect(match, `no $${name} in WAT`).not.toBeNull();
  return match![0];
}

describe("#6921 D1 — inlined callee slots are remapped into the caller", () => {
  it("t10: helper with a mutable let does not clobber the caller's let", async () => {
    const expected = nodeExports(T10).main!();
    const { exports, wat } = await compileRun(T10);
    expect(exports.main!()).toBe(expected);
    // The fix remaps rather than refusing to inline: `main` keeps no call.
    expect(watFunc(wat, "main")).not.toMatch(/\bcall\b/);
  });

  it("t11: helper reassigning its parameter compiles and runs", async () => {
    const node = nodeExports(T11);
    const { exports } = await compileRun(T11);
    expect(exports.main!()).toBe(node.main!());
    expect(exports.loop!(5)).toBe(node.loop!(5));
  });

  it("two inlined copies of one slot-bearing helper get separate slots", async () => {
    const expected = nodeExports(TWO_SITES).main!();
    const { exports, wat } = await compileRun(TWO_SITES);
    expect(exports.main!()).toBe(expected);
    expect(watFunc(wat, "main")).not.toMatch(/\bcall\b/);
  });

  it("negative control: a slot-free helper is still inlined", async () => {
    const expected = nodeExports(SLOT_FREE).main!();
    const { exports, wat } = await compileRun(SLOT_FREE);
    expect(exports.main!()).toBe(expected);
    expect(watFunc(wat, "main")).not.toMatch(/\bcall\b/);
  });

  it("negative control: t12 loop caller (inliner does not enter it)", async () => {
    const expected = nodeExports(T12).loop!(5);
    const { exports } = await compileRun(T12);
    expect(exports.loop!(5)).toBe(expected);
  });
});

describe("#6921 D2 — unused conversions and loose == still run user code", () => {
  it.each(["getr", "tonum", "eqq", "twice"])("%s", async (name) => {
    const source = `${T9}
      export function observe(): string {
        let calls = 0;
        const result = ${name}({ valueOf() { calls++; return 10; } });
        return result + "/" + calls;
      }
      export function thrown(): string {
        try { return "" + ${name}({ valueOf() { throw new Error("boom"); } }); } catch (e: any) { return e.message; }
      }`;
    const { exports } = await compileRun(source);
    const node = nodeExports(source);
    expect(exports.observe!()).toBe(node.observe!());
    expect(exports.thrown!()).toBe(node.thrown!());
    expect(exports[name]!(5)).toBe(node[name]!(5));
  });
});

describe("#6921 D2 — effect classification and deadCode (pass level)", () => {
  const identities = createTestIrFunctionIdentityFactory("issue-6921");
  const F64 = irVal({ kind: "f64" });
  type Emit = "to_number" | "loose_eq" | "strict_eq" | "truthy";

  /** `(o: dynamic) => { <unused dyn op on o>; return 1 }`. */
  function unusedDynOp(emit: Emit): IrFunction {
    const builder = new IrFunctionBuilder(identities.next(`unused_${emit}`), [F64], true);
    const o = builder.addParam("o", irDynamic());
    builder.openBlock();
    if (emit === "to_number") builder.emitDynToNumber(o);
    else if (emit === "truthy") builder.emitDynTruthy(o);
    else builder.emitDynEq(o, o, { loose: emit === "loose_eq", negate: false });
    const one = builder.emitConst({ kind: "f64", value: 1 }, F64);
    builder.terminate({ kind: "return", values: [one] });
    return builder.finish();
  }

  const instrCount = (fn: IrFunction) => fn.blocks.reduce((n, block) => n + block.instrs.length, 0);
  const firstInstr = (fn: IrFunction) => fn.blocks[0]!.instrs[0]!;

  it("effectsOf: strict dyn.eq and dyn.truthy pure; dyn.to_number and loose dyn.eq not", () => {
    expect(effectsArePure(effectsOf(firstInstr(unusedDynOp("strict_eq"))))).toBe(true);
    expect(effectsArePure(effectsOf(firstInstr(unusedDynOp("truthy"))))).toBe(true);
    expect(effectsArePure(effectsOf(firstInstr(unusedDynOp("to_number"))))).toBe(false);
    expect(effectsArePure(effectsOf(firstInstr(unusedDynOp("loose_eq"))))).toBe(false);
  });

  it("deadCode keeps an unused dyn.to_number and an unused loose dyn.eq", () => {
    for (const emit of ["to_number", "loose_eq"] as const) {
      const fn = unusedDynOp(emit);
      expect(instrCount(fn), emit).toBe(2);
      const after = deadCode(fn);
      expect(instrCount(after), emit).toBe(2);
      expect(
        after.blocks[0]!.instrs.map((i) => i.kind),
        emit,
      ).toContain(emit === "to_number" ? "dyn.to_number" : "dyn.eq");
    }
  });

  it("negative control: deadCode still removes an unused strict dyn.eq and dyn.truthy", () => {
    for (const emit of ["strict_eq", "truthy"] as const) {
      const fn = unusedDynOp(emit);
      expect(instrCount(fn), emit).toBe(2);
      expect(instrCount(deadCode(fn)), emit).toBe(1);
    }
  });
});

describe("#6921 D1 — composed #5748 guard: asyncRuntime attachment (pass level)", () => {
  const identities = createTestIrFunctionIdentityFactory("issue-6921-async-runtime");
  const F64 = irVal({ kind: "f64" });

  /** One-block regular `const/return` callee plus a caller that calls it once. */
  function pair(withAttachment: boolean) {
    const calleeBuilder = new IrFunctionBuilder(identities.next("leaf"), [F64], false);
    calleeBuilder.openBlock();
    const seven = calleeBuilder.emitConst({ kind: "f64", value: 7 }, F64);
    calleeBuilder.terminate({ kind: "return", values: [seven] });
    const built = calleeBuilder.finish();
    // Pre-manifest placeholder, allowed for generic-pass fixtures
    // (src/ir/runtime/contracts/prepared.ts, PreparedIrAsyncRuntimeBase).
    const callee: IrFunction = withAttachment
      ? ({ ...built, asyncRuntime: { kind: "standalone-native-wasmgc", adapters: [], states: [] } } as IrFunction)
      : built;
    const callerBuilder = new IrFunctionBuilder(identities.next("root"), [F64], true);
    callerBuilder.openBlock();
    const result = callerBuilder.emitCall(irUnitFuncRef(callee), [], F64);
    if (result === null) throw new Error("call must return a value");
    callerBuilder.terminate({ kind: "return", values: [result] });
    return { callee, caller: callerBuilder.finish() };
  }

  const callCount = (fn: IrFunction) =>
    fn.blocks.reduce((n, block) => n + block.instrs.filter((i) => i.kind === "call").length, 0);

  it("inlines the ordinary callee but keeps the call to an asyncRuntime-attached one", () => {
    const plain = pair(false);
    const plainOut = inlineSmall({ functions: [plain.callee, plain.caller] });
    expect(callCount(plain.caller)).toBe(1);
    expect(callCount(plainOut.functions.find((f) => f.unitId === plain.caller.unitId)!)).toBe(0);

    const attached = pair(true);
    const attachedOut = inlineSmall({ functions: [attached.callee, attached.caller] });
    expect(callCount(attachedOut.functions.find((f) => f.unitId === attached.caller.unitId)!)).toBe(1);
  });
});
