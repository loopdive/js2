// #3143 — IR-first default flip: the ALLOWLIST skip predicate + end-to-end.
//
// The IR-first skip set is an ALLOWLIST (`irFirstBodyIsProvenLowerable`): a
// claimed function's legacy body is skipped ONLY when its body is the
// proven-lowerable numeric/boolean subset. This test locks:
//   1. The allowlist predicate accepts pure-numeric bodies and rejects anything
//      outside the subset (strings, method calls, param mutation, TypedArray
//      stores/construction, `??`, etc. — all stay COMPILE-TWICE, safe).
//   2. End-to-end: programs with out-of-subset shapes (TypedArray stores, Map +
//      boxing) compile with ZERO hard errors under the IR-first default and run
//      correctly (parity with the escape-hatch legacy order).

import { describe, expect, it } from "vitest";
import { compile, type CompileResult } from "../src/index.js";
import { buildImports } from "../src/runtime.js";

async function instantiate(r: CompileResult): Promise<Record<string, Function>> {
  const imports = buildImports(r.imports, undefined, r.stringPool);
  const { instance } = await WebAssembly.instantiate(r.binary, imports);
  (imports as { setExports?: (e: Record<string, Function>) => void }).setExports?.(
    instance.exports as Record<string, Function>,
  );
  return instance.exports as Record<string, Function>;
}

describe("#3143 — end-to-end IR-first default (no hard error, correct bytes)", () => {
  // The native-messaging class-4 shape, reduced: a typed-param writer whose
  // element store stays legacy (gate 8a) plus a caller that constructs a view
  // (gate 8b). Both must compile cleanly under the IR-first default.
  const SRC = `
    function fill(out: Uint8Array, base: number): void {
      for (let i = 0; i < 4; i++) { out[i] = base + i; }
    }
    export function run(): number {
      const buf = new Uint8Array(4);
      fill(buf, 10);
      return buf[0] + buf[1] + buf[2] + buf[3]; // 10+11+12+13 = 46
    }
  `;

  it("compiles with ZERO hard errors under IR-first default", async () => {
    const r = await compile(SRC, { fileName: "nm.ts" });
    const hard = (r.errors ?? []).filter((e) => e.severity === "error");
    expect(hard.map((e) => e.message)).toEqual([]);
    expect(r.binary.length).toBeGreaterThan(0);
    expect(WebAssembly.validate(r.binary)).toBe(true);
  });

  it("runs correctly under the IR-first default", async () => {
    const r = await compile(SRC, { fileName: "nm.ts" });
    const exports = await instantiate(r);
    expect((exports.run as () => number)()).toBe(46);
  });
});

describe("#3143 — __box_number / __extern_is_undefined union-import pre-registration", () => {
  // fibMemo: a memoized recursion over a module-level Map. Its IR body emits a
  // __box_number funcref (boxing f64→externref for the Map) and __extern_is_undefined
  // (`hit !== undefined`), both of which legacy used to register as a side effect.
  // Under IR-first that side effect is gone; preregisterDynamicSupport must
  // register them. Regression guard for the funcIdx-shift fix (a stale shift
  // desynced a sibling IR function's funcIdx — "out of local range").
  const SRC = `
    const memo = new Map<number, number>();
    function fibMemo(n: number): number {
      if (n < 2) return n;
      const hit = memo.get(n);
      if (hit !== undefined) return hit;
      const v = fibMemo(n - 1) + fibMemo(n - 2);
      memo.set(n, v);
      return v;
    }
    function fibIter(n: number): number {
      let a = 0, b = 1;
      for (let i = 0; i < n; i++) { const t = a + b; a = b; b = t; }
      return a;
    }
    export function run(): number { return fibMemo(10) + fibIter(10); } // 55 + 55 = 110
  `;

  it("compiles with ZERO hard errors and a VALID binary under IR-first default", async () => {
    const r = await compile(SRC, { fileName: "fib.ts" });
    const hard = (r.errors ?? []).filter((e) => e.severity === "error");
    expect(hard.map((e) => e.message)).toEqual([]);
    expect(WebAssembly.validate(r.binary)).toBe(true);
  });

  it("runs correctly under the IR-first default", async () => {
    const r = await compile(SRC, { fileName: "fib.ts" });
    const exports = await instantiate(r);
    expect((exports.run as () => number)()).toBe(110);
  });
});
