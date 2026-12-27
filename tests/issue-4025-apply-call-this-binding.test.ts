// #4025 — `f.call(thisArg)` / `f.apply(thisArg)` dropped the receiver whenever
// the receiver's static type was not PROVABLY non-nullish.

import { describe, expect, it } from "vitest";
import { compile, wrapCompiledExports } from "../src/index.js";
import { assertEquivalent } from "./equivalence/helpers.js";

const O_DECL = `interface O { x: number }\n`;

async function answerOf(source: string): Promise<unknown> {
  const result = await compile(source, { fileName: "test.ts" });
  expect(result.success, result.errors.map(({ message }) => message).join("; ")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
  return (wrapCompiledExports(result, instance).test as () => unknown)();
}

describe("#4025 — `.call`/`.apply` install the receiver for statically-unprovable receivers", () => {
  it("call(o) — object-literal receiver behind `any`, `this.x` reads the receiver's field", async () => {
    const value = await answerOf(
      O_DECL +
        `function g() { return (this as any).x; }
         export function test() { const t: O = { x: 42 }; const o: any = t; return g.call(o); }`,
    );
    expect(value).toBe(42);
  });

  it("call(o) — receiver identity survives (`g.call(o) === o`)", async () => {
    const value = await answerOf(
      O_DECL +
        `function g() { return this; }
         export function test() { const t: O = { x: 42 }; const o: any = t; return (g.call(o) as any) === o ? 1 : 0; }`,
    );
    expect(value).toBe(1);
  });

  it("apply(o) — no argv array", async () => {
    const value = await answerOf(
      O_DECL +
        `function g() { return (this as any).x; }
         export function test() { const t: O = { x: 42 }; const o: any = t; return g.apply(o); }`,
    );
    expect(value).toBe(42);
  });

  it("apply(o, []) — empty argv array", async () => {
    const value = await answerOf(
      O_DECL +
        `function g() { return (this as any).x; }
         export function test() { const t: O = { x: 42 }; const o: any = t; return g.apply(o, []); }`,
    );
    expect(value).toBe(42);
  });

  it("apply(o, [a]) — receiver AND positional arg both land", async () => {
    const value = await answerOf(
      O_DECL +
        `function g(a: number) { return (this as any).x + a; }
         export function test() { const t: O = { x: 42 }; const o: any = t; return g.apply(o, [5]); }`,
    );
    expect(value).toBe(47);
  });

  it("apply(o, [a, b]) — argument order preserved", async () => {
    const value = await answerOf(
      O_DECL +
        `function g(a: number, b: number) { return (this as any).x + a * 10 + b; }
         export function test() { const t: O = { x: 0 }; const o: any = t; return g.apply(o, [1, 2]); }`,
    );
    expect(value).toBe(12);
  });

  it("call(o) — constructor-function (`new O()`) receiver", async () => {
    const value = await answerOf(
      `function O(this: any) { this.x = 42; }
       function g() { return (this as any).x; }
       export function test() { const o = new (O as any)(); return g.call(o); }`,
    );
    expect(value).toBe(42);
  });

  it("call(o) — class-instance receiver behind `any`", async () => {
    const value = await answerOf(
      `class C { x = 42; }
       function g() { return (this as any).x; }
       export function test() { const c = new C(); const o: any = c; return g.call(o); }`,
    );
    expect(value).toBe(42);
  });

  it("two calls with different receivers — the ambient `this` is restored between them", async () => {
    const value = await answerOf(
      O_DECL +
        `function g() { return (this as any).x; }
         export function test() {
           const a: O = { x: 1 };
           const b: O = { x: 20 };
           const ra: any = a;
           const rb: any = b;
           return g.call(ra) + g.call(rb) * 10 + g.call(ra) * 100;
         }`,
    );
    expect(value).toBe(1 + 200 + 100);
  });

  // ---- Regression guard: the statically-known receiver path already worked.
  it("call(o) — statically-typed receiver (the pre-existing working path)", async () => {
    const value = await answerOf(
      O_DECL +
        `function g() { return (this as any).x; }
         export function test() { const o: O = { x: 42 }; return g.call(o); }`,
    );
    expect(value).toBe(42);
  });

  // Module code is strict: a nullish receiver is `this` as it is.
  const NULLISH_PROBE = `function g() { return this === undefined ? 1 : 0; }\n`;

  it("call(null) — `this` is null, no trap", async () => {
    const value = await answerOf(NULLISH_PROBE + `export function test() { return g.call(null); }`);
    expect(value).toBe(0);
  });

  it("call(undefined) — `this` stays undefined, no trap", async () => {
    const value = await answerOf(NULLISH_PROBE + `export function test() { return g.call(undefined); }`);
    expect(value).toBe(1);
  });

  it("call(o) where `o: any` holds null at runtime", async () => {
    const value = await answerOf(NULLISH_PROBE + `export function test() { const o: any = null; return g.call(o); }`);
    expect(value).toBe(0);
  });

  it("call(o) where `o: any` holds undefined at runtime", async () => {
    const value = await answerOf(
      NULLISH_PROBE + `export function test() { const o: any = undefined; return g.call(o); }`,
    );
    expect(value).toBe(1);
  });

  it("apply(null) / no-arg call()", async () => {
    const viaApply = await answerOf(NULLISH_PROBE + `export function test() { return g.apply(null); }`);
    const viaBare = await answerOf(NULLISH_PROBE + `export function test() { return g.call(); }`);
    expect(viaApply).toBe(0);
    expect(viaBare).toBe(1);
  });
});

describe("#4025 — agrees with real JS", () => {
  it("call(o) with an `any` receiver — receiver identity", async () => {
    await assertEquivalent(
      `interface O { x: number }
       function g() { return this; }
       export function test() { const t: O = { x: 42 }; const o: any = t; return (g.call(o) as any) === o ? 1 : 0; }`,
      [{ fn: "test", args: [] }],
    );
  });

  it("apply(o, [a]) with an `any` receiver — field read plus argument", async () => {
    await assertEquivalent(
      `interface O { x: number }
       function g(a: number) { return (this as any).x + a; }
       export function test() { const t: O = { x: 42 }; const o: any = t; return g.apply(o, [5]); }`,
      [{ fn: "test", args: [] }],
    );
  });
});
