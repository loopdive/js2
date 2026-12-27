// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 — methods and properties of a function declaration, whatever types it has.
import { describe, expect, it } from "vitest";
import { compile, type CompileResult } from "../src/index.js";

type Target = "standalone" | "gc";

function options(target: Target) {
  return { target, skipSemanticDiagnostics: true, deferTopLevelInit: true } as const;
}

async function run(result: CompileResult, target: Target): Promise<number> {
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  if (target === "standalone") {
    expect(WebAssembly.Module.imports(new WebAssembly.Module(result.binary))).toEqual([]);
  }
  const { instance } = await WebAssembly.instantiate(
    result.binary,
    target === "standalone" ? {} : (result.importObject as WebAssembly.Imports),
  );
  (instance.exports.__module_init as () => void)();
  return (instance.exports.run as () => number)();
}

function memberSource(declaration: string): string {
  return `${declaration}
    subject.equal = function (a, b) { return a === b; };
    export function run(): number { return subject.equal(1, 1) ? 1 : 0; }`;
}

describe("#7106 function-object receivers need no signature evidence", () => {
  for (const target of ["standalone"] as const) {
    for (const [name, declaration] of [
      ["missing parameter and result", "function subject(value) { return arguments[0]; }"],
      ["missing parameter", "function subject(value): number { return arguments[0]; }"],
      ["missing result", "function subject(value: number) { return arguments[0]; }"],
      ["an inferred (IR-owned) signature", "function subject() { return 0; }"],
    ]) {
      it(`a member call on a function with ${name}`, async () => {
        const result = await compile(memberSource(declaration!), options(target));
        expect(await run(result, target)).toBe(1);
      });
    }

    it(`a member write on a function without types`, async () => {
      const result = await compile(
        `function subject(value) { return arguments[0]; }
         subject.extra = 0;
         function write(): void { subject.extra = 7; }
         export function run(): number { write(); return subject.extra === 7 ? 1 : 0; }`,
        options(target),
      );
      expect(await run(result, target)).toBe(1);
    });

    it(`a method of a function has the function as its receiver`, async () => {
      const result = await compile(
        `function subject(value) { return arguments[0]; }
         subject.tag = 5;
         subject.self = function () { return this === subject && this.tag === 5; };
         function probe(): boolean { return subject.self() ? true : false; }
         export function run(): number { return probe() ? 1 : 0; }`,
        options(target),
      );
      expect(await run(result, target)).toBe(1);
    });

    it(`runs a comparison of arrays through methods of a function`, async () => {
      const result = await compile(
        `function assert(mustBeTrue, message) { if (mustBeTrue === true) { return; } throw message; }
         assert._isSameValue = function (a, b) {
           if (a === b) { return a !== 0 || 1 / a === 1 / b; }
           return a !== a && b !== b;
         };
         function compareArray(a, b) {
           if (b.length !== a.length) { return false; }
           for (var i = 0; i < a.length; i++) {
             if (!assert._isSameValue(b[i], a[i])) { return false; }
           }
           return true;
         }
         /** @returns {number} */
         export function run() {
           var r = 0;
           if (compareArray([1, 2, 3], [1, 2, 3])) r += 1;
           if (!compareArray([1, 2], [1, 2, 3])) r += 2;
           if (!compareArray([0], [-0])) r += 4;
           if (compareArray([NaN], [NaN])) r += 8;
           if (!compareArray(["a"], ["b"])) r += 16;
           return r;
         }`,
        { ...options(target), allowJs: true, fileName: "issue-7106-compare-array.js" },
      );
      expect(await run(result, target)).toBe(31);
    });
  }

  it("preserves the prepared call through an explicitly typed target", async () => {
    const result = await compile(
      memberSource("function subject(value: number): number { return value; }"),
      options("standalone"),
    );
    expect(await run(result, "standalone")).toBe(1);
  });

  it("preserves JSDoc parameter and result evidence", async () => {
    const result = await compile(
      memberSource("/** @param {number} value @returns {number} */ function subject(value) { return value; }").replace(
        "export function run(): number",
        "/** @returns {number} */ export function run()",
      ),
      { ...options("standalone"), allowJs: true, fileName: "issue-7106-member-evidence.js" },
    );
    expect(await run(result, "standalone")).toBe(1);
  });
});
