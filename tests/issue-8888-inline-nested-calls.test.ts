// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8888: a small function takes the place of its call wherever the call stands, in a loop or in an arm of an `if` too.
 * The first part looks at the IR of hand-built callers; the second runs programs on both backends against the same
 * source in the JS engine.
 */
import { createContext, runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irIntrinsicFuncRef, irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import { labelOf } from "../src/ir/core/labels.js";
import {
  forEachInstrDeep,
  irVal,
  type IrFunction,
  type IrInstr,
  type IrLabelId,
  type IrValueId,
} from "../src/ir/nodes.js";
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

/** Has a slot, which starts out as zero in every call. */
const summing = numeric("summing", (b, x) => {
  const sum = b.declareSlot("sum", { kind: "f64" });
  b.emitSlotWrite(sum, b.emitBinary("f64.add", b.emitSlotRead(sum), x, F64));
  return b.emitSlotRead(sum);
});

/** A function that takes `count` operations. */
const steps = (count: number, first: (b: IrFunctionBuilder, x: IrValueId) => IrValueId = (_, x) => x): IrFunction =>
  numeric("steps", (b, x) => {
    let value = first(b, x);
    for (let step = 1; step <= count; step++) value = b.emitBinary("f64.add", value, constant(b, step), F64);
    return value;
  });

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

/** The instructions of `caller` after the pass, which must be valid, the calls among them and whom they call. */
function inlined(caller: IrFunction, ...callees: IrFunction[]) {
  const fn = inlineSmall({ functions: [...callees, caller] }).functions.at(-1)!;
  expect(verifyIrFunction(fn)).toEqual([]);
  const instrs: IrInstr[] = [];
  for (const block of fn.blocks)
    for (const root of block.instrs) forEachInstrDeep(root, (instr) => void instrs.push(instr));
  const called = instrs.flatMap((instr) => (instr.kind === "call" ? [instr.target.name] : []));
  return { size: instrs.length, calls: called.length, called };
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

  it("counts the operations of a callee, not its constants, and takes fewer where it has many calls", () => {
    for (const [count, sites, calls] of [
      [16, 1, 0],
      [17, 1, 1],
      [16, 20, 0],
      [16, 21, 21],
      [10, 21, 0],
      [11, 21, 21],
    ] as const) {
      const callee = steps(count);
      const [caller, ...others] = Array.from({ length: sites }, () => numeric("caller", callOf(callee)));
      expect(inlined(caller!, callee, ...others).calls * sites, `${count} operations, ${sites} calls`).toBe(calls);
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
    // (#11101) A small caller may grow by 200.
    expect(size).toBeGreaterThan(44 + 150);
    expect(size).toBeLessThanOrEqual(44 + 200);
  });
});

describe("#9138 what takes the place of a call", () => {
  it("a function whose own calls are replaced already, wherever the two stand", () => {
    const twice = numeric("twice", (b, x) => callOf(next)(b, callOf(next)(b, x)));
    const caller = numeric("caller", callOf(twice));
    for (const callees of [
      [next, twice],
      [twice, next],
    ])
      expect(inlined(caller, ...callees).calls).toBe(0);
    const inner = steps(8);
    const outer = steps(8, callOf(inner));
    expect(inlined(numeric("caller", callOf(outer)), inner, outer).calls).toBe(0);
  });

  it("a function without a result", () => {
    const b = new IrFunctionBuilder(identities.next("nothing"), []);
    b.addParam("x", F64);
    b.openBlock();
    b.terminate({ kind: "return", values: [] });
    const nothing = b.finish();
    const caller = numeric("caller", (b, x) => {
      expect(b.emitCall(irUnitFuncRef(nothing), [x], null)).toBeNull();
      return x;
    });
    expect(inlined(caller, nothing)).toMatchObject({ size: 0, calls: 0 });
  });

  it("a function as it was, where its own copies made it too large", () => {
    const rare = steps(9);
    const hot = steps(9, callOf(rare));
    expect(inlined(numeric("caller", callOf(hot)), rare, hot).called).toEqual([rare.name]);
  });

  it("a function as it was, where its own copies take more than the caller has left", () => {
    const inner = steps(9);
    const outer = numeric("outer", callOf(inner));
    const caller = numeric("caller", (b, x) => {
      for (let call = 0; call < 20; call++) x = callOf(outer)(b, x);
      return x;
    });
    const { calls, called } = inlined(caller, inner, outer);
    expect(calls).toBeLessThan(20);
    expect(called).toContain(inner.name);
  });

  it("a function as it was in a loop, where its own copies brought it a slot", () => {
    const outer = numeric("outer", callOf(summing));
    const caller = counting((_, i) => i, callOf(outer));
    expect(inlined(caller, summing, outer).called).toEqual([summing.name]);
    expect(inlined(numeric("once", callOf(outer)), summing, outer).calls).toBe(0);
  });

  type Part = (b: IrFunctionBuilder, x: IrValueId) => void;
  const givingX = (name: string, body: Part): IrFunction =>
    numeric(name, (b, x) => {
      body(b, x);
      return x;
    });
  const loop =
    (body: Part): Part =>
    (b, x) =>
      b.emitWhileLoop({ cond: [], condValue: isBelow(b, x, x), body: b.collectBodyInstrs(() => body(b, x)) });
  const arm =
    (body: Part): Part =>
    (b, x) =>
      b.emitIfStmt({ cond: isBelow(b, x, x), then: b.collectBodyInstrs(() => body(b, x)), else: [] });
  const both =
    (first: Part, second: Part): Part =>
    (b, x) => {
      first(b, x);
      second(b, x);
    };
  const empty: Part = () => {};
  const looping = givingX("looping", loop(empty));

  it("a function with a loop or more than ten operations only where no loop beside the call runs more often", () => {
    const places: [(call: Part) => Part, number][] = [
      [(call) => arm(call), 0],
      [(call) => loop(arm(call)), 0],
      [(call) => both(loop(empty), loop(call)), 0],
      [(call) => both(call, loop(empty)), 1],
      [(call) => both(arm(loop(empty)), arm(call)), 1],
      [(call) => loop(both(loop(empty), call)), 1],
    ];
    for (const [caller, calls] of places)
      for (const [callee, left] of [
        [steps(10), 0],
        [steps(11), calls],
        [looping, calls],
      ] as const)
        expect(inlined(givingX("caller", caller(callOf(callee))), callee).calls, `${callee.name}: ${caller}`).toBe(
          left,
        );
  });

  it("a function with a loop or more than ten operations only if it has at most twenty calls", () => {
    for (const [callee, limit] of [
      [steps(10), 40],
      [steps(11), 20],
      [looping, 20],
    ] as const)
      for (const count of [20, 21]) {
        const callers = Array.from({ length: count }, () => numeric("caller", callOf(callee)));
        const { functions } = inlineSmall({ functions: [callee, ...callers] });
        const copied = functions.slice(1).filter((fn, i) => fn !== callers[i]);
        expect(copied, `${callee.name} ${count}`).toHaveLength(count > limit ? 0 : count);
      }
  });

  it("a function with a loop or more than ten operations only if it calls no function", () => {
    const large = steps(17);
    const isFlat: Part = (b, x) => void b.emitCall(irIntrinsicFuncRef("js.object.string-is-flat"), [x], I32);
    for (const [name, count, part, copied] of [
      ["a call among ten", 9, callOf(large), true],
      ["a call among eleven", 10, callOf(large), false],
      ["a call in an arm among ten", 7, arm(callOf(large)), true],
      ["a call in an arm among eleven", 8, arm(callOf(large)), false],
      ["a call beside a loop", 1, both(loop(empty), callOf(large)), false],
      ["a call in a loop", 1, loop(callOf(large)), false],
      ["a method call in a loop", 1, loop((b, x) => void b.emitClosureCall(x, [], F64)), false],
      ["an operation of the runtime in a loop", 1, loop(isFlat), true],
    ] as const) {
      const small = steps(count, (b, x) => {
        part(b, x);
        return x;
      });
      const [, , fn] = inlineSmall({ functions: [large, small, numeric("caller", callOf(small))] }).functions;
      const isCallOfSmall = ({ blocks: [block] }: IrFunction) =>
        block!.instrs[0]!.kind === "call" && block!.instrs.length === 1;
      expect(isCallOfSmall(fn!), name).toBe(!copied);
    }
  });

  it("a function that jumps, whose copies have labels of their own", () => {
    const jumps = givingX("jumps", (b, x) => {
      const [loop, block] = [b.freshLoopLabel(), b.freshLoopLabel()];
      const jumpTo = (label: IrLabelId) => b.collectBodyInstrs(() => b.emitBrLabel(label, "break"));
      const body = b.collectBodyInstrs(() => {
        b.emitLabeledBlock({ label: block, body: jumpTo(block) });
        b.emitBrLabel(loop, "break");
      });
      b.emitWhileLoop({ cond: [], condValue: isBelow(b, x, x), body, loopLabel: loop });
    });
    // Its labels come with the copy it got.
    const outer = numeric("outer", callOf(jumps));
    const caller = givingX("caller", (b, x) => {
      const discSlot = b.declareSlot("disc", { kind: "f64" });
      const breakLabel = b.freshLoopLabel();
      const body = b.collectBodyInstrs(() => void callOf(outer)(b, callOf(outer)(b, x)));
      b.emitSwitch({ disc: x, discSlot, tests: [1], bodies: [body], breakLabel });
    });
    const fn = inlineSmall({ functions: [jumps, outer, caller] }).functions[2]!;
    const [set, jumpedTo]: [IrLabelId[], IrLabelId[]] = [[], []];
    for (const instr of fn.blocks[0]!.instrs)
      forEachInstrDeep(instr, (nested) => {
        const label = labelOf(nested);
        if (label !== undefined) (nested.kind === "br.label" ? jumpedTo : set).push(label);
      });
    expect(set).toHaveLength(5);
    expect(new Set(set).size).toBe(5);
    // Each copy jumps out of its own block, and then out of its own loop.
    const [, loop1, block1, loop2, block2] = set;
    expect(jumpedTo).toEqual([block1, loop1, block2, loop2]);
  });

  it("not a function with a `switch`, or one that builds a string in place", () => {
    const chooses = givingX("chooses", (b, x) => {
      const discSlot = b.declareSlot("disc", { kind: "f64" });
      b.emitSwitch({ disc: x, discSlot, tests: [1], bodies: [[]], breakLabel: b.freshLoopLabel() });
    });
    const builds = givingX("builds", (b) => void b.declareSlot("text", { kind: "externref" }, { stringBuilder: {} }));
    for (const callee of [chooses, builds]) expect(inlined(numeric("caller", callOf(callee)), callee).calls).toBe(1);
  });

  it("(#11093) a small function a few times only, where the caller is very large already", () => {
    const callsIn = (count: number, ownSteps: number) => {
      const caller = numeric("caller", (b, x) => {
        let value = x;
        for (let step = 0; step < ownSteps; step++) value = b.emitBinary("f64.add", value, x, F64);
        for (let call = 0; call < count; call++) value = callOf(next)(b, value);
        return value;
      });
      return inlined(caller, next).calls;
    };
    expect(callsIn(1_000, 20_000)).toBe(0);
    // (#11101) Each caller may grow by 200 operations.
    expect(callsIn(1_000, 40_000)).toBe(900);
  });

  it("each of 5,000 functions that call one another in turn", () => {
    const chain = [next];
    for (let link = 0; link < 5000; link++) chain.push(numeric("link", callOf(chain.at(-1)!)));
    const last = inlineSmall({ functions: chain.reverse() }).functions[0]!;
    expect(last.blocks[0]!.instrs.map(({ kind }) => kind)).toEqual(["const", "binary"]);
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
  "a loop in the helper, beside a loop that is left early": `
    function skip(at, end) { while (at < end && at % 3 !== 0) at++; return at; }
    function walk(end) {
      let last = 1; let steps = 0;
      for (let at = 1; ; at++) { if (at > end) break; last = at; at = skip(at + 1, end); if (at === 9) continue; steps += at; }
      return last * 1000 + steps;
    }
    function count(end) { let odd = 0; for (let i = 0; i < end; i++) { if (i % 5 === 4) continue; odd += i & 1; } return odd; }
    export function run() { let s = 0; for (let end = 0; end < 30; end++) { if (end === 27) break; s = s * 2 + walk(end) + count(end); s %= 1e9; } return s; }`,
  "helpers without a result": `
    const cells = [0, 0, 0]; let writes = 0;
    function note() { writes++; } function put(at, value) { cells[at] = value; note(); } function fill(value) { put(0, value); put(1, value + 1); }
    export function run() { for (let i = 0; i < 4; i++) { fill(i); if (i > 1) put(2, cells[1]); } return writes * 1000 + cells[0] * 100 + cells[1] * 10 + cells[2]; }`,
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
