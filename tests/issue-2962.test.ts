// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

/** #2962 — the text of an error: `String(e)`, a template, `e.toString()` and `"x" + e` (§20.5.3.4). */

async function compileStandalone(src: string) {
  const r = await compile(src, { fileName: "test.ts", target: "standalone" });
  expect(r.success, r.success ? undefined : r.errors?.[0]?.message).toBe(true);
  const mod = await WebAssembly.compile(r.binary);
  const imports = WebAssembly.Module.imports(mod);
  const { instance } = await WebAssembly.instantiate(r.binary, {});
  return { instance, imports };
}

describe("#2962 — in-module String(err) per §20.5.3.4 (standalone)", () => {
  it("String(e) renders 'TypeError: boom'", async () => {
    const { instance, imports } = await compileStandalone(`
      export function test(): number {
        try { throw new TypeError("boom"); } catch (e: any) {
          return String(e) === "TypeError: boom" ? 1 : 0;
        }
      }`);
    expect(imports).toHaveLength(0);
    expect((instance.exports.test as () => number)()).toBe(1);
  });

  it("template interpolation renders 'TypeError: boom'", async () => {
    const { instance } = await compileStandalone(`
      export function test(): number {
        try { throw new TypeError("boom"); } catch (e: any) {
          return \`\${e}\` === "TypeError: boom" ? 1 : 0;
        }
      }`);
    expect((instance.exports.test as () => number)()).toBe(1);
  });

  it("explicit e.toString() renders 'Error: m'", async () => {
    const { instance } = await compileStandalone(`
      export function test(): number {
        const e = new Error("m");
        return e.toString() === "Error: m" ? 1 : 0;
      }`);
    expect((instance.exports.test as () => number)()).toBe(1);
  });

  it("string concatenation renders through the error arm", async () => {
    const { instance } = await compileStandalone(`
      export function test(): number {
        try { throw new RangeError("r"); } catch (e: any) {
          return ("got: " + e) === "got: RangeError: r" ? 1 : 0;
        }
      }`);
    expect((instance.exports.test as () => number)()).toBe(1);
  });

  it("argument-less and empty-message errors render the name alone (§20.5.3.4 step 6)", async () => {
    const { instance } = await compileStandalone(`
      export function test(): number {
        const a = String(new Error()) === "Error" ? 1 : 0;
        const b = String(new Error("")) === "Error" ? 1 : 0;
        return a + b;
      }`);
    expect((instance.exports.test as () => number)()).toBe(2);
  });

  it("user Error subclass renders through the shared parent name", async () => {
    const { instance } = await compileStandalone(`
      class MyErr extends Error {}
      export function test(): number {
        try { throw new MyErr("m"); } catch (e: any) {
          return String(e) === "Error: m" ? 1 : 0;
        }
      }`);
    expect((instance.exports.test as () => number)()).toBe(1);
  });

  it("controls: plain object and number stringification are unchanged", async () => {
    const { instance } = await compileStandalone(`
      export function test(): number {
        const o: any = {};
        const n: any = 42;
        return (String(o) === "[object Object]" ? 1 : 0) + (String(n) === "42" ? 1 : 0);
      }`);
    expect((instance.exports.test as () => number)()).toBe(2);
  });
});
