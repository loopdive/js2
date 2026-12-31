// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
type i32 = number;
class St {
  tk: number[];
  pos: i32;
  constructor(t: number[]) { this.tk = t; this.pos = 0; }
}
export function eqLit(s: St): boolean { return s.tk[s.pos] === 40; }
export function neLit(s: St): boolean { return s.tk[s.pos] !== 40; }
export function ltLit(s: St): boolean { return s.tk[s.pos] < 40; }
export function eqExpr(s: St, j: i32): boolean { return s.tk[s.pos] === j + 1; }
export function eqElem(s: St, j: i32): boolean { return s.tk[s.pos] === s.tk[j]; }
export function test(): i32 {
  const s: St = new St([40, 41, 32]);
  let acc: i32 = 0;
  if (eqLit(s)) acc = acc + 1;
  if (neLit(s)) acc = acc + 10;
  if (ltLit(s)) acc = acc + 100;
  if (eqElem(s, 0)) acc = acc + 1000;
  if (eqExpr(s, 39)) acc = acc + 10000;
  return acc;
}
`,
  `
export function dyn(a: any, b: any): boolean { return a === b; }
export function test(): number { return dyn(1, 1) ? 1 : 0; }
`,
  `
type i32 = number;
class St { tk: number[]; constructor(t: number[]) { this.tk = t; } }
export function test(): i32 {
  const s: St = new St([NaN, 0, -0]);
  let acc: i32 = 0;
  if (s.tk[0] === s.tk[0]) acc = acc + 1;      // NaN === NaN  -> false
  if (s.tk[0] !== s.tk[0]) acc = acc + 10;     // NaN !== NaN  -> true
  const n: number = NaN;
  if (n === n) acc = acc + 100;                // false
  if (n !== n) acc = acc + 1000;               // true
  return acc;
}
`,
  `
type i32 = number;
class St { tk: number[]; constructor(t: number[]) { this.tk = t; } }
export function test(): i32 {
  const s: St = new St([0, -0]);
  let acc: i32 = 0;
  if (s.tk[0] === s.tk[1]) acc = acc + 1;      // +0 === -0 -> true
  if (s.tk[0] !== s.tk[1]) acc = acc + 10;     // false
  const p: number = 0;
  const m: number = -0;
  if (p === m) acc = acc + 100;                // true
  if (m === p) acc = acc + 1000;               // true
  return acc;
}
`,
  `
export function test(): number {
  let acc: number = 0;
  if (Object.is(NaN, NaN)) acc = acc + 1;      // true
  if (Object.is(0, -0)) acc = acc + 10;        // false
  return acc;
}
`,
  `
type i32 = number;
class St { tk: number[]; constructor(t: number[]) { this.tk = t; } }
export function test(): i32 {
  const s: St = new St([40, 40, NaN]);
  let acc: i32 = 0;
  if (s.tk[0] == s.tk[1]) acc = acc + 1;       // true
  if (s.tk[2] == s.tk[2]) acc = acc + 10;      // NaN == NaN -> false
  if (s.tk[2] != s.tk[2]) acc = acc + 100;     // true
  return acc;
}
`,
  `
type i32 = number;
class St { tk: number[]; constructor(t: number[]) { this.tk = t; } }
export function test(): i32 {
  const s: St = new St([1.2, 1.8, 1.2]);
  let acc: i32 = 0;
  if (s.tk[0] === s.tk[1]) acc = acc + 1;      // 1.2 === 1.8 -> false
  if (s.tk[0] === s.tk[2]) acc = acc + 10;     // true
  const a: number = 1.5;
  const b: number = 1.9;
  if (a === b) acc = acc + 100;                // false
  return acc;
}
`,
  `
export function test(): number {
  let acc: number = 0;
  const n: number = 1;
  const s: string = "1";
  if ((n as any) === (s as any)) acc = acc + 1;        // === across types -> false
  if ((n as any) == (s as any)) acc = acc + 10;        // == coerces -> true
  if ((n as any) === (true as any)) acc = acc + 100;   // false
  if ((n as any) == (true as any)) acc = acc + 1000;   // true
  return acc;
}
`,
  `
export function cmp(a: number | undefined, b: number | undefined): boolean { return a === b; }
export function test(): number {
  let acc: number = 0;
  if (cmp(1, 1)) acc = acc + 1;
  if (cmp(1, 2)) acc = acc + 10;
  return acc;
}
`,
  `
type i32 = number;
class St { tk: number[]; constructor(t: number[]) { this.tk = t; } }
export function test(): i32 {
  const s: St = new St([1, 2, 3]);
  let acc: i32 = 0;
  if (s.tk[9] === s.tk[8]) acc = acc + 1;     // undefined === undefined -> true
  if (s.tk[9] === 40) acc = acc + 10;         // undefined === 40 -> false (narrowed: NaN === 40, also false)
  if (s.tk[9] !== 40) acc = acc + 100;        // true, on both lowerings
  return acc;
}
`,
  `
export function test(): number {
  let acc: number = 0;
  const a: string = "ab";
  const b: string = "a" + "b";
  if (a === b) acc = acc + 1;
  const t: boolean = true;
  if (t === true) acc = acc + 10;
  if ((a as any) === (b as any)) acc = acc + 100;
  return acc;
}
`,
  `
class C { v: number; constructor(v: number) { this.v = v; } }
export function test(): number {
  let acc: number = 0;
  const x: C = new C(1);
  const y: C = new C(1);
  const z: C = x;
  if (x === y) acc = acc + 1;    // distinct allocations -> false
  if (x === z) acc = acc + 10;   // same reference -> true
  if (x !== y) acc = acc + 100;  // true
  return acc;
}
`,
  `
export function test(): number {
  let acc: number = 0;
  const a: any = new Number(1);
  const b: any = new Number(1);
  if (a === b) acc = acc + 1;    // distinct objects -> false
  if (a === a) acc = acc + 10;   // true
  if (a == 1) acc = acc + 100;   // ToPrimitive -> true
  return acc;
}
`,
];

describe("#3688 shape: the narrowed site emits no boxing and no string compare", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith({ skipSemanticDiagnostics: true }, source, 5, 2, 3);
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
