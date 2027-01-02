// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9857) What a call does is what its function does, whatever that one calls in turn. */
import { describe, expect, it } from "vitest";
import { Part } from "../src/ir/packed/fixed-parts.js";
import { readingOf } from "../src/ir/packed/reading.js";
import { reentryIn } from "../src/ir/analysis/reentry.js";
import { describeCalls } from "../src/ir/passes/describe-calls.js";
import { callEffectsIn, type ProgramCode } from "../src/ir/analysis/program-effects.js";
import { irIntrinsicFuncRef, irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import type { IrCallEffects } from "../src/ir/core/call-effects.js";
import { asValueId, type IrFunction, type IrInstr, type IrInstrCall } from "../src/ir/core/nodes.js";
import { effectsConflict, effectsOf, isSideEffecting } from "../src/ir/analysis/effects.js";
import { fn, num, whileLoop } from "./helpers/slot-ir.js";
import { itAnswersLikeJavaScript } from "./helpers/program-answers.js";

const PROPERTIES = ["object state", "vector length", "vector numbers", "vector references"];
const FRAME_AND_PROPERTIES = ["call frame", ...PROPERTIES];
const instr = (kind: string, more: object = {}) =>
  ({ kind, result: null, resultType: null, ...more }) as unknown as IrInstr;
const named = (name: string, instrs: IrInstr[], more: Partial<IrFunction> = {}): IrFunction =>
  ({ ...fn(instrs, 1), params: [], name, unitId: `unit:${name}`, ...more }) as unknown as IrFunction;
const callOf = (name: string): IrInstrCall =>
  instr("call", { target: irUnitFuncRef({ name, unitId: `unit:${name}` } as never), args: [] }) as IrInstrCall;
const operation = (symbol: string, ...args: number[]): IrInstrCall =>
  instr("call", { target: irIntrinsicFuncRef(symbol), args: args.map(asValueId) }) as IrInstrCall;
const functionValue = (name: string): IrInstr =>
  instr("closure.new", { liftedFunc: callOf(name).target, captures: [] });
const text = (id: number, value: string): IrInstr => instr("string.const", { result: asValueId(id), value });
/** A key, as the producer hands it over. */
const key = (id: number, value: string): IrInstr[] => [
  text(id + 100, value),
  instr("coerce.to_externref", { result: asValueId(id), value: asValueId(id + 100) }),
];
const store = instr("refcell.set", { cell: asValueId(1), value: asValueId(1) });
const load = instr("refcell.get", { cell: asValueId(1), result: asValueId(70) });

const KNOWN: ProgramCode = { hasAllClosures: true, hasAccessors: false };
/** What `call` does in a function of its own, next to `functions`. */
function told(functions: IrFunction[], call: IrInstrCall, program = KNOWN, before: IrInstr[] = []) {
  const caller = named("caller", [...before, call]);
  return callEffectsIn([...functions, caller], program)(caller, call);
}
const does = (effects: Partial<IrCallEffects>): IrCallEffects => ({
  reads: [],
  writes: [],
  throws: false,
  creates: false,
  runsClosures: false,
  ...effects,
});

describe("reentry across functions", () => {
  it("revisits unchanged callers after a change to the leaf", () => {
    const a = named("a", [callOf("b")]);
    const b = named("b", [callOf("c")]);
    const reaches = (c: IrFunction) => reentryIn([a, b, c])(a)(callOf("b"));
    expect(reaches(named("c", []))).toBe(false);
    expect(reaches(named("c", [callOf("a")]))).toBe(true);
    expect(reaches(named("c", [callOf("b")]))).toBe(false);
    expect(reaches(named("c", [], { funcKind: "async" }))).toBe(true);
    expect(reaches(named("c", []))).toBe(false);
  });

  it("answers calls introduced after the graph was collected, including through cycles", () => {
    const leaf = named("leaf", []);
    const a = named("a", [callOf("b")]);
    const b = named("b", [callOf("a"), callOf("leaf")]);
    const other = named("other", [callOf("other")]);
    const reenters = reentryIn([leaf, a, b, other]);
    expect(reenters(leaf)(callOf("a"))).toBe(true);
    expect(reenters(leaf)(callOf("other"))).toBe(false);
    expect(reenters(a)(callOf("leaf"))).toBe(false);
    expect(reenters(a)(callOf("gone"))).toBe(true);
  });

  it("keeps an unknown call separate from a safe call in the same body", () => {
    const a = named("a", [callOf("b"), callOf("c")]);
    const b = named("b", [operation("js.closure.call:0", 1, 1)]);
    const c = named("c", []);
    const startsAgain = reentryIn([a, b, c])(a);
    expect(startsAgain(callOf("b"))).toBe(true);
    expect(startsAgain(callOf("c"))).toBe(false);
  });
});

describe("#9857 — the sum of a function", () => {
  it("holds what it does itself and what it calls, over several calls", () => {
    const functions = [named("a", [callOf("b"), load]), named("b", [callOf("c")]), named("c", [store])];
    expect(told(functions, callOf("a"))).toEqual(does({ reads: ["cell"], writes: ["cell"] }));
    expect(told(functions, callOf("b"))).toEqual(does({ writes: ["cell"] }));
    expect(told([named("d", [num(1, 1)])], callOf("d"))).toEqual(does({}));
  });

  it("is one for the functions of a cycle, which may never end", () => {
    const functions = [named("a", [callOf("b"), load]), named("b", [callOf("a"), store])];
    const both = does({ reads: ["cell"], writes: ["cell"], throws: true });
    expect([callOf("a"), callOf("b")].map((call) => told(functions, call))).toEqual([both, both]);
    expect(told([named("self", [callOf("self")])], callOf("self"))).toEqual(does({ throws: true }));
  });

  it("says that a loop or a throw may keep what follows from running", () => {
    expect(told([named("a", [whileLoop([], 1, [])])], callOf("a"))).toEqual(does({ throws: true }));
    expect(told([named("a", [instr("throw", { value: asValueId(1) })])], callOf("a"))).toEqual(does({ throws: true }));
  });

  it("says that a body that ends the program keeps what follows from running", () => {
    const stops = named("a", []);
    const [block] = stops.blocks;
    const aborted = { ...stops, blocks: [{ ...block!, terminator: { kind: "unreachable" as const } }] };
    expect(told([aborted], callOf("a"))).toEqual(does({ throws: true }));
  });

  it("knows nothing of a function that suspends, is not there, or runs what has no description", () => {
    expect(told([named("a", [], { funcKind: "generator" })], callOf("a"))).toBeUndefined();
    expect(told([], callOf("gone"))).toBeUndefined();
    expect(told([named("a", [operation("js.object.delete")])], callOf("a"))).toBeUndefined();
  });

  it("does not tell of slots and jumps, which end with the function", () => {
    const inside = [instr("slot.write", { slotIndex: 0, value: asValueId(1) }), instr("early.return", { value: null })];
    expect(told([named("a", inside)], callOf("a"))).toEqual(does({}));
  });
});

describe("#9857 — calls that do not name a function", () => {
  const anyMethod = operation("js.closure.call:0", 1, 1);
  const functions = [named("reads", [load]), named("writes", [store]), named("plain", [])];

  it("do what any function that is a value does", () => {
    const makes = named("makes", [functionValue("reads")]);
    const calls = { writes: FRAME_AND_PROPERTIES, throws: true, creates: true, runsClosures: true };
    expect(told([...functions, makes], anyMethod)).toEqual(
      does({ ...calls, reads: ["call frame", "cell", ...PROPERTIES] }),
    );
    expect(told([...functions, makes], anyMethod, { ...KNOWN, hasAllClosures: false })).toBeUndefined();
    expect(told([makes], anyMethod), "a value whose function is not there").toBeUndefined();
  });

  it("include getters and setters, where the program has one", () => {
    const get = operation("js.object.get", 1, 2, 1);
    const makes = named("makes", [functionValue("writes")]);
    const accessors = { ...KNOWN, hasAccessors: true };
    expect(told([...functions, makes], get)).toEqual(does({ reads: PROPERTIES, throws: true }));
    expect(told([...functions, makes], get, accessors)?.writes).toEqual(["cell"]);
    expect(told([...functions, makes], get, accessors)?.runsClosures).toBe(true);
    expect(told(functions, operation("js.object.has", 1, 2), accessors)).toEqual(does({ reads: PROPERTIES }));
  });

  it("include the `valueOf` of a new array length, unless the key is another one", () => {
    const makes = named("makes", [functionValue("writes")]);
    const runs = (symbol: string, name?: string) =>
      told([...functions, makes], operation(symbol, 1, 2, 3, 1), KNOWN, name === undefined ? [] : key(2, name))!
        .runsClosures;
    for (const symbol of ["js.object.set", "js.object.define-data"])
      expect([runs(symbol), runs(symbol, "length"), runs(symbol, "x")], symbol).toEqual([true, true, false]);
  });

  it("are written on an operation too, where it may run code of the program", () => {
    const makes = named("makes", [functionValue("writes")]);
    const caller = named("caller", [operation("js.object.define-data", 1, 2, 3, 1), operation("js.object.has", 1, 2)]);
    const [defines, has] = describeCalls([...functions, makes, caller], KNOWN).at(-1)!.blocks[0]!.instrs;
    expect([effectsOf(defines!).writes, (has as IrInstrCall).effects]).toEqual([
      new Set(["cell", ...PROPERTIES]),
      undefined,
    ]);
  });
});

describe("#9857 — a call that says what it does", () => {
  const saying = (effects: Partial<IrCallEffects>) => ({ ...callOf("f"), effects: does(effects) });
  const conflict = (a: IrInstr, b: IrInstr) => effectsConflict(effectsOf(a), effectsOf(b));

  it("retains the columns and updates nested effect flags without mutating the input (#10325)", () => {
    const leaf = named("leaf", []);
    const direct = callOf("leaf");
    const unknown = callOf("missing");
    const fn = named("loop", [whileLoop([], 1, [direct, unknown])]);
    const packed = readingOf(fn);
    const [, nested, other] = packed.inOrder();
    const flags = Part.hasEffect | Part.readsAnyMemory | Part.writesAnyMemory;
    expect(packed.flagsOf(nested!) & flags).toBe(flags);
    const [same, annotated] = describeCalls([leaf, fn], KNOWN);
    expect(same).toBe(leaf);
    expect(annotated).not.toBe(fn);
    expect(readingOf(annotated!)).toBe(packed);
    expect(packed.flagsOf(nested!) & flags).toBe(0);
    expect(packed.sources[nested!]).toEqual({ ...direct, effects: does({}) });
    expect(packed.sources[other!]).toBe(unknown);
    expect(readingOf(fn).sources[nested!]).toBe(direct);
    expect(readingOf(fn).flagsOf(nested!) & flags).toBe(flags);
    expect(direct.effects).toBeUndefined();
  });

  it("leaves unannotated and suspending callers alone (#10325)", () => {
    const leaf = named("leaf", []);
    const unknown = named("unresolved", [callOf("missing")]);
    const suspended = named("suspended", [callOf("leaf")], { funcKind: "generator" });
    const functions = [leaf, unknown, suspended];
    expect(describeCalls(functions, KNOWN)).toBe(functions);
  });

  it("is dropped, kept and moved by that", () => {
    expect(
      [saying({ reads: ["cell"], creates: true }), saying({}), callOf("f")].map((i) => isSideEffecting(i)),
    ).toEqual([false, false, true]);
    expect([saying({ throws: true }), saying({ writes: ["cell"] })].every((i) => isSideEffecting(i))).toBe(true);
    expect(conflict(saying({ reads: ["cell"] }), store)).toBe(true);
    expect(conflict(saying({ reads: ["capture"] }), store)).toBe(false);
  });

  it("reads an element of a record of the realm before another replaces it (#10020)", () => {
    const element = operation("js.closure.argument", 1, 2);
    expect(conflict(element, operation("js.object.promise-record-set", 1, 2, 3))).toBe(true);
    expect(conflict(element, store)).toBe(false);
  });
});

describe("#9857 — compiled programs answer what JavaScript answers", () => {
  itAnswersLikeJavaScript({
    "a getter that counts its reads": `
      let count = 0; const o = { get x() { count++; return count; } };
      export function run(n) { let s = o.x + o.x * 10; o.x; if (n > 2) s += o.x * 100; return s * 1000 + count; }`,
    "a getter added while the program runs": `
      let hits = 0;
      function add(o) { Object.defineProperty(o, "x", { get() { hits++; return hits; } }); }
      export function run(n) { const o = { x: 7 }; let s = o.x + o.x; const p = {}; add(p); s = s * 10 + p.x; s = s * 10 + p.x; return s * n + hits; }`,
    "a getter behind a descriptor made step by step": `
      let hits = 0; const d = { x: { configurable: true } }; d.x.get = function () { hits++; return hits + this.y; };
      function A(y) { this.y = y; } Object.defineProperties(A.prototype, d);
      export function run(n) { const a = new A(n); return a.x * 100 + a.x * 10 + hits; }`,
    "a function that changes a variable between two reads, three calls away": `
      let g = 1; function c() { g += 1; } function b() { c(); } function a(k) { if (k > 0) a(k - 1); else b(); }
      function read() { return g; }
      export function run(n) { const x = read(); a(n); const y = read(); return x * 100 + y * 10 + read(); }`,
    "a property written behind a call": `
      function put(o, v) { o.v = v; } function twice(o, v) { put(o, v); put(o, v + 1); }
      export function run(n) { const o = { v: n }; const p = o; let s = o.v; twice(p, n + 5); s = s * 10 + o.v; return s * 10 + o.v; }`,
    "elements and the length of an array behind calls": `
      function grow(a, v) { a.push(v); } function total(a) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s; }
      export function run(n) { const a = [1, 2]; let s = total(a); grow(a, n); s = s * 10 + total(a); a[0] = 9; return s * 10 + total(a) + a.length; }`,
    "calls whose result nobody reads": `
      let g = 0; function plain(x) { return x * 2; } function sets(x) { g += x; return x; } function fails(x) { if (x > 2) throw new Error("no"); return x; }
      export function run(n) { let s = 0; plain(n); sets(n); try { fails(n); s = 1; } catch (e) { s = 2; } return s * 100 + g; }`,
    "an unread property of nothing": `
      function peek(o) { return o.x; }
      export function run(n) { let s = 0; try { peek(n > 2 ? null : { x: 1 }); s = 1; } catch (e) { s = e instanceof TypeError ? 2 : 3; } return s; }`,
    "two results that are different objects": `
      function make(x) { return { x }; } function same(o) { return o; }
      export function run(n) { const a = make(n), b = make(n); a.x++; const c = same(a), d = same(a); d.x++; return (a === b ? 1 : 0) + (c === d ? 10 : 0) + b.x * 100 + c.x * 1000; }`,
    "a call repeated in an arm": `
      function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
      export function run(n) { const a = fib(n + 9); const b = n > 2 ? fib(n + 9) : 0; return a * 100 + b; }`,
    "a call repeated in the condition of a loop": `
      function odd(n) { return n === 0 ? false : !odd(n - 1); }
      export function run(n) { const a = odd(n); let s = 0; while (odd(n)) { s++; if (s > 5) break; } return s * 10 + (a ? 1 : 0); }`,
    "a call repeated in the condition of a do loop": `
      function odd(n) { return n === 0 ? false : !odd(n - 1); }
      export function run(n) { const a = odd(n); let s = 0; do { s++; } while (s < 5 && odd(n)); for (let i = 0; odd(n) && i < 3; i++) s += 10; return s * 10 + (a ? 1 : 0); }`,
    "arms that make texts, repeated": `
      function size(s, k) { return k > 0 ? size(s, k - 1) : s.length; }
      export function run(n) { const c = n > 2; const a = c ? size("abc" + n, n) : 1; const b = c ? size("abc" + n, n) : 1; return a * 10 + b; }`,
    "a valueOf that runs for a new length": `
      let g = 0; const len = { valueOf() { g++; return 1; } };
      export function run(n) { const a = [1, 2, 3]; const before = g; a.length = len; return (g > before ? 1 : 0) * 10 + a.length + n; }`,
    "callbacks that write what the caller reads": `
      export function run(n) { let seen = 0; const o = { v: 1 }; const each = (f) => { f(1); f(n); };
        const a = seen; each((x) => { seen += x; o.v *= 2; }); const b = seen; each((x) => { seen += x; }); return a * 100 + b * 10 + seen + o.v * 1000; }`,
    "arguments and new.target of calls in a row": `
      function count() { return arguments.length; } function K() { this.t = new.target === undefined ? 0 : 1; }
      function me() { "use strict"; return this === undefined ? 1 : this.v; }
      export function run(n) { const a = count(1, 2); const k = new K(); const b = count(n); const o = { v: n, me }; return a * 1000 + k.t * 100 + b * 10 + o.me() + me(); }`,
    "arguments of generators, read by number and by name": `
      const texts = []; const show = (...a) => { texts.push(a.length); };
      const o = { *method(a) { yield arguments.length * 100 + arguments[0] * 10 + arguments[1]; show(1, 2, 3); yield a + arguments[2] + arguments.length; } };
      function* plain() { yield arguments[1]; yield arguments.length + arguments[0]; } class C { static *made() { yield arguments[0] * 10 + arguments.length; } }
      export function run(n) { let s = 0; for (const v of o.method(n, 2, 3)) s = s * 1000 + v; for (const v of plain(n, 5)) s = s * 10 + v; for (const v of C.made(n)) s += v; return s + texts[0]; }`,
    "arguments past the parameters, after a call in a default": `
      function more() { return arguments.length; }
      function f(a, b = more(1, 2, 3)) { let s = 0; for (let i = 0; i < arguments.length; i++) s = s * 10 + arguments[i]; return s * 10 + b; }
      export function run(n) { return f(n) * 100000 + f(n, 2, 4, 5); }`,
    "a setter that changes another property": `
      const o = { a: 1, b: 1, set both(v) { this.a = v; this.b = v; } };
      export function run(n) { let s = o.a + o.b; o.both = n; s = s * 10 + o.a + o.b; o.both = n + 1; return s * 10 + o.a; }`,
    "a prototype that gets a property between two reads": `
      class A { constructor() { this.k = 1; } } function look(o) { return o.late === undefined ? 0 : o.late; }
      export function run(n) { const a = new A(); delete A.prototype.late; const x = look(a); A.prototype.late = n; return x * 10 + look(a); }`,
    "the size of a map, read twice around a change": `
      function size(m) { return m.size; }
      export function run(n) { const m = new Map(); let s = size(m); m.set(n, n); s = s * 10 + size(m); m.set(n + 1, n); return s * 10 + size(m); }`,
  });
});
