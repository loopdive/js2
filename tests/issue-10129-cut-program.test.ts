// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10129) Where a program is cut into parts, and where it must not be. */
import { describe, expect, it } from "vitest";
import { cutProgram } from "../src/ir-option/cut-program.js";

/** Larger than what is joined with its neighbours for being small. */
const LARGE = `// ${"x".repeat(100_000)}\n`;
const resolutions = {
  "main.js": { a: "node_modules/a/index.js", b: "node_modules/b/index.js" },
  "own.js": { a: "node_modules/a/index.js", b: "node_modules/b/index.js" },
  "node_modules/a/index.js": { b: "node_modules/b/index.js" },
  "node_modules/b/index.js": { a: "node_modules/a/index.js" },
};
const A = "node_modules/a/index.js";
const B = "node_modules/b/index.js";

const cut = (files: Record<string, string>) => cutProgram({ files, entry: "main.js", resolutions }).parts;

/** The program's files that each part has the code of, but for the first part, which has none. */
function codeOf(files: Record<string, string>): string[][] {
  const isCode = (text = ""): boolean => !["", "export {};\n"].includes(text) && !text.startsWith("// @ts-nocheck");
  const [, ...parts] = cut(files);
  return parts.map((part) => Object.keys(files).filter((name) => isCode(part.files[name])));
}

