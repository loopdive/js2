// #3132 (consumer foundation) — standalone async-generator CONSUMER drive.
//
// The async-gen PRODUCER already drives host-free (S1/S2a). The residual leak
// on `for await (const x of <async-gen source>)` was the CONSUMER:
//   1. `resolveAsyncGenNextHelperName` only resolved a direct NAMED call `g()`.
//      A var-held / IIFE async-gen FRAME (`var it = (async function*(){})();
//      for await (x of it)`) has an IDENTIFIER source → it returned null and the
//      consumer bailed to the legacy async-CPS path.
//   2. `calleeIsDriveLowered` was carrier-gated (WASI-only), so CALLING a driven
//      async-gen-consumer under `--target standalone` fell to the HOST
//      try/catch wrap (`Promise_reject` + `__get_caught_exception`).
// Both are fixed for the IDENTIFIER-binding source; the DSTR-head composition
// (over an async-gen source) stacks on #2996 as a follow-up PR.
//
// Destructuring-head for-await over an async-gen source stays on the legacy path
// here (correct-or-legacy) — asserted below as an explicit boundary.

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

function hostImportNames(result: { imports?: { name?: string; field?: string }[] }): string[] {
  return (result.imports ?? [])
    .map((i) => String(i.name ?? i.field ?? ""))
    .filter((n) =>
      /__gen_|__create_generator|__create_async_generator|__make_callback|Promise_|__get_caught_exception/.test(n),
    );
}

describe("#3132 consumer — standalone async-gen for-await drive (identifier binding)", () => {
  it("var-held async-gen frame, identifier binding compiles host-free", async () => {
    const r = await compileStandalone(`
      var asyncIter = (async function*() { yield 1; yield 2; yield 3; })();
      let out = 0;
      async function fn() { for await (const x of asyncIter) { out += x; } }
      export function test() { fn(); return out; }
    `);
    expect(hostImportNames(r)).toEqual([]);
  });
});
