// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8888: a small function takes the place of its call wherever the call stands, in a loop or in an arm of an `if` too.
 * The first part looks at the IR of hand-built callers; the second runs programs on both backends against the same
 * source in the JS engine.
 */
import { createContext, runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import { forEachInstrDeep, irVal, type IrFunction, type IrValueId } from "../src/ir/nodes.js";
import { inlineSmall } from "../src/ir/passes/inline-small.js";
import { verifyIrFunction } from "../src/ir/runtime/verify.js";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import type { Backend } from "./helpers/neutral-programs.js";
import { yieldToRpc } from "./helpers/prepared-compile-after-rpc.js";

const identities = createTestIrFunctionIdentityFactory("8888-inline-nested-calls");
const F64 = irVal({ kind: "f64" });
const I32 = irVal({ kind: "i32" });

/** A function of one number, and the number its body gives. */
function numeric(name: string, body: (b: IrFunctionBuilder, x: IrValueId) => IrValueId): IrFunction {
  const b = new IrFunctionBuilder(identities.next(name), [F64]);
  const x = b.addParam("x", F64);
  b.openBlock();
  b.terminate({ kind: "return", values: [body(b, x)] });
  return b.finish();
}

const constant = (b: IrFunctionBuilder, value: number) => b.emitConst({ kind: "f64", value }, F64);
const isBelow = (b: IrFunctionBuilder, x: IrValueId, y: IrValueId) => b.emitBinary("f64.lt", x, y, I32);

const next = numeric("next", (b, x) => b.emitBinary("f64.add", x, constant(b, 1), F64));
const callOf = (callee: IrFunction) => (b: IrFunctionBuilder, x: IrValueId) =>
  b.emitCall(irUnitFuncRef(callee), [x], F64)!;

/** `for (i = 0; bound(i) < x; i = step(i)) {} return i` */
const counting = (
  bound: (b: IrFunctionBuilder, i: IrValueId) => IrValueId,
  step: (b: IrFunctionBuilder, i: IrValueId) => IrValueId,
): IrFunction =>
  numeric("counting", (b, x) => {
    const i = b.declareSlot("i", { kind: "f64" });
    b.emitSlotWrite(i, constant(b, 0));
    let condValue!: IrValueId;
    const cond = b.collectBodyInstrs(() => {
      condValue = isBelow(b, bound(b, b.emitSlotRead(i)), x);
    });
    const update = b.collectBodyInstrs(() => b.emitSlotWrite(i, step(b, b.emitSlotRead(i))));
    b.emitForLoop({ cond, condValue, body: [], update });
    return b.emitSlotRead(i);
  });

/** The instructions of `caller` after the pass, which must be valid, and the calls among them. */
function inlined(caller: IrFunction, ...callees: IrFunction[]) {
  const fn = inlineSmall({ functions: [...callees, caller] }).functions.at(-1)!;
  expect(verifyIrFunction(fn)).toEqual([]);
  const kinds: string[] = [];
  for (const { instrs } of fn.blocks)
    for (const instr of instrs) forEachInstrDeep(instr, ({ kind }) => void kinds.push(kind));
  return { size: kinds.length, calls: kinds.filter((kind) => kind === "call").length };
}

describe("#8888 the place of the call", () => {
  it("a loop's condition and update", () => {
    expect(inlined(counting(callOf(next), callOf(next)), next).calls).toBe(0);
  });

  it("the arms of an if, whose values are what the calls give", () => {
    const caller = numeric("caller", (b, x) =>
      b.emitIfElseValue(
        isBelow(b, x, constant(b, 3)),
        () => callOf(next)(b, x),
        () => callOf(next)(b, callOf(next)(b, x)),
        F64,
      ),
    );
    expect(inlined(caller, next).calls).toBe(0);
  });

  it("a result that is read in a loop behind the call", () => {
    const caller = numeric("caller", (b, x) => {
      const bound = callOf(next)(b, x);
      const i = b.declareSlot("i", { kind: "f64" });
      let condValue!: IrValueId;
      const cond = b.collectBodyInstrs(() => {
        condValue = isBelow(b, b.emitSlotRead(i), bound);
      });
      const body = b.collectBodyInstrs(() =>
        b.emitSlotWrite(i, b.emitBinary("f64.add", b.emitSlotRead(i), bound, F64)),
      );
      b.emitWhileLoop({ cond, condValue, body });
      return b.emitSlotRead(i);
    });
    expect(inlined(caller, next).calls).toBe(0);
  });

  it("a callee with a slot stays a call where it runs again, because its slot starts out as zero", () => {
    const summing = numeric("summing", (b, x) => {
      const sum = b.declareSlot("sum", { kind: "f64" });
      b.emitSlotWrite(sum, b.emitBinary("f64.add", b.emitSlotRead(sum), x, F64));
      return b.emitSlotRead(sum);
    });
    expect(
      inlined(
        counting((_, i) => i, callOf(summing)),
        summing,
      ).calls,
    ).toBe(1);
    expect(inlined(numeric("once", callOf(summing)), summing).calls).toBe(0);
    const each = numeric("each", (b, x) => {
      const slot = (name: string) => b.declareSlot(name, { kind: "externref" });
      const slots = { iterSlot: slot("iterator"), resultSlot: slot("result"), elementSlot: slot("element") };
      const iterable = b.emitCoerceToExternref(x);
      b.emitForOfIter({ iterable, ...slots, body: b.collectBodyInstrs(() => callOf(summing)(b, x)) });
      return x;
    });
    expect(inlined(each, summing).calls).toBe(1);
  });

  it("the arm of a recursive function keeps its calls, its loops do not", () => {
    const self = identities.next("self");
    const recursive = (place: (b: IrFunctionBuilder, x: IrValueId) => IrValueId): IrFunction => {
      const b = new IrFunctionBuilder(self, [F64]);
      const x = b.addParam("x", F64);
      b.openBlock();
      b.emitCall(irUnitFuncRef(self), [x], F64);
      b.terminate({ kind: "return", values: [place(b, x)] });
      return b.finish();
    };
    const inArm = recursive((b, x) =>
      b.emitIfElseValue(
        isBelow(b, x, x),
        () => callOf(next)(b, x),
        () => x,
        F64,
      ),
    );
    expect(inlined(inArm, next).calls).toBe(2);
    const inLoop = recursive((b, x) => {
      const each = b.declareSlot("each", { kind: "f64" });
      const condValue = isBelow(b, x, x);
      b.emitWhileLoop({
        cond: [],
        condValue,
        body: b.collectBodyInstrs(() => b.emitSlotWrite(each, callOf(next)(b, x))),
      });
      return b.emitSlotRead(each);
    });
    expect(inlined(inLoop, next).calls).toBe(1);
  });

  it("the call that makes an exception stays, because its path is rarely taken", () => {
    const caller = numeric("caller", (b, x) =>
      b.emitIfElseValue(
        isBelow(b, x, constant(b, 0)),
        () => {
          b.emitThrow(b.emitCoerceToExternref(callOf(next)(b, x)));
          return constant(b, 0);
        },
        () => callOf(next)(b, x),
        F64,
      ),
    );
    expect(inlined(caller, next).calls).toBe(1);
  });

  it("counts the operations of a callee, not its constants", () => {
    const steps = (count: number) =>
      numeric("steps", (b, x) => {
        let value = x;
        for (let step = 1; step <= count; step++) value = b.emitBinary("f64.add", value, constant(b, step), F64);
        return value;
      });
    for (const [count, calls] of [
      [10, 0],
      [11, 1],
    ] as const) {
      const callee = steps(count);
      expect(inlined(numeric("caller", callOf(callee)), callee).calls).toBe(calls);
    }
  });

  /** `x` through 40 calls of `callee`, in the body of a loop. */
  const manyCallsInLoop = (callee: IrFunction): IrFunction =>
    numeric("caller", (b, x) => {
      const last = b.declareSlot("last", { kind: "f64" });
      const body = b.collectBodyInstrs(() => {
        let value = x;
        for (let call = 0; call < 40; call++) value = callOf(callee)(b, value);
        b.emitSlotWrite(last, value);
      });
      const condValue = isBelow(b, x, x);
      b.emitWhileLoop({ cond: [], condValue, body });
      return b.emitSlotRead(last);
    });

  it.each([
    ["operations", (b: IrFunctionBuilder, value: IrValueId, x: IrValueId) => b.emitBinary("f64.mul", value, x, F64)],
    ["constants", (b: IrFunctionBuilder, value: IrValueId) => [value, constant(b, 1)][0]!],
  ])("stops at the size budget, which counts the %s of the copies in a loop", (_, step) => {
    const eight = numeric("eight", (b, x) => {
      let value = b.emitBinary("f64.add", x, x, F64);
      for (let count = 0; count < 7; count++) value = step(b, value, x);
      return value;
    });
    const caller = manyCallsInLoop(eight);
    const { calls, size } = inlined(caller, eight);
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThan(40);
    // The loop, its condition, 40 calls, and the write and the read of the slot.
    expect(size).toBeGreaterThan(3 * 44);
    expect(size).toBeLessThanOrEqual(4 * 44);
  });
});

/** Each program's `run()`; the helpers are small enough to be inlined. */
const PROGRAMS: Record<string, string> = {
  "in every part of the loops": `
    const inc = (x) => x + 1; function below(a, b) { return a < b; } function half(x) { return (x / 2) | 0; }
    function sum(n) {
      let s = 0;
      for (let i = half(n); below(i, n); i = inc(i)) { s += half(i); if (below(s, 40)) s = inc(s); else s -= half(3); }
      let w = 0; while (below(w, 5)) { w = inc(w); if (w === 3) continue; s += w; }
      do { s = inc(s); } while (below(s, 200) && s % 7 !== 0);
      for (const x of [1, 2, 3]) s += half(x);
      return s;
    }
    export function run() { return sum(4) * 1000 + sum(17); }`,
  "locals of the helper start anew in every pass": `
    function pick(x) { let r = 0; if (x > 1) r = x; return r + 1; }
    function each(xs) { let s = 0; for (const x of xs) s = s * 3 + pick(x); return s; }
    export function run() { let s = each([5, 1, 4, 0]); for (let i = 0; i < 4; i++) s = s * 3 + pick(3 - i); return s; }`,
  "a throw inside try, in a loop": `
    let log = 0; function check(x) { if (x === 2) throw x; return x; } function mark(x) { log = log * 10 + x; return log; }
    export function run() {
      let s = 0;
      for (let i = 0; i < 4; i++) { try { s += check(i); mark(1); } catch (e) { s += 100 * e; mark(2); } finally { mark(3); } }
      return s * 1e9 + log;
    }`,
  "arguments are evaluated once and in order": `
    let n = 0; const tick = () => ++n; function sub(a, b) { return a - b + a; }
    export function run() { let s = 0; for (let i = 0; i < 3; i++) s = s * 100 + sub(tick(), tick()); return s + n; }`,
  "a helper of a helper, and one that calls itself": `
    const sq = (x) => x * x; const sumsq = (a, b) => sq(a) + sq(b); function fib(k) { return k < 2 ? k : fib(k - 1) + fib(k - 2); }
    export function run() { let s = 0; for (let i = 0; i < 6; i++) { s += sumsq(i, fib(i)); } return s; }`,
  "strings and objects": `
    const join = (a, b) => a + "," + b; const make = (x) => ({ x }); const get = (o) => o.x;
    export function run() { let s = ""; for (let i = 0; i < 5; i++) s = join(s, get(make(i))); return s.length * 10 + s.lastIndexOf("4"); }`,
};

describe("#8888 programs", () => {
  it.each(
    (["wasmgc", "linear"] as const).flatMap((backend) => Object.keys(PROGRAMS).map((name) => [backend, name] as const)),
  )("%s: %s", async (backend: Backend, name) => {
    await yieldToRpc();
    const source = PROGRAMS[name]!;
    const result = await compileMulti({ "main.js": source }, "main.js", {
      ...laneOptions(backend),
      allowJs: true,
      skipSemanticDiagnostics: true,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    });
    expect(result.errors.map(({ message }) => message)).toEqual([]);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource));
    (exports.__module_init as (() => void) | undefined)?.();
    const expected = runInContext(`"use strict";${source.replace(/export /g, "")}\nrun()`, createContext({}));
    expect(Number((exports.run as () => number)())).toBe(expected);
  });
});
