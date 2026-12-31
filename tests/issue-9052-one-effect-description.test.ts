// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9052) One description per operation answers every pass: what may be dropped, reused and re-ordered.
import { describe, expect, it } from "vitest";
import { irIntrinsicFuncRef } from "../src/ir/core/callable-bindings.js";
import { touchesMemory } from "../src/ir/analysis/memory-kinds.js";
import { RUNTIME_OPERATIONS } from "../src/ir/analysis/runtime-operations.js";
import { irRuntimeCallableDeclaration } from "../src/ir/runtime/callable-declarations.js";
import type { IrInstr } from "../src/ir/core/nodes.js";
import { effectsConflict, effectsOf, isSideEffecting } from "../src/ir/analysis/effects.js";
import { itAnswersLikeJavaScript } from "./helpers/program-answers.js";

const instr = (kind: string, more: object = {}) => ({ kind, result: 1, ...more }) as unknown as IrInstr;
const operation = (symbol: string) => instr("call", { target: irIntrinsicFuncRef(symbol), args: [] });
const statement = (kind: string, more: object = {}) => instr(kind, { result: null, ...more });

const throwing = instr("string.repeat");
const write = statement("refcell.set");
const read = instr("refcell.get");
const pure = instr("binary");
const jump = statement("br.label");
const conflict = (a: IrInstr, b: IrInstr) => [
  effectsConflict(effectsOf(a), effectsOf(b)),
  effectsConflict(effectsOf(b), effectsOf(a)),
];

describe("#9052 — what may throw", () => {
  it("is kept without a reader, also inside of a value `if`", () => {
    const abort = instr("intrinsic", { id: "js.value.unsupported_at", args: [] });
    for (const kept of [throwing, instr("extern.regex"), abort, operation("js.object.create-array")]) {
      expect(isSideEffecting(kept)).toBe(true);
      expect(isSideEffecting(instr("if", { then: [kept], else: [] }))).toBe(true);
    }
    expect(isSideEffecting(instr("if", { then: [pure], else: [read] }))).toBe(false);
  });

  it("stays in order with writes, jumps and other throws, and lets reads and pure values pass", () => {
    for (const other of [write, jump, throwing, statement("slot.write", { slotIndex: 0 })])
      expect(conflict(throwing, other)).toEqual([true, true]);
    for (const other of [read, pure]) expect(conflict(throwing, other)).toEqual([false, false]);
  });
});

describe("#9052 — runtime operations", () => {
  const known = {
    constant: operation("js.object.is-ordinary-carrier"),
    reads: operation("js.object.inherits"),
    creates: operation("js.object.create-null"),
  };

  it("describes operations that the runtime has, each of which answers a value or writes", () => {
    for (const [symbol, { writes }] of Object.entries(RUNTIME_OPERATIONS)) {
      const results = irRuntimeCallableDeclaration(irIntrinsicFuncRef(symbol))?.results;
      expect(results, symbol).toBeDefined();
      if (!touchesMemory(writes)) expect(results, symbol).toHaveLength(1);
    }
  });

  it("tells what each does, and takes any other call for code it does not see", () => {
    expect(effectsOf(known.constant)).toMatchObject({ reads: new Set(), writes: new Set(), creates: false });
    expect(effectsOf(known.reads)).toMatchObject({ reads: new Set(["object state"]), writes: new Set() });
    expect(effectsOf(known.creates)).toMatchObject({ reads: new Set(), writes: new Set(), creates: true });
    expect(effectsOf(operation("js.object.get"))).toMatchObject({ reads: "any", writes: "any" });
  });

  it.each(["collection-entry", "collection-find", "collection-next", "date-time", "get-prototype-of", "inherits"])(
    "%s reads what an object holds, so a write of a property ends its answer",
    (name) => expect(conflict(operation(`js.object.${name}`), operation("js.object.set"))).toEqual([true, true]),
  );

  it("the receiver a caller left is gone after the next call", () => {
    expect(conflict(operation("js.closure.receiver"), operation("js.object.get"))).toEqual([true, true]);
  });

  it("drops a known one that nothing reads, and keeps the others", () => {
    for (const call of Object.values(known)) expect(isSideEffecting(call)).toBe(false);
    expect(isSideEffecting(operation("js.object.set"))).toBe(true);
  });

  it("a write of an object's property stays behind a read of its state, a store to a variable does not", () => {
    expect(conflict(known.reads, operation("js.object.set"))).toEqual([true, true]);
    expect(conflict(known.reads, write)).toEqual([false, false]);
  });
});

describe("#9052 — compiled programs answer what JavaScript answers", () => {
  itAnswersLikeJavaScript({
    "a store in front of a throw, seen by the catch": `
      let g = 1;
      export function run(n) { let s = ""; try { g = n; s = "ab".repeat(2 - n); g = 50; } catch (e) { g = g + 100; } return g * 10 + s.length; }`,
    "an unused result that throws": `
      export function run(n) { let g = 1; try { "a".repeat(2 - n); g = 2; } catch (e) { g = g + 10; } return g; }`,
    "an array length that is none": `
      export function run(n) { let g = 1; try { new Array(2 - n); g = 2; } catch (e) { g = g + 10; } return g; }`,
    "two unused objects and two that are told apart": `
      export function run(n) { Object.create(null); const a = {}; const b = {}; const c = n > 2 ? a : b; return (a === b ? 1 : 0) + (c === a ? 10 : 20); }`,
    "a prototype that changes between two tests": `
      class A {} class B {}
      export function run(n) {
        const o = new A(); let s = o instanceof A ? 1 : 2;
        if (n > 1) Object.setPrototypeOf(o, B.prototype);
        s = s * 10 + (o instanceof A ? 1 : 2); return s * 10 + (o instanceof B ? 1 : 2);
      }`,
    "a map that changes between two reads": `
      export function run(n) {
        const m = new Map(); m.set(1, n); let s = m.get(1); m.set(1, n + 1); s = s * 10 + m.get(1); s = s * 10 + (m.has(2) ? 1 : 0);
        m.set(2, 5); s = s * 10 + (m.has(2) ? 1 : 0); m.delete(1); return s * 10 + (m.has(1) ? 1 : 0) + m.size;
      }`,
    "a map that grows and shrinks while it is walked": `
      export function run(n) {
        const m = new Map([[1, 1], [2, 2], [3, 3]]); let s = 0;
        for (const [k, v] of m) { s = s * 10 + v; if (k === 1) { m.delete(2); m.set(10 + n, n); } } return s;
      }`,
    "the receiver, read again after a call with another one": `
      const b = { v: 10, get(k) { return this.v + k; } };
      const a = { v: 1, get(k) { const first = this.v; const other = b.get(k); return first * 1000 + other * 10 + this.v; } };
      export function run(n) { a.v = n; return a.get(n) + b.get(1); }`,
    "a built-in that is named only for its property": `
      export function run(n) { const u = Array.prototype[Symbol.unscopables]; return (u.findLast === true ? 1 : 0) + n; }`,
    "a date that is set between two reads": `
      export function run(n) { const d = new Date(5); const s = d.getTime(); d.setTime(n * 7); return s * 100 + d.getTime(); }`,
  });
});
