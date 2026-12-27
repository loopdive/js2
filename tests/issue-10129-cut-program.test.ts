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

const cut = (files: Record<string, string>) => cutProgram({ files, entry: "main.js", resolutions });

/** The program's files that each part has the code of. */
function codeOf(files: Record<string, string>): string[][] {
  return cut(files).map((part) => Object.keys(files).filter((name) => part.files[name]?.startsWith(files[name]!)));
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
    const [first, second, last] = parts;
    expect(first!.files[first!.entry]).toContain(`["${B}"] = `);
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
    ["loads a module by import()", `export const a = () => import("b");`],
    ["loads a module by import()", `export const a = (name) => import(name);`],
  ])("are not made where a module %s: %s", (reason, text) => {
    expect(() => cut({ "main.js": `import { a } from "a"; a();`, [A]: text, [B]: "" })).toThrow(reason);
  });
});
