// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Issue #1229 — eval / RegExp performance:
//
//   1. LRU cache in __extern_eval host shim (`src/runtime-eval.ts`):
//      same source → reuse compiled module + instance. Drops cold-compile
//      cost (~150ms) to single-instr-call cost (~10µs) for repeated evals.
//   2. Negative cache for parse failures: same bad source → throw cached
//      SyntaxError without re-running the parser.
//   3. Peephole rewrite in `src/codegen/expressions/calls.ts`:
//      `eval("/" + X + "/")` → `new RegExp(X)` — bypasses the eval pipeline
//      entirely for the test262 BMP-codepoint regex pattern.

import { describe, expect, it } from "vitest";
import { instantiateWithRuntime, compile } from "./equivalence/standalone-helpers.js";

async function compileAndInstantiate(source: string): Promise<Record<string, Function>> {
  const r = await compile(source, { fileName: "test.ts" });
  if (!r.success) {
    throw new Error(`compile failed: ${r.errors[0]?.message ?? "unknown"}`);
  }
  const instance = await instantiateWithRuntime(r);
  return instance.exports as Record<string, Function>;
}

describe("#1229 — eval / RegExp performance", () => {
  describe('Half 3: eval("/" + X + "/") peephole rewrite', () => {
    // Compile-test that the peephole produces a RegExp when the AST shape
    // matches. Verified end-to-end via .source / .flags / .test() on the
    // returned object.

    it("produces a RegExp from `eval('/' + X + '/')` with literal X", async () => {
      const exports = await compileAndInstantiate(`
        export function makeRegex(): any {
          const x: string = "abc";
          return eval("/" + x + "/");
        }
        export function getSource(): any {
          const r: any = makeRegex();
          return r.source;
        }
      `);
      expect((exports.getSource as () => string)()).toBe("abc");
    });

    it("handles dynamic X (variable that varies)", async () => {
      const exports = await compileAndInstantiate(`
        export function makeRegex(s: string): any {
          return eval("/" + s + "/");
        }
        export function checkBoth(): any {
          const r1: any = makeRegex("foo");
          const r2: any = makeRegex("bar");
          return (r1.source === "foo" && r2.source === "bar") ? 1 : 0;
        }
      `);
      expect((exports.checkBoth as () => number)()).toBe(1);
    });

    it("non-matching shape (e.g. eval(literal) without slash fence) still works via fallback", async () => {
      // Plain eval of a numeric expression — peephole shouldn't fire,
      // standard eval pipeline takes over.
      const exports = await compileAndInstantiate(`
        export function plainEval(): any {
          return eval("3 + 4");
        }
      `);
      expect((exports.plainEval as () => number)()).toBe(7);
    });

    it("`eval('/x/' + flag)` (different shape) does NOT match the peephole", async () => {
      // The peephole only fires for the exact shape `'/' + X + '/'`.
      // A regex with flags should fall through to the eval pipeline.
      const exports = await compileAndInstantiate(`
        export function makeWithFlag(): any {
          const x: string = "abc";
          return eval("/" + x + "/" + "i");
        }
        export function getFlag(): any {
          const r: any = makeWithFlag();
          return r.flags;
        }
      `);
      expect((exports.getFlag as () => string)()).toBe("i");
    });
  });
});
