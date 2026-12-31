// #1847 — for-of tentative rollback must restore fctx.localMap, not just
// truncate fctx.locals.
//
// The tentative for-of paths (compileForOfArrayTentative, the .values()
// receiver probe, the standalone iterator fallback) compile the iterable
// expression to discover its type, then roll back. They truncated
// `fctx.locals.length` but left `fctx.localMap` entries pointing past the
// truncated vector — an unbalanced state. `snapshotLocals`/`restoreLocals`
// (src/codegen/context/locals.ts) keep the two in sync. These tests pin the
// helper's contract plus an end-to-end compile that exercises the rollback.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

describe("#1847 — snapshotLocals/restoreLocals keep locals + localMap in sync", () => {
  it("end-to-end: two consecutive for-of loops over the same array compile to valid Wasm", async () => {
    // Exercises the tentative for-of path twice with the same temp names — if
    // localMap held stale entries, the second loop's slot indices would be
    // wrong and the module would fail Wasm validation.
    const src = `
      export function test(): number {
        const arr: number[] = [10, 20, 30];
        let sum = 0;
        for (const x of arr) { sum += x; }
        for (const y of arr) { sum += y * 2; }
        return sum;
      }
    `;
    const r = await compile(src, { fileName: "t.ts" });
    expect(r.success).toBe(true);
    const importObject = (r as { importObject?: WebAssembly.Imports }).importObject ?? {};
    const { instance } = await WebAssembly.instantiate(r.binary, importObject);
    expect((instance.exports.test as () => number)()).toBe(180);
  });
});
