// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9167) `toString`, `valueOf` and `constructor` of a primitive, in programs that name no wrapper constructor. */
import { expect, it } from "vitest";
import {
  agreesWithNode,
  compileDeferredModule,
  freshRealmOut,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

it.each([
  [
    "each literal",
    'var out = [(4).toString(), true.toString(), "a".toString(), (4).valueOf(), (4).toLocaleString()].join();',
  ],
  ["a radix", "var out = (255).toString(16);"],
  ["an element of an array", "var a = [4, 5]; var out = a.map(function (x) { return x.toString(); }).join();"],
  [
    "a value of any kind",
    "function f(v) { return v.toString(); } var out = [f(1), f('b'), f(false), f([2]), f({})].join();",
  ],
  ["a quoted key and an optional call", 'var out = (5)["toString"]() + (6)?.toString();'],
  [
    "the constructor",
    'var out = [(1).constructor, "".constructor, true.constructor].map(function (c) { return c.name; }).join();',
  ],
  [
    "a method that has lost its number",
    "var t = (5).toString; var out; try { out = t(); } catch (e) { out = e.name; }",
  ],
  ["a method of Object.prototype on a number", "var out = Object.prototype.toLocaleString.call(5);"],
  [
    "a method the program replaces",
    'Number.prototype.toString = function () { return "own"; }; var out = (5).toString();',
  ],
])("%s", (_name, body) => agreesWithNode(body, true, runnerOptions(), freshRealmOut), 60_000);

const sizeOf = async (read: string) =>
  (await compileDeferredModule(`export function f(o: any): any { return [${read}]; }`)).binary.length;

it.each(["Object.prototype.toString.call(o)", "delete o.toString"])(
  "%s holds no wrapper's prototype",
  async (read) => expect(await sizeOf(read)).toBeLessThan((await sizeOf("o.toString")) - 1_000),
  60_000,
);

it("an assertion does not hide a number", async () => {
  const { binary } = await compileDeferredModule(
    "const x: number = 5; export function f(): number { return (x as unknown as { toString(): string }).toString().length; }",
  );
  const { __module_init, f } = (await WebAssembly.instantiate(binary, {})).instance.exports as Record<
    string,
    () => number
  >;
  __module_init!();
  expect(f!()).toBe(1);
}, 60_000);
