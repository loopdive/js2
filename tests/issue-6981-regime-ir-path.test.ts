// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #6981 — `message` of errors, numeric keys, and values of type `any` that get their type from their use.
import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";

async function run(source: string, fn: string, args: unknown[] = []): Promise<unknown> {
  return (await js2Exports(source))[fn]!(...args);
}

describe("#6981 native regime: IR path and direct-path defects", () => {
  it('new Error() without a message inherits %Error.prototype%.message ("")', async () => {
    const src = `
          export function run(): number {
            const e = new Error();
            const t: any = new TypeError();
            let r = 0;
            if (e.message === "") r += 1;
            if (t.message === "") r += 10;
            if (typeof t.message === "string") r += 100;
            if (new RangeError("m").message === "m") r += 1000;
            return r;
          }`;
    expect(await run(src, "run")).toBe(1111);
  });

  // The intrinsic "" default must not shadow the real prototype: writes,
  // deletes and accessor redefinitions on Error.prototype stay observable.
  it("Error.prototype message write / delete / getter stay observable", async () => {
    const written = `
          export function run(): number {
            Error.prototype.message = "changed";
            return new Error().message === "changed" ? 1 : 0;
          }`;
    const deleted = `
          export function run(): number {
            var d = delete (Error.prototype as any).message;
            var e: any = new Error();
            return (d ? 1 : 0) + (e.message === undefined ? 2 : 0);
          }`;
    const getter = `
          export function run(): number {
            Object.defineProperty(Error.prototype, "message", { get() { return "got"; }, configurable: true });
            const e: any = new TypeError();
            return e.message === "got" ? 1 : 0;
          }`;
    const materialized = `
          export function run(): number {
            const p: any = Error.prototype;
            const e: any = new Error();
            return (e.message === "" ? 1 : 0) + (p.message === "" ? 10 : 0);
          }`;
    expect(await run(written, "run")).toBe(1);
    expect(await run(deleted, "run")).toBe(3);
    // An error type's own prototype has its own `message`, "".
    expect(await run(getter, "run")).toBe(0);
    expect(await run(materialized, "run")).toBe(11);
  });

  it("a Set without a type argument", async () => {
    const src = `
          export function empty(): number {
            const s = new Set();
            return s.size;
          }
          export function run(): number {
            const s = new Set();
            s.add("x");
            s.add("y");
            s.add("x");
            if (s.has("x") && s.has("y")) return s.size;
            return 0;
          }`;
    expect(await run(src, "empty")).toBe(0);
    expect(await run(src, "run")).toBe(2);
  });

  it("typeof on a usage-specialized any local reads a boxed tag (fast mode)", async () => {
    const src = `
          export function isNumber(x: number): number {
            let a: any = x;
            if (typeof a === "number") return 1;
            return 0;
          }
          export function isNotString(x: number): number {
            let a: any = x;
            if (typeof a !== "string") return 1;
            return 0;
          }
          export function testNum(): number {
            let a: any = 42;
            if (typeof a === "number") return 1;
            return 0;
          }`;
    expect(await run(src, "isNumber", [42])).toBe(1);
    expect(await run(src, "isNotString", [5])).toBe(1);
    expect(await run(src, "testNum")).toBe(1);
  });

  it("let {} = <number> is coercible", async () => {
    const src = `
          export function test(): number {
            let r = 0;
            try { let o: any = 5; let {} = o; r = 1; } catch (e) { r = (e instanceof TypeError) ? 2 : 3; }
            return r;
          }
          export function field(): number {
            let o: any = 5;
            let { a } = o;
            return a === undefined ? 1 : 0;
          }`;
    expect(await run(src, "test")).toBe(1);
    expect(await run(src, "field")).toBe(1);
  });

  it("a boolean-or-number && / || stored as any keeps its boolean tag", async () => {
    const src = `
          function f(): number { return 5; }
          export function run(): number {
            const x: any = false && f();
            const y: any = true || f();
            const z: any = true && f();
            let r = 0;
            if (typeof x === "boolean") r += 1;
            if (String(x) === "false") r += 10;
            if (typeof y === "boolean") r += 100;
            if (typeof z === "number") r += 1000;
            return r;
          }`;
    expect(await run(src, "run")).toBe(1111);
  });

  it("numeric-key write then read on an any-typed object", async () => {
    const src = `
          export function run(): number {
            const o: any = {};
            o[0] = 42;
            o[1] = "s";
            return (o[0] === 42 ? 1 : 0) + (o[1] === "s" ? 10 : 0);
          }`;
    expect(await run(src, "run")).toBe(11);
  });

  it("numeric-key write then read on an object of the host, of which the program gets a copy", async () => {
    const src = `
      export function test(obj: any): any {
        obj[0] = 42;
        return obj[0];
      }
      export function str(obj: any): any {
        obj[1] = "s";
        return obj[1];
      }`;
    expect(await run(src, "test", [{}])).toBe(42);
    expect(await run(src, "str", [{}])).toBe("s");
  });
});
