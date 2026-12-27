// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9876: js2's own flow says what the functions of a JavaScript file return, so no guess of TypeScript changes a value. */
import { describe, expect, it } from "vitest";
import { compile, compileMulti } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

type Api = Record<string, (...args: unknown[]) => unknown>;
const TARGETS = ["standalone", "linear"] as const;

async function load(files: string | Record<string, string>, target: (typeof TARGETS)[number], more = {}) {
  const options = { ir: true, target, ...more } as const;
  const result =
    typeof files === "string"
      ? await compile(files, { ...options, fileName: "main.js" })
      : await compileMulti(files, "./main.js", { ...options, allowJs: true });
  expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  return { api: wrapCompiledExports(result, instance) as Api, bytes: result.binary.length, errors: result.errors };
}

/** Functions whose result TypeScript infers wrongly, or not at all. */
const FUNCTIONS = `const list = [1]; const box = { v: 1 };
/** @param {number} x */
function same(x) { return x; }
let count = 1; let replaced = () => 1; replaced = () => "one";
export function otherList() { let b = [1]; b = ["x"]; return b[0]; }
export function filled() { list[0] = "x"; return list[0]; }
export function keyed() { const key = "v"; box[key] = "x"; return box.v; }
export function given() { return same("x"); }
export function counts() { count += 1; return count; }
export function nothing() { count = 1; }
export function early(...rest) { if (rest.length) return "some"; return 0; }
export function least() { let m = Infinity; for (const x of [3, -4, 5]) if (x < m) m = x; return m; }
export function half() { return 1 / 2; }
export function text() { return "a" + 1; }
export function maybe() { let y; return y; }
export { replaced };`;

/** The JavaScript form, which Node runs. */
const inNode = (source: string): Promise<Api> => import(`data:text/javascript,${encodeURIComponent(source)}`);

describe.each(TARGETS)("#9876 exports of JavaScript files (%s)", (target) => {
  it("answer what they do in Node", { timeout: 120_000 }, async () => {
    const [{ api }, node] = [await load(FUNCTIONS, target), await inNode(FUNCTIONS)];
    const answers = (from: Api) => Object.keys(node).map((name) => [name, from[name]!()]);
    expect(answers(api)).toEqual(answers(node));
  });

  it("need no value bridge where only numbers cross", { timeout: 120_000 }, async () => {
    const { api, bytes } = await load(
      {
        "./main.js": `import { twice } from "./lib.js";
          export function five() { return 5; }
          export function ten() { return twice(five()); }
          /** @param {number} x @param {boolean} down */
          export function step(x, down) { return down ? x - 1 : x + 1; }
          export function fails() { throw new RangeError("no"); }`,
        "./lib.js": "export const twice = (x) => x * 2;",
      },
      target,
    );
    expect([api.five!(), api.ten!(), api.step!(3, true), api.step!(3, false)]).toEqual([5, 10, 2, 4]);
    expect(() => api.fails!()).toThrow("no");
    // The bridge alone takes 140,000.
    expect(bytes).toBeLessThan(100_000);
  });

  it("return undefined where a number is missing, without the bridge", { timeout: 120_000 }, async () => {
    // Node keeps the state of a module that was loaded before: one module for each target.
    const source = `/* ${target} */ const queue = [7]; let latest = 1; const table = { a: 1 };
      const find = (key) => table[key];
      export function next() { return queue.shift(); }
      export function clear() { latest = undefined; }
      export function last() { return latest; }
      export function unknown() { return find("b"); }
      export function notANumber() { return 0 / 0; }`;
    const calls = ["next", "next", "last", "clear", "last", "unknown", "notANumber"];
    const answers = (from: Api) => calls.map((name) => from[name]!());
    const { api, bytes } = await load(source, target);
    expect(answers(api)).toEqual(answers(await inNode(source)));
    expect(bytes).toBeLessThan(140_000);
    const { api: bare } = await load(source, target, { hostBridge: "off" });
    expect([bare.next!(), bare.next!()]).toEqual([7, Number.NaN]);
  });

  it("trust a comment only as far as it goes", { timeout: 120_000 }, async () => {
    const source = `const marks = [true];
      /** @param {number} x */
      export function named(x) { if (!x) x = "none"; return x; }
      /** @param {number} x */
      export const marked = (x) => marks[x];
      /** @type {(x: number) => number} */
      export const next = (x) => x + 1;`;
    const { api } = await load(source, target);
    expect([api.named!(0), api.named!(2), api.marked!(0), api.marked!(1), api.next!(1)]).toEqual([
      "none",
      2,
      true,
      undefined,
      2,
    ]);
    const typed = await load(source.slice(source.lastIndexOf("/**")), target);
    expect(typed.bytes).toBeLessThan(100_000);
  });

  it("stay small for each way to write that a parameter is a number", { timeout: 120_000 }, async () => {
    const source = `/** @typedef {number} Count */
      /** @param {number} a @param {number} b */
      export function divisor(a, b) { while (b) { const rest = a % b; a = b; b = rest; } return a; }
      /** @param {Number} x */ export function object(x) { return x + 1; }
      /** @param {(number)} x */ export function inBrackets(x) { return x + 1; }
      /** @param {Count} x */ export function named(x) { return x + 1; }
      /** @param {1 | 2} x */ export function oneOf(x) { return x + 1; }`;
    for (const options of [{}, { hostBridge: "off" }]) {
      const { api, bytes } = await load(source, target, options);
      expect(["object", "inBrackets", "named", "oneOf"].map((name) => api[name]!(2))).toEqual([3, 3, 3, 3]);
      expect(api.divisor!(12, 18)).toBe(6);
      expect(bytes).toBeLessThan(2_000);
    }
  });

  it("find undefined under a symbol that nothing is stored under", { timeout: 120_000 }, async () => {
    const { api } = await load(
      `const here = Symbol(), other = Symbol(), held = { [here]: 1 };
       export function read() { return held[here]; } export function miss() { return held[other]; }`,
      target,
    );
    expect([api.read!(), api.miss!()]).toEqual([1, undefined]);
  });

  it("give JavaScript an object that the program throws", { timeout: 120_000 }, async () => {
    const { api } = await load(
      `let count = 0; const check = () => { if (count++ > 0) throw { code: 7 }; };
       export function run() { check(); return count; }`,
      target,
    );
    expect(api.run!()).toBe(1);
    expect(() => api.run!()).toThrow(expect.objectContaining({ code: 7 }));
  });

  it("are not guessed in modules that import each other", { timeout: 120_000 }, async () => {
    const { api } = await load(
      {
        "./main.js": `import { set } from "./other.js";
          export let value = 1; export function change(to) { value = to; }
          export function swap() { set(); } export function read() { return value; }`,
        "./other.js": 'import { change } from "./main.js"; export const set = () => change("new");',
      },
      target,
    );
    expect([api.read!(), api.swap!(), api.read!()]).toEqual([1, undefined, "new"]);
  });

  it("leave out a function that hands out a function", { timeout: 120_000 }, async () => {
    const { api, errors } = await load(
      `export function make() { return () => 1; }
       export function named() { const made = function () {}; return made; }
       export function one() { return 1; }`,
      target,
    );
    expect(Object.keys(api).filter((name) => /^[a-z]/.test(name))).toEqual(["one"]);
    expect(errors.map(({ message }) => message)).toEqual(
      ["make", "named"].map((name) => expect.stringContaining(`does not export '${name}'`)),
    );
  });
});
