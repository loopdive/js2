// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #5267 — a no-catch finally must not catch and repeat its own throwing clone.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildImports, wrapCompiledExports } from "../src/runtime.js";

async function run(source: string): Promise<unknown> {
  const result = await compile(source, {
    allowJs: true,
    fileName: "issue-5267.js",
    skipSemanticDiagnostics: true,
    deferTopLevelInit: true,
    target: "standalone",
  });
  expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);
  expect(result.imports).toEqual([]);
  expect(WebAssembly.validate(result.binary)).toBe(true);
  const imports = buildImports(result.imports, undefined, result.stringPool);
  const { instance } = await WebAssembly.instantiate(result.binary, imports);
  imports.setInstance?.(instance);
  imports.setExports?.(instance.exports as Record<string, Function>);
  const exports = instance.exports as Record<string, () => unknown>;
  exports.__module_init?.();
  return exports.probe();
}

const completions = ["normal", "throw", "return", "break", "continue"] as const;

describe("#5267 finally executes once (standalone)", () => {
  for (const completion of completions) {
    for (const throwingFinally of [false, true]) {
      for (const nested of [false, true]) {
        it(`${completion}, ${throwingFinally ? "throwing" : "normal"} finally, ${nested ? "nested-if" : "plain"} exit`, async () => {
          const abrupt = {
            normal: "",
            throw: "throw pending;",
            return: "return 7;",
            break: "break outer;",
            continue: "continue outer;",
          }[completion];
          const transfer = nested ? `if (true) { if (true) { ${abrupt} } }` : abrupt;
          const region = `try { trace = trace * 10 + 1; ${transfer} }
            finally { trace = trace * 10 + 2; ${throwingFinally ? "throw replacement;" : ""} }
            trace = trace * 10 + 3;`;
          // Module-init cases exercise direct statement lowering. Returns
          // necessarily use a function; both routes retain exact effects.
          const body =
            completion === "return"
              ? `function work() { ${region} return 8; } result = work();`
              : completion === "break" || completion === "continue"
                ? `outer: for (var i = 0; i < 1; i++) { ${region} } result = 8;`
                : `${region} result = 8;`;
          const expectedTrace = completion === "normal" && !throwingFinally ? 123 : 12;
          const expectedResult = throwingFinally || completion === "throw" ? 0 : completion === "return" ? 7 : 8;
          const expectedIdentity = throwingFinally ? 2 : completion === "throw" ? 1 : 0;
          expect(
            await run(
              `
            var trace = 0, result = 0, identity = 0;
            var pending = { sentinel: 1 }, replacement = { sentinel: 2 };
            try { ${body} } catch (e) {
              identity = e === replacement ? 2 : e === pending ? 1 : 9;
            }
            export function probe() { return trace * 100 + result * 10 + identity; }
          `,
            ),
          ).toBe(expectedTrace * 100 + expectedResult * 10 + expectedIdentity);
        });
      }
    }
  }

  it("resets on repeated loop entry before a later pending throw", async () => {
    expect(
      await run(
        `
      var trace = 0, identity = 0, sentinel = { sentinel: 1 };
      for (var i = 0; i < 3; i++) {
        try {
          try { if (i === 1) throw sentinel; }
          finally { trace = trace * 10 + i + 1; }
        } catch (e) { if (e === sentinel) identity++; }
      }
      export function probe() { return trace * 10 + identity; }
    `,
      ),
    ).toBe(1231);
  });

  it("nested finalizers each run once and outer replacement preserves identity", async () => {
    expect(
      await run(
        `
      var trace = 0, identity = 0;
      var first = { sentinel: 1 }, inner = { sentinel: 2 }, outer = { sentinel: 3 };
      try {
        try {
          try { trace = 1; throw first; }
          finally { trace = trace * 10 + 2; throw inner; }
        } finally { trace = trace * 10 + 3; throw outer; }
      } catch (e) { identity = e === outer ? 1 : 9; }
      export function probe() { return trace * 10 + identity; }
    `,
      ),
    ).toBe(1231);
  });

  it("recursive calls have independent finally state", async () => {
    expect(
      await run(
        `
      var trace = 0, identity = 0, sentinel = { sentinel: 1 };
      function descend(n) {
        try { if (n > 0) descend(n - 1); }
        finally { trace = trace * 10 + n + 1; throw sentinel; }
      }
      try { descend(2); } catch (e) { identity = e === sentinel ? 1 : 9; }
      export function probe() { return trace * 10 + identity; }
    `,
      ),
    ).toBe(1231);
  });

  it("nested-loop clones retain break/continue depths", async () => {
    expect(
      await run(
        `
      var trace = 0;
      outer: for (var i = 0; i < 2; i++) {
        for (var j = 0; j < 2; j++) {
          try { if (true) { if (true) { break; } } }
          finally { trace = trace * 10 + i + 1; if (i === 0) continue outer; else break outer; }
        }
        trace = 999;
      }
      export function probe() { return trace; }
    `,
      ),
    ).toBe(12);
  });

  for (const finalCompletion of ["return", "break", "continue"] as const) {
    it(`a finally ${finalCompletion} overrides a nested pending throw`, async () => {
      const transfer = finalCompletion === "return" ? "return 7;" : `${finalCompletion} outer;`;
      expect(
        await run(
          `
        var trace = 0, caught = 0, result = 0;
        function work() {
          outer: for (var i = 0; i < 1; i++) {
            try { if (true) { if (true) { trace = 1; throw 9; } } }
            finally { trace = trace * 10 + 2; ${transfer} }
            trace = 999;
          }
          return 8;
        }
        try { result = work(); } catch (e) { caught = 1; }
        export function probe() { return trace * 100 + result * 10 + caught; }
      `,
        ),
      ).toBe(finalCompletion === "return" ? 1270 : 1280);
    });
  }

  it("source names, closure reads and literal direct-eval reads stay visible", async () => {
    // Global module-init eval reads fail on the unchanged baseline too.
    // Function-local bindings exercise the private-slot lookup invariant
    // without depending on that unrelated global-eval capability (#5267 MD).
    expect(
      await run(
        `
      export function probe() {
        var __finally_entered_0 = 4, finally$entered$0 = 5, observed = 0, count = 0;
        var sentinel = { sentinel: 1 };
        var read = function() { return __finally_entered_0 + finally$entered$0; };
        try { try {} finally { count++; observed = read() + eval("__finally_entered_0 + finally$entered$0"); throw sentinel; } }
        catch (e) { if (e !== sentinel) return -1; }
        if (count !== 1) return -2;
        return observed;
      }
    `,
      ),
    ).toBe(18);
  });

  it("a normal finally preserves a pending throw by object identity", async () => {
    expect(
      await run(
        `
      var count = 0, identity = 0, sentinel = { sentinel: 1 };
      try { try { throw sentinel; } finally { count++; } }
      catch (e) { identity = e === sentinel ? 1 : 9; }
      export function probe() { return count * 10 + identity; }
    `,
      ),
    ).toBe(11);
  });

  it("generator IteratorClose happens once after a throwing consumer finally", async () => {
    expect(
      await run(
        `
      var count = 0, closed = 0, identity = 0, sentinel = { sentinel: 1 };
      function* values() { try { yield 1; } finally { closed++; } }
      try { for (var value of values()) { try {} finally { count++; throw sentinel; } } }
      catch (e) { identity = e === sentinel ? 1 : 9; }
      export function probe() { return count * 100 + closed * 10 + identity; }
    `,
      ),
    ).toBe(111);
  });
});

describe("#5267 literal direct-eval source binding privacy", () => {
  for (const suffix of [8, 0]) {
    it(`preserves ${suffix === 8 ? "colliding" : "noncolliding"} parameter in typed and plain JS (standalone)`, async () => {
      // AST literal-eval lowering naturally allocated __finally_ran_8.
      // Keep the observed collision and one noncolliding positive, not a sweep.
      for (const typed of [true, false]) {
        const name = `__finally_ran_${suffix}`;
        const source = `export function probe(${name}${typed ? ": number" : ""})${typed ? ": number" : ""} { try {} finally {} return eval("${name}"); }`;
        const result = await compile(source, {
          ...(typed ? {} : { allowJs: true }),
          fileName: `issue-5267-private.${typed ? "ts" : "js"}`,
          skipSemanticDiagnostics: true,
          target: "standalone",
        });
        expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);
        expect(result.imports).toEqual([]);
        expect(WebAssembly.validate(result.binary)).toBe(true);
        const { instance } = await WebAssembly.instantiate(result.binary, {});
        const exports = wrapCompiledExports(result, instance) as Record<string, (...args: number[]) => unknown>;
        expect(exports.probe(37)).toBe(37);
      }
    });
  }
});
