// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #1169d: classes answer what Node answers.

import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

interface Case {
  name: string;
  source: string;
  fn: string;
  args: ReadonlyArray<string | number | boolean>;
}

const CASES: Case[] = [
  // ---- new + field read ---------------------------------------------------
  {
    name: "new + field read",
    source: `
      class P { x: number; y: number; constructor(x: number, y: number) { this.x = x; this.y = y; } }
      export function f(): number { const p = new P(3, 4); return p.x; }
    `,
    fn: "f",
    args: [],
  },
  {
    name: "new + two field reads summed",
    source: `
      class P { x: number; y: number; constructor(x: number, y: number) { this.x = x; this.y = y; } }
      export function f(): number { const p = new P(3, 4); return p.x + p.y; }
    `,
    fn: "f",
    args: [],
  },
  // ---- new + method call --------------------------------------------------
  {
    name: "new + method call (no args)",
    source: `
      class P {
        x: number;
        y: number;
        constructor(x: number, y: number) { this.x = x; this.y = y; }
        sum(): number { return this.x + this.y; }
      }
      export function f(): number { const p = new P(3, 4); return p.sum(); }
    `,
    fn: "f",
    args: [],
  },
  {
    name: "new + method with arg",
    source: `
      class P {
        x: number;
        constructor(x: number) { this.x = x; }
        plus(y: number): number { return this.x + y; }
      }
      export function f(): number { const p = new P(10); return p.plus(5); }
    `,
    fn: "f",
    args: [],
  },
  // ---- method calling another method on this -----------------------------
  {
    name: "method calls another method on this",
    source: `
      class C {
        a(): number { return this.b() + 1; }
        b(): number { return 41; }
      }
      export function f(): number { const c = new C(); return c.a(); }
    `,
    fn: "f",
    args: [],
  },
  // ---- field write --------------------------------------------------------
  {
    name: "field write then read",
    source: `
      class P { x: number; constructor(x: number) { this.x = x; } }
      export function f(): number { const p = new P(1); p.x = 42; return p.x; }
    `,
    fn: "f",
    args: [],
  },
  // ---- instance passed as argument ---------------------------------------
  {
    name: "instance passed to another IR function",
    source: `
      class P { x: number; constructor(x: number) { this.x = x; } }
      function readX(p: P): number { return p.x; }
      export function f(): number { const p = new P(99); return readX(p); }
    `,
    fn: "f",
    args: [],
  },
  // ---- ternary on method result ------------------------------------------
  {
    name: "ternary on field",
    source: `
      class P { x: number; constructor(x: number) { this.x = x; } }
      export function f(b: boolean): number {
        const p1 = new P(1);
        const p2 = new P(2);
        return b ? p1.x : p2.x;
      }
    `,
    fn: "f",
    args: [true],
  },
  // ---- multiple classes in same file -------------------------------------
  {
    name: "two classes in same file",
    source: `
      class A { v: number; constructor(v: number) { this.v = v; } }
      class B { w: number; constructor(w: number) { this.w = w; } }
      export function f(): number {
        const a = new A(10);
        const b = new B(20);
        return a.v + b.w;
      }
    `,
    fn: "f",
    args: [],
  },
  // ---- class with boolean field -------------------------------------------
  {
    name: "boolean field round-trip",
    source: `
      class Flag { ok: boolean; constructor(ok: boolean) { this.ok = ok; } }
      export function f(b: boolean): boolean { const fl = new Flag(b); return fl.ok; }
    `,
    fn: "f",
    args: [true],
  },
];

describe("#1169d: classes", () => {
  for (const c of CASES) {
    it(c.name, async () => {
      const { js2, node } = await bothAnswers(c.source, c.fn, c.args);
      expect(js2).toEqual(node);
    });
  }
});
