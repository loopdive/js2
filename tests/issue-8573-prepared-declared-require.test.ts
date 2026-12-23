// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8573 — on the Prepared path a `require` the program declares is a function like any other: the names bound to its
// result are variables, not import aliases.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, preparedOptions, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions());

it(
  "functions read, call and write the names bound to a require result, in every spelling",
  async () =>
    agrees(`
const { x, twice: double, missing = 5 } = require("abc");
const whole = require("four"), member = require("ab").x, element = require("a")["x"];
let { x: counter } = require("abc");
var [, second] = require("list");
const Box = require("class");
function require(id) {
  if (id === "list") return [1, 2];
  if (id === "class") return function (v) { this.v = v; };
  return { x: id.length, twice: function (a) { return a * 2; } };
}
function reads() { return [x, double(4), missing, whole.x, whole.twice(3), member, element, second, typeof x, new Box(3).v]; }
function writes() { counter += 1; return counter; }
var out = [reads().join(), writes(), writes(), { x }.x].join("|");`),
  SLOW,
);

it(
  "a require held in a const or passed as a parameter, and one that throws",
  async () =>
    agrees(`
const load = (id) => ({ x: id.length });
const wrapped = function (require) { const { x } = require("abcd"); return () => x; };
const inner = function () { const require = load; const { x } = require("ab"); return function () { return x; }; };
const failing = function (require) {
  try { const { x } = require("no such module"); return x; } catch (e) { return e.message; }
};
var out = [wrapped(load)(), inner()(), failing((id) => { throw new TypeError(id); })].join("|");`),
  SLOW,
);

/** The answer of `run`, exported by main.js beside a b.js; undefined where the program is refused. */
async function runBeside(main: string, b: string): Promise<number | undefined> {
  const result = await compileMulti({ "main.js": main, "b.js": b }, "main.js", preparedOptions());
  if (!result.success) return undefined;
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary), {});
  (exports.__module_init as (() => void) | undefined)?.();
  return (exports.run as () => number)();
}

// The checker infers a number, a string or a boolean for each `q`; the program computes it dynamically.
const MODULE_BINDINGS: Record<string, readonly [result: string, declaration: string, answer: string]> = {
  "a member that is a number": ["{ x: 3 }", 'const q = require("a").x;', "q"],
  "an element": ["{ x: 3 }", 'const q = require("a")["x"];', "q"],
  "a member that is a string": ['{ x: "abc" }', 'const q = require("a").x;', "q.length"],
  "a member that is a boolean": ["{ x: true }", 'const q = require("a").x;', "q ? 4 : 5"],
  "a deep member": ["{ a: { b: 7 } }", 'const q = require("a").a.b;', "q"],
  "a whole string": ['"abc"', 'const q = require("a");', "q.length"],
  "a getter's answer": ["{ get x() { return 1; } }", 'const { x } = require("a"); const q = require("a").x;', "q + x"],
  "a later binding's value": ["{ x: 3 }", 'const a = 1, { x } = require("a"), q = x + a;', "q"],
  "a let that gets another type": ["{ x: 3 }", 'let q = require("a").x; q = "abcd";', "q.length"],
};

it.each(Object.entries(MODULE_BINDINGS))(
  "a module binding holds %s",
  async (_name, [result, declaration, answer]) => {
    const program = `function require(id) { return ${result}; } ${declaration}`;
    await agrees(`${program} var out = "" + (${answer});`);
    // A module's globals take other storages than a script's.
    const run = `function run() { return Number(${answer}); }`;
    expect(await runBeside(`${program} export ${run}`, "")).toBe(new Function(`${program} ${run} return run();`)());
  },
  SLOW,
);

it(
  "a local of a function keeps its own rule: it takes a string appended to it",
  async () =>
    agrees(`
function require(id) { return id; }
function appended() { let q = require("abc"); q += "d"; return q; }
var out = appended();`),
  SLOW,
);

it(
  "a declared require answers for a file that exists, and an import keeps its binding",
  async () => {
    const declared = 'function require(id) { return { x: id.length }; } const { x } = require("./b.js");';
    expect(await runBeside(`${declared} export function run() { return Number(x); }`, "export const x = 70;")).toBe(6);
    const imported = 'import { x } from "./b.js"; export function run() { return x; }';
    expect(await runBeside(imported, "export const x = 70;")).toBe(70);
  },
  SLOW,
);

it(
  "a require nobody declares is refused",
  async () => {
    const required = 'const { x } = require("./b.js"); export function run() { return x; }';
    expect(await runBeside(required, "export const x = 70;")).toBeUndefined();
  },
  SLOW,
);
