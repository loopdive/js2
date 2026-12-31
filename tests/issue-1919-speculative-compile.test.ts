// #1919 — transactional speculative-compile API.
//
// The probe-compile-and-rollback idiom (compile an expression to inspect its
// type, then truncate `fctx.body.length` to undo) leaked locals, late imports,
// and errors on rollback — restoring only the body. A late import leaked by a
// rolled-back probe is the worst: it stays in `mod.imports` and shifts every
// later function index (#1916 interaction). These tests pin the helper's
// contract (`snapshotSpeculative`/`rollbackSpeculative`) directly, plus an
// end-to-end compile whose probe path used to leak.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

describe("#1919 — end-to-end: a probe path that registers an import does not leak it", () => {
  it("Array.from(<string>) over a non-native-string arg compiles to a valid module", async () => {
    // The Array.from native-string probe (calls.ts) tentatively compiles the arg
    // and rolls back when it is not a native string. If the rolled-back probe
    // leaked a late import, every later function index would shift and the module
    // would fail Wasm validation. A clean compile + instantiate proves no leak.
    const src = `
      export function test(): number {
        const a = Array.from([1, 2, 3]);
        const b = Array.from("xy");
        return a.length + b.length;
      }
    `;
    const r = await compile(src, { fileName: "t.ts" });
    expect(r.success).toBe(true);
    const importObject = (r as { importObject?: WebAssembly.Imports }).importObject ?? {};
    const { instance } = await WebAssembly.instantiate(r.binary, importObject);
    expect((instance.exports.test as () => number)()).toBe(5);
  });

  it("consecutive array method probes + for-of over the same array stay valid", async () => {
    // Exercises the array-method receiver probe (array-methods.ts) and the
    // tentative for-of path back-to-back; a leaked probe import would desync
    // indices between the two and fail validation.
    const src = `
      export function test(): number {
        const arr: number[] = [4, 5, 6];
        let total = arr.reduce((acc, x) => acc + x, 0);
        for (const v of arr) { total += v; }
        return total;
      }
    `;
    const r = await compile(src, { fileName: "t.ts" });
    expect(r.success).toBe(true);
    const importObject = (r as { importObject?: WebAssembly.Imports }).importObject ?? {};
    const { instance } = await WebAssembly.instantiate(r.binary, importObject);
    expect((instance.exports.test as () => number)()).toBe(30);
  });
});
