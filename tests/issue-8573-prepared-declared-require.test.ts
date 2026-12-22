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

it(
  "a require nobody declares is refused, and an import keeps its binding",
  async () => {
    const compile = (main: string) =>
      compileMulti({ "main.js": main, "b.js": "export const x = 7;" }, "main.js", preparedOptions());
    const required = await compile(`const { x } = require("./b.js"); export function run() { return x; }`);
    expect(required.success).toBe(false);
    const imported = await compile(`import { x } from "./b.js"; export function run() { return x; }`);
    expect(imported.errors.filter((error) => error.severity !== "warning")).toEqual([]);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(imported.binary), {});
    (exports.__module_init as (() => void) | undefined)?.();
    expect((exports.run as () => number)()).toBe(7);
  },
  SLOW,
);
