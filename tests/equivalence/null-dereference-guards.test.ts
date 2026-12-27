import { describe, it, expect } from "vitest";
import { compileToWasm } from "./standalone-helpers.js";

describe("null dereference guards (#396)", () => {
  it("property access on null struct throws a TypeError", async () => {
    const exports = await compileToWasm(`
      function getObj(): { x: number } | null {
        return null;
      }
      export function main(): number {
        const obj = getObj();
        return obj!.x;
      }
    `);
    expect(() => exports.main!()).toThrow(TypeError);
  });

  it("method call on null class instance throws a TypeError", async () => {
    const exports = await compileToWasm(`
      class Foo {
        getValue(): number { return 42; }
      }
      function getFoo(): Foo | null {
        return null;
      }
      export function main(): number {
        const f = getFoo();
        return f!.getValue();
      }
    `);
    expect(() => exports.main!()).toThrow(TypeError);
  });

  it("array element access on null array throws a TypeError", async () => {
    const exports = await compileToWasm(`
      function getArr(): number[] | null {
        return null;
      }
      export function main(): number {
        const arr = getArr();
        return arr![0];
      }
    `);
    expect(() => exports.main!()).toThrow(TypeError);
  });

  it("chained property access on null intermediate throws a TypeError", async () => {
    const exports = await compileToWasm(`
      class Inner { value: number = 10; }
      class Outer { inner: Inner | null = null; }
      export function main(): number {
        const o = new Outer();
        return o.inner!.value;
      }
    `);
    expect(() => exports.main!()).toThrow(TypeError);
  });

  it("non-null property access still works correctly", async () => {
    const exports = await compileToWasm(`
      class Point {
        x: number;
        y: number;
        constructor(x: number, y: number) {
          this.x = x;
          this.y = y;
        }
      }
      export function main(): number {
        const p = new Point(3, 4);
        return p.x + p.y;
      }
    `);
    expect(exports.main!()).toBe(7);
  });

  it("non-null method call still works correctly", async () => {
    const exports = await compileToWasm(`
      class Adder {
        a: number;
        b: number;
        constructor(a: number, b: number) {
          this.a = a;
          this.b = b;
        }
        sum(): number { return this.a + this.b; }
      }
      export function main(): number {
        const adder = new Adder(10, 20);
        return adder.sum();
      }
    `);
    expect(exports.main!()).toBe(30);
  });

  it("uninitialized class variable property access throws a TypeError", async () => {
    const exports = await compileToWasm(`
      class Config {
        value: number = 99;
      }
      let cfg: Config;
      export function main(): number {
        return cfg.value;
      }
    `);
    expect(() => exports.main!()).toThrow(TypeError);
  });
});
