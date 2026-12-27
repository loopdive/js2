// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #5163 — statements that write a property or an element (`o.x += 1`, `a[i]++`) and chained assignments. What goes wrong
// silently in them is the order:
//
//   1. the old value is READ BEFORE the RHS is evaluated (ES §13.15.2), so
//      `o.x += f(o)` where `f` mutates `o.x` must write oldRead + rhs;
//   2. a receiver and an index are each evaluated EXACTLY ONCE and reused for
//      both the read and the write, so `a[g()] += h()` calls `g` once;
//   3. a chained assignment evaluates its RHS once and stores THAT value into
//      every target — never a re-read of the inner target.
//
// The order is observed by counting calls, and every answer is Node's.

import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

/** The program's `test` answers `expected` for `args`, in js2 and in Node. */
async function expectAnswer(source: string, args: unknown[], expected: unknown): Promise<void> {
  expect(await bothAnswers(source, "test", args)).toEqual({ js2: expected, node: expected });
}

// ---------------------------------------------------------------------------
// S1 — property compound assign + property ++/--
// ---------------------------------------------------------------------------

describe("#5163 S1 — property compound assign and ++/--", () => {
  it("a property compound inside a loop body", async () => {
    await expectAnswer(
      `export function test(n: number): number {
         const o = { x: 0 };
         for (let i = 0; i < n; i++) { o.x += 2; }
         return o.x;
       }`,
      [5],
      10,
    );
  });

  // THE ordering case. `f` mutates `o.x` while computing the RHS, so the two
  // possible lowerings give different answers:
  //   read-then-rhs (correct, ES §13.15.2): o.x = 1 + 100 = 101
  //   rhs-then-read (wrong):                o.x = 50 + 100 = 150
  const READ_BEFORE_RHS = `
function f(o: { x: number }): number {
  o.x = 50;
  return 100;
}
export function test(): number {
  const o = { x: 1 };
  o.x += f(o);
  return o.x;
}`;

  it("`o.x += f(o)` where f mutates o.x — the write is oldRead + rhs, not rhs applied to the new read", async () => {
    await expectAnswer(READ_BEFORE_RHS, [], 101);
  });

  // The receiver is a CALL, so evaluating it twice is observable.
  const RECEIVER_ONCE = `
function recv(holder: { x: number }, log: { v: number }): { x: number } {
  log.v += 1;
  return holder;
}
export function test(): number {
  const holder = { x: 0 };
  const log = { v: 0 };
  recv(holder, log).x += 1;
  return holder.x * 10 + log.v;
}`;

  it("the receiver of a property compound is evaluated exactly once", async () => {
    // 11 = the field was incremented once (1) AND recv ran once (1). A second
    // receiver evaluation would read 12.
    await expectAnswer(RECEIVER_ONCE, [], 11);
  });

  // `o.x++;` and `++o.x;` differ only in the value they PRODUCE. In statement
  // position that value is discarded, so the two must be indistinguishable.
  it("`o.x++;` and `++o.x;` are identical in statement position", async () => {
    const postfix = `export function test(): number { const o = { x: 5 }; o.x++; return o.x; }`;
    const prefix = `export function test(): number { const o = { x: 5 }; ++o.x; return o.x; }`;
    await expectAnswer(postfix, [], 6);
    await expectAnswer(prefix, [], 6);
  });
});

// ---------------------------------------------------------------------------
// S2 — element compound assign + element ++/--
// ---------------------------------------------------------------------------

describe("#5163 S2 — element compound assign and ++/--", () => {
  it("an element compound inside a loop body", async () => {
    await expectAnswer(
      `export function test(n: number): number {
         const a = [0, 0, 0, 0];
         for (let i = 0; i < n; i++) { a[i] += i; }
         return a[0] + a[1] + a[2] + a[3];
       }`,
      [4],
      6,
    );
  });

  // Receiver, index and RHS are all side-effecting: this pins BOTH that each is
  // called exactly once AND the order they run in (recv, idx, read, rhs).
  const ELEM_ORDER = `
function g(log: { v: number }): number {
  log.v = log.v * 10 + 1;
  return 1;
}
function h(log: { v: number }): number {
  log.v = log.v * 10 + 2;
  return 5;
}
export function test(): number {
  const log = { v: 0 };
  const arr = [10, 20, 30];
  arr[g(log)] += h(log);
  return log.v;
}`;

  it("`a[g()] += h()` — index then RHS, each evaluated exactly once", async () => {
    // `12` = g ran once (digit 1), then h ran once (digit 2). A second call of
    // either would show as an extra digit; the wrong order would read `21`.
    await expectAnswer(ELEM_ORDER, [], 12);
  });

  it("`a[g()] += h()` stores the value the single read and single RHS produced", async () => {
    const source = `
function g(log: { v: number }): number {
  log.v += 1;
  return 1;
}
export function test(): number {
  const log = { v: 0 };
  const arr = [10, 20, 30];
  arr[g(log)] += 5;
  return arr[1] * 10 + log.v;
}`;
    // arr[1] = 20 + 5 = 25, and g ran once → 251.
    await expectAnswer(source, [], 251);
  });

  // Past the end the read answers `undefined`, the sum is NaN, and the store grows the array.
  it("out-of-bounds `a[i] += 1`", async () => {
    const source = `export function test(i: number): number {
      const a = [1, 2];
      a[i] += 1;
      return a[i];
    }`;
    await expectAnswer(source, [5], NaN);
    await expectAnswer(source, [0], 2);
  });
});

// ---------------------------------------------------------------------------
// S3 — chained assignment
// ---------------------------------------------------------------------------

describe("#5163 S3 — chained assignment statements", () => {
  it("a chained assignment inside a loop body", async () => {
    await expectAnswer(
      `export function test(n: number): number {
         let a = 0;
         let b = 0;
         for (let i = 0; i < n; i++) { a = b = i; }
         return a * 10 + b;
       }`,
      [4],
      33,
    );
  });

  // The RHS is side-effecting, so evaluating it once per target would be
  // visible — and both targets must receive the value it produced.
  const CHAIN_ONCE = `
function e(box: { n: number }): number {
  box.n += 1;
  return 9;
}
export function test(): number {
  const box = { n: 0 };
  let a = 0;
  let b = 0;
  a = b = e(box);
  return a * 100 + b * 10 + box.n;
}`;

  it("`a = b = e()` evaluates e once and gives both targets its value", async () => {
    // a=9, b=9, calls=1 → 9*100 + 9*10 + 1 = 991. Evaluating the RHS once per
    // target would read 992.
    await expectAnswer(CHAIN_ONCE, [], 991);
  });

  it("a string chain", async () => {
    const source = `export function test(): string { let a = ""; let b = ""; a = b = "z"; return a + b; }`;
    await expectAnswer(source, [], "zz");
  });

  it("a three-target string chain", async () => {
    const source = `export function test(): string {
      let a = "";
      let b = "";
      let c = "";
      a = b = c = "z";
      return a + b + c;
    }`;
    await expectAnswer(source, [], "zzz");
  });
});

describe("#5163 — a property with accessors", () => {
  it("`+=` reads through the getter and writes through the setter", async () => {
    const source = `
class Acc {
  v = 0;
  get x(): number { return this.v; }
  set x(n: number) { this.v = n * 2; }
  bump(): number { this.x += 1; return this.v; }
}
export function test(): number {
  const a = new Acc();
  return a.bump();
}`;
    await expectAnswer(source, [], 2);
  });
});
