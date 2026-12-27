// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #6983 — prettier/lodash-es regime binaries timed out under `wasm-opt -O4`:
// Binaryen's code-folding compares identical terminating tails pairwise, and
// the generic `__extern_set` dispatcher ends ~4,800 arms with the same
// `i32.const c; global.set G; return`. The finalize-time funnel branches those
// arms to one shared exit block per (G, c). These tests pin that the rewrite
// keeps behavior (including branches that leave the body, which it must shift
// past the new blocks), validates, and lets -O4 finish.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

/** 40 classes + one inherited accessor: `__extern_set` gets ~800 status-write exits. */
function classSetterProgram(): string {
  let src = "";
  for (let i = 0; i < 40; i++) src += `class S${i} { constructor(a) { this.a = a; this.b${i} = a + ${i}; } }\n`;
  src += `Object.defineProperty(S0.prototype, "z", { get: function () { return 1; }, set: function (v) {}, configurable: true });\n`;
  const calls = Array.from({ length: 40 }, (_, i) => `t += put(new S${i}(${i}), "b${i}", ${i});`).join(" ");
  return `${src}function put(o, k, v) { o[k] = v; return o[k]; }\nexport function run() { var t = 0; ${calls} return t; }\n`;
}

describe("#6983 return-tail funnel", () => {
  for (const options of [{ semanticProviders: "native-first" }, { target: "standalone" }] as const) {
    it(`funnels the compiled __extern_set exits (${JSON.stringify(options)})`, async () => {
      const result = await compile(classSetterProgram(), {
        fileName: "m.mjs",
        skipSemanticDiagnostics: true,
        emitWat: true,
        emitWatOnlyFunctions: ["__extern_set"],
        ...options,
      } as never);
      expect(result.success, result.errors?.[0]?.message).toBe(true);
      const lines = result.wat.split("\n").map((line) => line.trim());
      let exits = 0;
      for (let i = 0; i + 2 < lines.length; i++) {
        if (lines[i]!.startsWith("i32.const") && lines[i + 1]!.startsWith("global.set") && lines[i + 2] === "return")
          exits++;
      }
      expect(exits).toBeLessThanOrEqual(2); // one per (status, value), was ~800
      const importObject = (result.importObject ?? {}) as WebAssembly.Imports & {
        __setInstance?: (instance: WebAssembly.Instance) => void;
      };
      const { instance } = await WebAssembly.instantiate(result.binary, importObject);
      importObject.__setInstance?.(instance);
      expect((instance.exports.run as () => number)()).toBe(780);
    }, 120_000);
  }
});
