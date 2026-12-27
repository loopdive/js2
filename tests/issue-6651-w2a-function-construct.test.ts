// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#6651, slice W2a) `new` on `Function` reached as a value, as a property of another object or through a variable,
// builds the same ordinary function as `new Function()`. Each check sets one bit, so a failure names its check.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.ts";

type Compiled = { success: boolean; binary: Uint8Array; errors?: unknown; imports?: unknown[] };

async function run(src: string): Promise<{ value: unknown; imports: unknown[] }> {
  const r = (await compile(src, {
    fileName: "t.js",
    allowJs: true,
    target: "standalone",
    skipSemanticDiagnostics: true,
  })) as unknown as Compiled;
  expect(r.success, `compile failed: ${JSON.stringify(r.errors).slice(0, 300)}`).toBe(true);
  const { instance } = await WebAssembly.instantiate(r.binary, {});
  return { value: (instance.exports as { test: () => unknown }).test(), imports: r.imports ?? [] };
}

const REALM = `function mkRealm() { return { global: { Function, Object } }; }
var other = mkRealm().global;`;

describe("#6651 W2a: `new` on `Function` as a value", () => {
  // #8896 gap: `new` on `Function` out of an object throws "new on a built-in function the realm holds".
  it.fails("`new other.Function()` builds an ordinary function", async () => {
    const src = `${REALM}
export function test() {
  var r = 0;
  var C = new other.Function();
  if (typeof C === "function") r |= 1;
  if (typeof C.prototype === "object" && C.prototype !== null) r |= 2;
  if (C.prototype.constructor === C) r |= 4;
  var o = new C();
  if (Object.getPrototypeOf(o) === C.prototype) r |= 8;
  C.prototype = null;
  if (C.prototype === null) r |= 16;
  var D = new other.Function();
  if (D !== C && D.prototype !== null) r |= 32;
  return r;
}`;
    const { value, imports } = await run(src);
    expect(value).toBe(63);
    expect(imports).toEqual([]);
  });

  // #8896 gap: `new` on `Function` out of an object throws "new on a built-in function the realm holds".
  it.fails("aliases of the member (`var OF = other.Function`, `var F = OF`)", async () => {
    const src = `${REALM}
var OF = other.Function;
var F = OF;
export function test() {
  var r = 0;
  var a = new OF();
  if (typeof a === "function" && typeof a.prototype === "object") r |= 1;
  var b = new F();
  if (typeof b === "function" && typeof b.prototype === "object") r |= 2;
  if (Object.getPrototypeOf(new b()) === b.prototype) r |= 4;
  return r;
}`;
    expect((await run(src)).value).toBe(7);
  });

  // #8896 gap: `new` on `Function` out of an object throws "new on a built-in function the realm holds".
  it.fails("constant arguments become parameters and body", async () => {
    const src = `${REALM}
export function test() {
  var add = new other.Function("a", "b", "return a + b;");
  return add(2, 5) === 7 && add.length === 2 ? 1 : 0;
}`;
    expect((await run(src)).value).toBe(1);
  });

  it("a non-%Function% value behind the same spelling keeps ordinary [[Construct]]", async () => {
    const src = `function K() { this.k = 3; }
var holder = { Function: K };
export function test() {
  var o = new holder.Function();
  return o.k === 3 && Object.getPrototypeOf(o) === K.prototype ? 1 : 0;
}`;
    expect((await run(src)).value).toBe(1);
  });

  it("bare \`new Function()\` results construct through a Function-typed binding", async () => {
    const src = `export function test() {
  var r = 0;
  var K = new Function();
  var k = new K();
  if (Object.getPrototypeOf(k) === K.prototype) r |= 1;
  if (k instanceof K) r |= 2;
  return r;
}`;
    expect((await run(src)).value).toBe(3);
  });
});
