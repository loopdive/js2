// #6492 round 19 — a residual loss round 18 shipped with.
//
// Round 18 made the harness sandbox share the host `%Promise%`, which is the
// right design, and paid for it with this row, mis-labelled before being measured:
//
//     `built-ins/Promise/any/invoke-resolve.js` was NOT a harness-residue row.
//     The `Promise_resolve` IMPORT re-read `Promise.resolve` off the global at
//     call time, so the classic test262 idiom
//
//         let bound = Promise.resolve.bind(Promise);
//         Promise.resolve = function (...a) { return bound(...a); };
//
//     recursed: the compiled body's `bound(...)` folds back onto the import
//     (the const-alias fold), the import re-read the PATCHED property, and
//     called the override again. Honest lane: `Maximum call stack size
//     exceeded`. Linked lane: the unwind surfaced as `$DONE is not defined`,
//     which is why it read as a harness bug. The import is the compiler's
//     intrinsic `PromiseResolve(%Promise%, x)` — §27.7.5.3 Await reads nothing
//     off the `Promise` object — so it now uses a value captured at module
//     load.
import { describe, expect, it } from "vitest";
import { createHostPromiseBuiltinImport } from "../src/runtime/host-async-imports.js";

const identity = (v: any) => v;

describe("#6492 r19 — Promise_resolve is the intrinsic, not a late property read", () => {
  it("ignores a later `Promise.resolve` override instead of recursing into it", async () => {
    const promiseResolve = createHostPromiseBuiltinImport("Promise_resolve", identity, identity) as (v: any) => any;
    const original = Promise.resolve;
    let overrideCalls = 0;
    try {
      // The exact test262 idiom from `any/invoke-resolve.js`. Before r19 this
      // re-entered the import through the bound alias and blew the stack.
      const bound = original.bind(Promise);
      (Promise as any).resolve = (...args: any[]) => {
        overrideCalls += 1;
        return bound(...args);
      };
      await expect(promiseResolve(7)).resolves.toBe(7);
    } finally {
      (Promise as any).resolve = original;
    }
    expect(overrideCalls).toBe(0);
  });

  it("still assimilates a thenable through the wrap hook", async () => {
    const wrapped = { then: (f: (v: any) => void) => f(42) };
    const promiseResolve = createHostPromiseBuiltinImport("Promise_resolve", () => wrapped, identity) as (
      v: any,
    ) => any;
    await expect(promiseResolve("ignored")).resolves.toBe(42);
  });

  it("returns a real host promise (identity pass-through for an already-native one)", async () => {
    const promiseResolve = createHostPromiseBuiltinImport("Promise_resolve", identity, identity) as (v: any) => any;
    const p = Promise.resolve(1);
    expect(promiseResolve(p)).toBe(p);
  });
});
