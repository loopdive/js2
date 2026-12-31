/** #4185: `.call` of a function that is read from a field: `this`, missing and further arguments, an own `call`. */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.ts";

async function runStandalone(source: string): Promise<unknown> {
  const r = await compile(source, { fileName: "t.ts", skipSemanticDiagnostics: true, target: "standalone" });
  expect(r.binary?.length ?? 0).toBeGreaterThan(0);
  const module = await WebAssembly.compile(r.binary as BufferSource);
  expect(WebAssembly.Module.imports(module).length).toBe(0);
  const { exports } = await WebAssembly.instantiate(module, {});
  return (exports as { test?: () => unknown }).test?.();
}

/** The acorn shape: receiver erased through an object field, `.call(this, x)`. */
const DYNAMIC_CALL_SRC = `var holder: any = { update: null, base: 0 };
function readsThis(x) { return this.base + x; }
holder.base = 30;
holder.update = readsThis;
export function test(): number {
  var u = holder.update;
  return u.call(holder, 12);
}`;

describe("#4185 — closure-receiver fast .call arm (standalone)", () => {
  it("passes `this` and the argument", async () => {
    expect(await runStandalone(DYNAMIC_CALL_SRC)).toBe(42);
  });

  it("a missing argument is undefined", async () => {
    const got = await runStandalone(`var holder: any = { f: null };
function two(a, b) { return (a === undefined ? 100 : a) + (b === undefined ? 10 : b); }
holder.f = two;
export function test(): number {
  var u = holder.f;
  return u.call(undefined, 5);
}`);
    expect(got).toBe(15);
  });

  it("over-application drops the extra argument", async () => {
    const got = await runStandalone(`var holder: any = { f: null };
function zero() { return 7; }
holder.f = zero;
export function test(): number {
  var u = holder.f;
  return u.call(undefined, 99);
}`);
    expect(got).toBe(7);
  });

  it("an own `call` property hides that of Function.prototype", async () => {
    const src = `var holder: any = { f: null };
function real(x) { return x + 1; }
real.call = function (a, b) { return 1000 + b; };
holder.f = real;
export function test(): number {
  var u = holder.f;
  return u.call(undefined, 5);
}`;
    expect(await runStandalone(src)).toBe(1005);
  });

  it("a DYNAMICALLY-assigned own `call` property still wins (§10.2 precedence guard)", async () => {
    const got = await runStandalone(`var holder: any = { f: null };
function real(x) { return x + 1; }
holder.f = real;
export function test(): number {
  var u = holder.f;
  u.call = function (a, b) { return 1000 + b; };
  return u.call(undefined, 5);
}`);
    expect(got).toBe(1005);
  });

  it("multi-arg fast path (arity 3 dispatcher)", async () => {
    const got = await runStandalone(`var holder: any = { f: null, tag: 4 };
function threeArgs(a, b, c) { return this.tag * 1000 + a * 100 + b * 10 + c; }
holder.f = threeArgs;
export function test(): number {
  var u = holder.f;
  return u.call(holder, 1, 2, 3);
}`);
    expect(got).toBe(4123);
  });
});