describe("the parts of a program", () => {
  it("are its packages and its own files, in the order they run in", () => {
    const files = {
      "main.js": `import { b } from "b"; import "./own.js"; import { a } from "a"; a(b);`,
      "own.js": `globalThis.own = 1;`,
      [A]: `${LARGE}export const a = () => 1;`,
      [B]: `${LARGE}export const b = 2;`,
      "unused.js": "",
    };
    expect(codeOf(files)).toEqual([[B], ["own.js"], [A], ["main.js"]]);
  });

  it("hand on only what a later part asks for", () => {
    const parts = cut({
      "main.js": `import { a as x } from "a"; x();`,
      [A]: `import { b } from "b"; export const a = () => b, other = 1;`,
      [B]: `${LARGE}export let b = 1; export default 3;`,
    });
    const [, first, second, last] = parts;
    expect(first!.files[first!.entry]).toContain(`.set("${B}", `);
    expect(second!.files[B]).toMatch(/\["b"\];\nexport \{ x0 as b \};\n$/);
    expect(last!.files[A]).toMatch(/\["a"\];\nexport \{ x0 as a \};\n$/);
    expect(Object.keys(last!.files)).not.toContain(B);
  });

  it("join small packages beside each other", () => {
    const files = { "main.js": `import "a"; import "b";`, [A]: `globalThis.a = 1;`, [B]: `globalThis.b = 1;` };
    expect(codeOf(files)).toEqual([[A, B], ["main.js"]]);
  });

  it.each([
    ["a function assigns it", `export let a = 1; export function set() { a++; }`],
    ["it is assigned through a pattern", `export let a = 1; export const set = () => { [a] = [2]; };`],
    ["eval can assign it", `export let a = 1; export const set = (text) => eval(text);`],
    ["a function writes it in a loop", `export let a = 1; export const set = (all) => { for (a of all); };`],
    ["a field of a class writes it", `export let a = 0; export class set { id = ++a; }`],
    ["another module's name leads to it", `export { a, set } from "b";`],
  ])("are one where an export still changes: %s", (_, text) => {
    const files = {
      "main.js": `import { a, set } from "a"; set(a);`,
      [A]: text,
      [B]: `export let a = 1; export const set = () => { a = 2; };`,
    };
    expect(() => cut(files)).toThrow("no package");
  });

  it("are apart where a local name hides the export, or only the start assigns it", () => {
    const text = `${LARGE}export let a = 1; a = 2; export function set(a) { a++; }`;
    expect(codeOf({ "main.js": `import { a, set } from "a"; set(a);`, [A]: text })).toEqual([[A], ["main.js"]]);
  });

  it("are apart where a name leads to what cannot change", () => {
    const files = {
      "main.js": `import a, { inner, renamed } from "a"; a(inner, renamed);`,
      [A]: `${LARGE}export * from "b"; import * as all from "b"; export { all as inner, b as renamed }; import { b } from "b"; export default () => 1;`,
      [B]: `${LARGE}export const b = 1;`,
    };
    expect(codeOf(files)).toEqual([[B], [A], ["main.js"]]);
  });

  it("have one namespace object for a module", () => {
    const files = {
      "main.js": `import d, * as all from "a"; export * as again\n  from "a"; all; d;`,
      [A]: `${LARGE}let d = 1; export default d; export let a = 1; export const set = () => { a++; };`,
    };
    const last = cut(files).at(-1)!;
    expect(last.files["main.js"]).toBe(`import d           from "a"; import           \n       "a"; all; d;
import { __js2Namespace as all } from "a";
export { __js2Namespace as again } from "a";
import "<program parts end>.js";
`);
    expect(last.files[A]).toContain(`const x0 = m;
export { x0 as __js2Namespace };
const x1 = m["default"];
export { x1 as default };`);
  });

  it("have one binding for what two modules pass on", () => {
    const files = {
      "main.js": `export * from "a"; export * from "b";`,
      [A]: `${LARGE}export * from "b"; export const a = 1;`,
      [B]: `${LARGE}export const b = 2;`,
    };
    const last = cut(files).at(-1)!;
    expect(last.files[A]).toContain(`export { x1 as b };`);
    expect(last.files[B]).toContain(`export { b as b } from "${A}";`);
    expect(last.resolutions![B]![A]).toBe(A);
  });

  it("know no import that only types had", () => {
    const files = { "main.js": `import "./own.js"; import "b";`, "own.js": "globalThis.own = 1;", [B]: LARGE };
    expect(cut(files).at(-3)!.resolutions!["own.js"]).toEqual({});
  });

  it("take exports whose names are no identifiers", () => {
    const files = {
      "main.js": `import { "0" as z } from "a"; z;`,
      [A]: `${LARGE}const q = 1; export { q as "0" };`,
    };
    expect(cut(files).at(-1)!.files[A]).toContain(`export { x0 as "0" };`);
  });

  it("tell the first which properties patterns can name", () => {
    const files = {
      "main.js": `import { a } from "a"; a;`,
      [A]: `${LARGE}export const a = "\\p{L}\\P{Script=Greek}";`,
    };
    const [first] = cut(files);
    expect(first!.files[first!.entry]).toContain(`new RegExp(["\\\\p{L}", "\\\\p{Script=Greek}"].join(""), "u");`);
  });

  it("keep modules together that import each other", () => {
    const files = {
      "main.js": `import { a } from "a"; a();`,
      [A]: `${LARGE}import { b } from "b"; export const a = () => b();`,
      [B]: `${LARGE}import { a } from "a"; export const b = () => a;`,
    };
    expect(codeOf(files)).toEqual([[A, B], ["main.js"]]);
  });

  it.each([
    ["awaits at its top level", `await 1; export const a = 1;`],
    ["awaits at its top level", `for await (const x of []) x; export const a = 1;`],
    ["awaits at its top level", `{ await using x = null; } export const a = 1;`],
    ["has an import with a phase", `import defer * as b from "b"; export const a = () => b;`],
    ["loads a module by import()", `export const a = () => import.defer("b");`],
    ["loads a module by import()", `export const a = () => import("b");`],
    ["loads a module by import()", `export const a = (name) => import(name);`],
  ])("are not made where a module %s: %s", (reason, text) => {
    expect(() => cut({ "main.js": `import { a } from "a"; a();`, [A]: text, [B]: "" })).toThrow(reason);
  });

  it("are not made where an import is not found", () => {
    expect(() => cut({ "main.js": `import "a"; import "c";`, [A]: LARGE })).toThrow(
      `main.js imports "c", which is not`,
    );
  });
});
