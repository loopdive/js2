// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";

import { compileAndRun } from "./standalone-helpers.js";

describe("IR slice 4 — class instances behavioural parity (#1169d)", () => {
  it("(a) class with typed fields, constructor, and one method", async () => {
    const source = `
      class Point {
        x: number;
        y: number;
        constructor(x: number, y: number) {
          this.x = x;
          this.y = y;
        }
        sum(): number {
          return this.x + this.y;
        }
      }
      export function run(): number {
        const p = new Point(3, 4);
        return p.sum();
      }
    `;
    const result = await compileAndRun(source, "run", []);
    expect(result).toBe(7);
  });

  it("(b) method calling another method on `this`", async () => {
    const source = `
      class Counter {
        v: number;
        constructor(start: number) { this.v = start; }
        next(): number { return this.v + 1; }
        nextNext(): number { return this.next() + 1; }
      }
      export function run(): number {
        const c = new Counter(10);
        return c.nextNext();
      }
    `;
    const result = await compileAndRun(source, "run", []);
    expect(result).toBe(12);
  });

  it("(c) instance passed as argument to a function", async () => {
    const source = `
      class Box {
        v: number;
        constructor(v: number) { this.v = v; }
      }
      function takeBox(b: Box): number {
        return b.v * 2;
      }
      export function run(): number {
        const b = new Box(21);
        return takeBox(b);
      }
    `;
    const result = await compileAndRun(source, "run", []);
    expect(result).toBe(42);
  });

  it("composition — all three patterns in one program", async () => {
    const source = `
      class V {
        a: number;
        b: number;
        constructor(a: number, b: number) { this.a = a; this.b = b; }
        sum(): number { return this.a + this.b; }
        scaled(k: number): number { return this.sum() * k; }
      }
      function consume(v: V): number {
        return v.scaled(3);
      }
      export function run(): number {
        const v = new V(2, 5);
        return consume(v);
      }
    `;
    const result = await compileAndRun(source, "run", []);
    // (2 + 5) * 3 = 21
    expect(result).toBe(21);
  });
});
