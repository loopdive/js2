// #3132 S2a — bounded async-generator CLASS METHOD drive (standalone).
//
// A class method `async *m() { … }` whose body never touches `this`/`super`/
// `arguments` routes through the same driven native producer as function
// declarations/expressions (`emitAsyncGenerator`), instead of the legacy
// eager-buffer HOST runtime — dropping the `__gen_*`/`__create_async_generator`
// import leak (the `method:zero-yield` bucket alone is 1,725 corpus files).
// Receiver-touching bodies keep the legacy path (correct-or-legacy).

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

async function compileStandalone(source: string) {
  const result = await compile(source, {
    fileName: "test.ts",
    target: "standalone",
    skipSemanticDiagnostics: true,
  });
  expect(result.errors ?? []).toEqual([]);
  return result;
}

function genImportNames(result: { imports?: { name?: string; field?: string }[] }): string[] {
  return (result.imports ?? [])
    .map((i) => String(i.name ?? i.field ?? ""))
    .filter((n) => /__gen_|__create_generator|__create_async_generator/.test(n));
}

describe("#3132 S2a — bounded async-gen class-method drive", () => {
  it("zero-yield instance method compiles host-free", async () => {
    const r = await compileStandalone(`
      class C { async *m() {} }
      function go() { new C().m(); }
      export function test() { go(); return 1; }
    `);
    expect(genImportNames(r)).toEqual([]);
  });
});

describe("#3132 S2 — receiver threading + object-literal async-gen method drive", () => {
  it("a drivable-method-only module keeps the native $Promise carrier — fully host-free", async () => {
    // (#3132 S2 lockstep) The pre-pass (`import-collector.ts`) now judges
    // drivable methods drivable, so the module keeps the carrier ON and even
    // the `Promise_resolve`/`Promise_reject`/`__get_caught_exception` residue
    // disappears — zero imports.
    const r = await compileStandalone(`
      let n = 0;
      class C { v = 9; async *m() { yield this.v; } }
      function go() {
        var it = new C().m();
        async function fn() { for await (const v of it) { n += v; } }
        fn();
      }
      export function test() { go(); return n; }
    `);
    expect((r.imports ?? []).map((i) => String(i.name ?? ""))).toEqual([]);
  });
});
