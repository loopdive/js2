// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9577) The declarations nothing reaches leave a program, and nothing else changes. */
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { withoutUnreachedDeclarations } from "../src/unreached-declarations.js";
import type { CompileOptions } from "../src/index.js";
import { compileMulti, type Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";

const SLOW = 180_000;

/** What is left of each file, without the blanks. */
function left(files: Record<string, string>, entry = "main.js"): Record<string, string> {
  const { sourceFiles, entryFile } = analyzeMultiSource(files, entry, undefined, {
    allowJs: true,
    skipSemanticDiagnostics: true,
  });
  const texts = withoutUnreachedDeclarations(sourceFiles, entryFile);
  for (const [source, text] of texts) expect(text).toHaveLength(source.text.length);
  return Object.fromEntries(
    sourceFiles.map((source) => [source.fileName, (texts.get(source) ?? source.text).replace(/\s+/g, " ").trim()]),
  );
}
const main = (text: string): string => left({ "main.js": text })["main.js"]!;
const module = (text: string, entry: string): string => left({ "m.js": text, "main.js": entry })["m.js"]!;

describe("#9577 what leaves a program", () => {
  it.each([
    ["a function", "function f() {} export const a = g();", "; export const a = g();"],
    ["a chain of them", "function f() { g(); } function g() { f(); } export {};", "; ; export {};"],
    ["variables of functions", "const f = () => 1, g = function () {}; export {};", "; export {};"],
    ["a class", "class C { x = 1; m() {} } export {};", "; export {};"],
    [
      "what stands before a parenthesis",
      "let a = b\nfunction f() {}\n(a)(); export {};",
      "let a = b ; (a)(); export {};",
    ],
  ])("%s", (_, text, expected) => expect(main(text)).toBe(expected));

  it.each([
    ["an export of the entry", "export function f() { g(); } function g() {}"],
    ["a name used by code that runs", "function f() {} function g() { f(); } g(); export {};"],
    ["a name in an object", "function f() {} export const o = { f };"],
    ["a name of the same spelling", "function f() {} export function g(f) { return f; }"],
    ["a declaration with code", "class C extends D {} class S { static x = g(); } const v = g(); export {};"],
    ["a class with a computed name", "class C { [g()]() {} } export {};"],
    ["a class with a decorated parameter", "class C { m(@log x) {} } export {};"],
    ["an exported name that is not declared", "export { zz };"],
    ["a file with eval", "function f() {} eval(text); export {};"],
    ["a script", "function f() {}"],
    ["a name that is given twice", "let f; function f() {} export {};"],
  ])("keeps %s", (_, text) => expect(main(text)).toBe(text));

  it.each([
    [
      "one of two",
      "export function a() {} export function b() {}",
      'import { a } from "./m.js"; a();',
      "export function a() {} export{};",
    ],
    [
      "a list",
      "function a() {} function b() {} export { a, b, };",
      'import { a } from "./m.js"; a();',
      "function a() {} ; export { a, };",
    ],
    [
      "a default",
      "export default function () {} export const b = 1;",
      'import { b } from "./m.js"; b;',
      "export{}; export const b = 1;",
    ],
    [
      "a name of a namespace",
      "export function a() {} export function b() {}",
      'import * as m from "./m.js"; m.a();',
      "export function a() {} export{};",
    ],
    [
      "what only unused code imports",
      "export function a() {}",
      'import { a } from "./m.js"; function f() { a(); }',
      "export{};",
    ],
  ])("exports: %s", (_, text, entry, expected) => expect(module(text, entry)).toBe(expected));

  it.each(["ns.f(2)", "ns.f(...[2])", "(ns.f)?.(2)", '(ns)["f"](2)'])(
    "#10362 keeps a namespace receiver property for %s and drops unrelated exports",
    (call) => {
      const used = "export let x = 7; export function f(n) { return this.x + n; }";
      expect(module(used + " export const unused = 0;", `import * as ns from "./m.js"; ${call};`)).toBe(
        used + " export{};",
      );
    },
  );

  it("#10362 a detached function receives no namespace", () => {
    const fn = "export function f() { return this.x; }";
    expect(module("export const x = 7; " + fn, 'import * as ns from "./m.js"; const f = ns.f; f();')).toBe(
      "export{}; " + fn,
    );
  });

  it("#10362 follows a receiver through a nested call, an alias and a captured arrow", () => {
    const used =
      "export const x = 7; function read() { return () => this.x; } export { read as g }; export function f() { return this.g()(); }";
    expect(module(used + " export const unused = 0;", 'import * as ns from "./m.js"; ns.f();')).toBe(
      used + " export{};",
    );
  });

  it.each(["this[key]", "this"])("#10362 keeps the namespace when the method returns %s", (result) => {
    const text = `export const x = 7; export const f = function(key) { return ${result}; };`;
    expect(module(text, 'import * as ns from "./m.js"; ns.f("x");')).toBe(text);
  });

  it.each([
    "export var f; if (true) { var f = function() { return this.x; }; }",
    "export var f; for (var f of [function() { return this.x; }]) {}",
    "var f = function() { return this.x; }; export var f;",
    "export function f() {} f = function() { return this.x; };",
    "export var f; [f] = [function() { return this.x; }];",
    "export const f = make(); function make() { return function() { return this.x; }; }",
    "const NaN = function() { return this.x; }; export const f = NaN;",
    "const { NaN } = { NaN: function() { return this.x; } }; export const f = NaN;",
    'export function f() { return \\u0065val("this.x"); }',
  ])("#10362 keeps the receiver of %s", (declarations) => {
    const text = "export const x = 7; " + declarations;
    expect(module(text, 'import * as ns from "./m.js"; (ns).f();')).toBe(text);
  });

  it("#10362 only the called declarator in a list receives the namespace", () => {
    const used =
      'export const x = 7; export const f = function(n = this["x"]) { return n; }, g = function() { return this; };';
    expect(module(used + " export const unused = 0;", 'import * as ns from "./m.js"; ns.f();')).toBe(
      used + " export{};",
    );
  });

  it("#10362 a literal star names just one export, even through a TypeScript instantiation", () => {
    const used = 'const x = 7; export { x as "*" }; export function f<T>() { return this["*"]; }';
    expect(
      left(
        {
          "m.ts": used + " export const unused = 0;",
          "main.ts": 'import * as ns from "./m"; (ns.f<number>)();',
        },
        "main.ts",
      )["m.ts"],
    ).toBe(used + " export{};");
  });

  it.each([
    ["a namespace that is a value", 'import * as m from "./m.js"; keys(m);'],
    ["a loaded namespace", 'import("./m.js");'],
    ["a namespace that is exported", 'export * as m from "./m.js";'],
    ["all exports of the entry", 'export * from "./m.js";'],
    ["a file with eval", "eval(text);"],
    ["a new name", 'export { a as c, b as default } from "./m.js";'],
  ])("keeps the exports for %s", (_, entry) => {
    const text = "export function a() {} export function b() {}";
    expect(module(text, entry)).toBe(text);
  });

  it("still runs a module that loses all its names", () => {
    const files = {
      "a.js": "export default 1; export const b = 2;",
      "main.js":
        'import a, { b, } from "./a.js"; import c, * as d from "./a.js"; function f() { return [a, b, c, d]; }',
    };
    expect(left(files)["main.js"]).toBe('import "./a.js"; import "./a.js"; ;');
  });

  it("keeps the imports of a TypeScript file, which drops an unused import with its module", () => {
    const text = 'import { a } from "./m.js"; function f() { a(); }';
    expect(left({ "m.js": "export function a() {}", "main.ts": text }, "main.ts")).toEqual({
      "m.js": "export function a() {}",
      "main.ts": 'import { a } from "./m.js"; ;',
    });
  });
});

const optionsFor = (target: "standalone" | "linear"): CompileOptions => ({
  allowJs: true,
  target,
  wholeProgram: { kind: "prepared-program-required", version: 1 },
});

async function compiled(files: Record<string, string>, target: "standalone" | "linear" = "standalone") {
  const result = await compileMulti(files, "main.ts", optionsFor(target));
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  return result.binary;
}
const run = async (binary: Uint8Array): Promise<unknown> => {
  const { instance } = await WebAssembly.instantiate(binary as BufferSource, {});
  return (instance.exports.run as () => unknown)();
};

describe.each(["standalone", "linear"] as const)("#9577 on %s", (target) => {
  it.each(["ns.f(2)", "ns.f(...[2])"])(
    "#10362 runs %s when only the receiver names the export",
    async (call) => {
      const binary = await compiled(
        {
          "lib.js": "export let x = 7; export function f(n) { return this.x + n; }",
          "main.ts": `import * as ns from "./lib.js"; export function run(): number { return ${call}; }`,
        },
        target,
      );
      expect(await run(binary)).toBe(9);
    },
    SLOW,
  );

  it(
    "runs the modules in their order and leaves the unused functions out",
    async () => {
      const files = {
        "log.js": "let log = 0; export const add = (n) => { log = log * 10 + n; }; export const all = () => log;",
        "one.js": `import { add } from "./log.js"; add(1); export function used(n) { return n + 1; }
          export function unused(text) { return used(text) + new Date(text).toISOString().replace(/a(b|c)/g, "d"); }`,
        "two.js":
          'import { add } from "./log.js"; import { unused } from "./one.js"; add(2); export const two = () => unused("x");',
        "main.ts": `import { all } from "./log.js"; import { two } from "./two.js"; import { used } from "./one.js";
          function never() { return two(); }
          export function run(): number { return all() * 10 + used(4); }`,
      };
      const binary = await compiled(files, target);
      expect(await run(binary)).toBe(125);
      const reached = await compiled(
        { ...files, "one.js": files["one.js"].replace(/export function unused[\s\S]*/, "export const unused = 0;") },
        target,
      );
      expect(binary.length).toBeLessThan(reached.length * 1.05);
    },
    SLOW,
  );

  it.each([
    ["a number", "let i = 0; i = s.indexOf('b'); return i;", 1],
    ["a number that is added to", "let i = 5; i += s.charCodeAt(0); return i;", 102],
    ["one of two values", "let i = 0; i = s.length > 9 ? 4 : s.lastIndexOf('b'); return i;", 1],
    ["a Boolean", "let b = true; b = s.includes('q'); return b ? 1 : 2;", 2],
    ["a loop", "let i = 9; do { if (i === 8) i = s.indexOf(';'); i--; } while (i > 3); return i;", -2],
  ])(
    "a method of a string parameter stored in %s",
    async (_, body, expected) => {
      const text = `function f(s: string): number { ${body} } export function run(): number { return f("ab"); }`;
      expect(await run(await compiled({ "main.ts": text }, target))).toBe(expected);
    },
    SLOW,
  );
});

const runs = async (files: Record<string, string>, options: Test262CompileOptions = {}): Promise<unknown> => {
  const result = await compileMulti(files, "main.ts", { ...optionsFor("standalone"), ...options });
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  return run(result.binary);
};

describe("#9577 what is left behaves as before", () => {
  it.each([
    [
      "a module that loses its only export stays strict",
      {
        "m.js": `export function a() {} let r = 1; try { Object.freeze([1])[0] = 3; } catch { r = 2; } globalThis.x = r;`,
        "main.ts": 'import "./m.js"; export function run(): number { return (globalThis as any).x; }',
      },
      2,
    ],
    [
      "a method call that does not run, of a method whose class is gone",
      {
        "m.js": `export class Money { cents() { return 5; } }
          export function total(x) { return typeof x === "number" ? x : x.cents(); }`,
        "main.ts": 'import { total } from "./m.js"; export function run(): number { return total(4); }',
      },
      4,
    ],
  ])("%s", async (_, files, expected) => expect(await runs(files)).toBe(expected), SLOW);

  it("keeps the exports of a module that made code can import", () => {
    const { sourceFiles, entryFile } = analyzeMultiSource(
      { "m.js": "export function b() {}", "main.js": "Function(text)(); export {};" },
      "main.js",
      undefined,
      { allowJs: true, skipSemanticDiagnostics: true },
    );
    expect(sourceFiles).toHaveLength(2);
    expect(withoutUnreachedDeclarations(sourceFiles, entryFile, true).size).toBe(0);
  });
});

describe("#9577 errors", () => {
  it("reports an early error in a function that nothing reaches", async () => {
    const files = {
      "m.js": "export function f() { break; }",
      "main.ts": 'import "./m.js"; export function run() { return 1; }',
    };
    const result = await compileMulti(files, "main.ts", {
      ...optionsFor("standalone"),
      enforceJsEarlyErrors: true,
    });
    expect(result.success).toBe(false);
  });
});
