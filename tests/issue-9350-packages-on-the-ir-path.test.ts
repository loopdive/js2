// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compile, compileProject, type CompileResult } from "../src/index.js";

let directory = "";
beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "js2-9350-"));
});
afterAll(() => rmSync(directory, { recursive: true }));

async function answer({ success, binary, errors }: CompileResult, reported: unknown[] = []): Promise<unknown> {
  expect(errors.map(({ message }) => message)).toEqual(reported);
  expect(success).toBe(true);
  const { instance } = await WebAssembly.instantiate(binary, {});
  return (instance.exports.f as () => unknown)();
}

/** What `f` of `main.js` answers in a project of these files. */
async function answerOfProject(name: string, files: Record<string, string>, reported?: unknown[]): Promise<unknown> {
  for (const [file, text] of Object.entries(files)) {
    const path = join(directory, name, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  return answer(await compileProject(join(directory, name, "main.js"), { ir: true }), reported);
}

const manifest = (name: string, more: object = {}): string => JSON.stringify({ name, version: "1.0.0", ...more });

describe("#9350 npm packages on the IR path", () => {
  it("loads a CommonJS package as Node does", async () => {
    const files = {
      "main.js": `import kit from "kit";\n/** @returns {number} */ export function f() { return kit.twice(kit.start) + kit.order.length; }`,
      "node_modules/kit/package.json": manifest("kit", { main: "index.js" }),
      "node_modules/kit/index.js": `module.exports = { twice: require("./twice.js"), start: 20, order: require("./order") };`,
      "node_modules/kit/twice.js": `require("./order").push("twice"); module.exports = twice; function twice(n) { return n * 2; }`,
      "node_modules/kit/order.js": `module.exports = ["order"];`,
    };
    expect(await answerOfProject("loads", files)).toBe(42);
  });

  it("takes the code beside a declaration file", async () => {
    const files = {
      "main.js": `import one from "typed/Object.one"; import sum from "typed";\n/** @returns {number} */ export function f() { return sum(one, 2); }`,
      "node_modules/typed/package.json": manifest("typed", {
        exports: { ".": "./index.js", "./Object.one": "./Object.one.js" },
      }),
      "node_modules/typed/index.js": `const add = require("./add"); module.exports = add;`,
      "node_modules/typed/index.d.ts": `declare const add: (a: number, b: number) => number; export = add;`,
      "node_modules/typed/add.js": `module.exports = function add(a, b) { return a + b; };`,
      "node_modules/typed/add.d.ts": `declare const add: (a: number, b: number) => number; export = add;`,
      "node_modules/typed/Object.one.js": `module.exports = 1;`,
      "node_modules/typed/Object.one.d.ts": `declare const one: number; export = one;`,
    };
    expect(await answerOfProject("typed", files)).toBe(3);
  });

  const typed = "/** @returns {number} */ ";
  it.each<[string, Record<string, string>]>([
    [
      "a `require` in an ES module",
      {
        "main.js": `const kit = require("./kit");\n${typed}export function f() { return kit.a; }`,
        "kit.js": `module.exports = { a: 5 };`,
      },
    ],
    [
      "a JSON file that a TypeScript file reads",
      {
        "main.js": `export { f } from "./read";`,
        "read.ts": `import data from "./data.json"; export function f(): number { return data.a; }`,
        "data.json": `{ "a": 5 }`,
      },
    ],
  ])("loads %s", async (name, files) => {
    expect(await answerOfProject(name.replace(/\W+/g, "-"), files)).toBe(5);
  });

  it("keeps the exports of a CommonJS main file", async () => {
    const files = {
      "main.js": `const kit = require("./kit");\n${typed}function f() { return kit.a; }\nmodule.exports = { f };`,
      "kit.js": `module.exports = { a: 5 };`,
    };
    const aboutTheObject = expect.stringContaining("does not export 'default'");
    expect(await answerOfProject("main", files, [aboutTheObject])).toBe(5);
  });

  it.each([
    [
      "an arrow function as a rest argument",
      `const compose = (...steps) => (x) => steps.reduceRight((value, step) => step(value), x);
       /** @returns {number} */ export function f() { return Number(compose((x) => x + 1, (x) => x * 2)(20) === 41); }`,
    ],
    [
      "a comparison held by a variable that an inner function changes",
      `function differs(a, b) { let own = a === b; const flip = () => { own = !own; }; flip(); return own; }
       /** @returns {number} */ export function f() { return Number(differs("x", "y") === true && differs("x", "x") === false); }`,
    ],
    [
      "a test for undefined, and typeof, held in the same way",
      `function flipped(m) {
         let missing = m === undefined, isText = typeof m === "string", isTrue = Boolean(m);
         const flip = () => { missing = !missing; isText = !isText; isTrue = !isTrue; };
         flip();
         return missing && !isText && !isTrue;
       }
       /** @returns {number} */ export function f() { return Number(flipped("x")); }`,
    ],
    [
      "a test for a number that the compiler has split, held in the same way",
      `function flipped(xs) {
         let s = xs[0];
         for (let i = 1; i < xs.length; i++) s = s - xs[i];
         let isNumber = typeof s === "number";
         const flip = () => { isNumber = !isNumber; };
         flip();
         return isNumber;
       }
       /** @returns {number} */ export function f() { return Number(flipped([1, 2, 3]) === false); }`,
    ],
  ])("compiles %s", async (_name, source) => {
    expect(await answer(await compile(source, { ir: true, fileName: "main.js", allowJs: true }))).toBe(1);
  });

  it("keeps the modules of a program apart from an import() of a constant that names a host's module", async () => {
    const files = {
      "main.js": `import * as shades from "./shades.js";
        async function isBright() {
          const workers = "cloudflare:workers";
          try { return (await import(workers)).env !== undefined; } catch { return false; }
        }
        /** @returns {number} */ export function f() { isBright(); return shades.pick(2); }`,
      "shades.js": `export class Shade {} export const pick = (n) => n + 1;`,
    };
    expect(await answerOfProject("constant", files)).toBe(3);
  });
});
