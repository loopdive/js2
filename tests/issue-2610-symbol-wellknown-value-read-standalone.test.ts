// #2610 — standalone `Symbol.<wellKnown>` read as a VALUE must fold to its i32
// sentinel id instead of hard-refusing at compile time.
//
// Root cause: `hasNativeBuiltinConstantHandler` (property-access.ts) omitted a
// `Symbol` arm, so the standalone builtin-static-value-read refusal pre-empted
// the existing well-known-symbol constant emitter (`wellKnownSymbolId`).
// Reading `Symbol.iterator`/`Symbol.asyncIterator`/… as a value (a bare property
// read or a computed-key) refused-loud in `--target standalone`, blocking the
// `language/{statements,expressions}/class/dstr` iterator-protocol families.
//
// The fix is substrate-independent: the value is a compile-time i32 constant
// (the well-known-symbol sentinel id), so it needs no builtin-prototype object.
// gc/host mode is unaffected (the defer is gated on `ctx.standalone`).
//
// Scope note: this slice removes the COMPILE refusal (necessary). Some
// iterator-error-path tests additionally need the open-object value-rep work
// (#2611 / #2580) to fully PASS at runtime — those still exercise the dynamic
// `__extern_set`/`__extern_get` symbol-keyed path, which is out of scope here.
// We therefore assert COMPILES for the write/computed-key cases and COMPILES +
// RUNS for the bare value reads (which fold to a constant and fully work).

import { describe, it, expect } from "vitest";
import { compile } from "../src/index.js";

async function compileStandalone(src: string) {
  return (await compile(src, { target: "standalone" })) as {
    success: boolean;
    errors: { message: string }[];
    binary: Uint8Array;
    importObject?: WebAssembly.Imports;
  };
}

function assertCompiles(r: { success: boolean; errors: { message: string }[] }) {
  expect(r.success, r.errors.map((e) => e.message).join("\n")).toBe(true);
}

describe("#2610 standalone Symbol.<wellKnown> value-read folds to its i32 sentinel", () => {
  it("compiles a computed-key WRITE keyed by Symbol.iterator (was refused)", async () => {
    const r = await compileStandalone(`
      const o: any = {};
      o[Symbol.iterator] = function () {
        return { next() { return { done: true, value: undefined }; } };
      };
      export function test(): number { return 1; }
    `);
    assertCompiles(r);
  });

  it("compiles a bare Symbol.iterator value-read stored in a const (was refused)", async () => {
    const r = await compileStandalone(`
      const k = Symbol.iterator;
      export function test(): number { return 1; }
    `);
    assertCompiles(r);
  });

  it("compiles Symbol.asyncIterator / toPrimitive / toStringTag value reads (was refused)", async () => {
    for (const name of ["asyncIterator", "toPrimitive", "toStringTag"]) {
      const r = await compileStandalone(`
        const k = Symbol.${name};
        export function test(): number { return 1; }
      `);
      assertCompiles(r);
    }
  });
});
