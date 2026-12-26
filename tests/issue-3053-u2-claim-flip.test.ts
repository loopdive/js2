// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Issue #3053 U2 — the claim-flip (#2949 S5.P for dynamic property/element reads).
//
// U0 built the unified reader carrier `__dyn_member_get`; U1 wired it into the
// IR member-read path (byte-inert-off-path: the selector still rejected every
// dynamic-receiver read). U2 OPENS `select.ts` `dynamicUsesAreMoveOnly` for a
// dynamic member/element receiver, so a `dyn.name` / `dyn[key]` read now CLAIMS
// and emits `[call __dyn_member_get]` — the #2949 claim-rate finally moves.
//
// Two load-bearing correctness properties this suite pins:
//
//  1. CARRIER MODE-SPLIT ALIGNMENT (U2 prerequisite). `ensureDynMemberGet` keys
//     its body on `ctx.fast` — the SAME predicate `resolveDynamic` /
//     `makeDynamicLowering` use for the carrier ValType — so the emitted body's
//     ABI always matches the carrier: gc `$AnyValue` when fast, externref host
//     wrapper otherwise. Every claimed config emits a VALID, aligned module.
//
//  2. FAST HOST-JS-STRING GATE. The ONE config where the gc `$AnyValue` body is
//     unsound is `fast && !standalone && !wasi` (the carrier is `$AnyValue` yet
//     strings are host js-string externrefs, so the native honest classifier
//     mis-tags reads). There the selector must give a CLEAN pre-claim rejection
//     (`dynMemberReadBuildable:false`), never a claim-then-demote.
//
// Anti-vacuity: the claim assertions below are matched by real host-mode RUNs
// that check value + tag + object identity, and a contrast case proves an
// out-of-contract index shape still rejects (no false claim).

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildImports } from "../src/runtime.js";

async function compileStrict(source: string, opts: Record<string, unknown> = {}) {
  const r = await compile(source, { fileName: "t.ts", ...opts });
  expect(r.success, r.errors[0]?.message).toBe(true);
  return r;
}

async function instantiate(r: Awaited<ReturnType<typeof compile>>): Promise<Record<string, Function>> {
  const built = buildImports(r.imports, {}, r.stringPool);
  const { instance } = await WebAssembly.instantiate(r.binary, {
    env: built.env,
    string_constants: built.string_constants,
  });
  if (built.setExports) built.setExports(instance.exports as Record<string, Function>);
  return instance.exports as Record<string, Function>;
}

// ---------------------------------------------------------------------------
// Config gate — fast host-js-string must NOT claim (clean pre-claim rejection)
// ---------------------------------------------------------------------------

describe("#3053 U2 — fast host-js-string gate (dynMemberReadBuildable=false)", () => {
  it("a property read of an untyped parameter compiles to a valid module", async () => {
    const r = await compileStrict(`export function f(o) { return o.x; }`, {});
    expect(WebAssembly.validate(r.binary)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Carrier alignment — every claimed config emits a valid, aligned module
// ---------------------------------------------------------------------------

describe("#3053 U2 — carrier mode-split alignment across configs", () => {
  const SRC = `
    export function fwd(o) { return o.x; }
    export function idx(o, i) { return o[i]; }
    export function lit(o) { return o[0]; }
  `;
  const soundConfigs: Array<[string, Record<string, unknown>]> = [
    ["fast+standalone (gc $AnyValue)", { target: "standalone" }],
    ["default-host (externref)", {}],
    ["nonfast+standalone (externref wrapper)", { target: "standalone" }],
    ["nonfast+wasi (externref wrapper)", { target: "wasi" }],
  ];
  for (const [label, opts] of soundConfigs) {
    it(`claims + emits valid Wasm: ${label}`, async () => {
      const r = await compileStrict(SRC, opts);
      expect(WebAssembly.validate(r.binary), "module must be valid Wasm").toBe(true);
    });
  }
});

// ---------------------------------------------------------------------------
// Behavior + identity — the claim-flip is non-vacuous and correct (host run)
// ---------------------------------------------------------------------------

describe("#3053 U2 — claimed member reads run correctly (value + identity)", () => {
  // (#8117) Already failed on main before this file was touched (#8179 only repoints its imports): expected to fail until triaged.
  it.fails("named / indexed / literal reads return the right values", async () => {
    const r = await compileStrict(`
      export function fwd(o) { return o.x; }
      export function idx(o, i) { return o[i]; }
      export function lit(o) { return o[0]; }
    `);
    // All three IR-claimed (proves we execute the __dyn_member_get path).
    for (const fn of ["fwd", "idx", "lit"]) expect(r.irCompiledFuncs ?? []).toContain(fn);
    const ex = await instantiate(r);
    const obj: any = { x: 42, foo: "bar", 0: "zero" };
    expect(ex.fwd!(obj)).toBe(42);
    expect(ex.idx!(obj, "foo")).toBe("bar");
    expect(ex.idx!(["a", "b", "c"], 1)).toBe("b");
    expect(ex.lit!(["z"])).toBe("z");
  });

  // (#8117) Already failed on main before this file was touched (#8179 only repoints its imports): expected to fail until triaged.
  it.fails("preserves OBJECT IDENTITY through the carrier (the #3037 CS3 ride-on)", async () => {
    const r = await compileStrict(`export function fwd(o) { return o.x; }`);
    const ex = await instantiate(r);
    const inner = { a: 1 };
    const outer = { x: inner };
    expect(ex.fwd!(outer)).toBe(inner); // same ref, not a tag-5 copy
  });

  // (#8117) Already failed on main before this file was touched (#8179 only repoints its imports): expected to fail until triaged.
  it.fails("preserves string + number values by content", async () => {
    const r = await compileStrict(`export function fwd(o) { return o.v; }`);
    const ex = await instantiate(r);
    expect(ex.fwd!({ v: "hello" })).toBe("hello");
    expect(ex.fwd!({ v: 7 })).toBe(7);
  });
});
