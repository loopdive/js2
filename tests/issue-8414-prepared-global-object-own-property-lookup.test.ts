// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8414 — on the Prepared path every presence test of the Script's global object (`hasOwnProperty`,
// `propertyIsEnumerable`, `Object.hasOwn`, `in`) answers for the keys its storage lacks: a function declaration's name
// and a realm global's. A `let`, `const` or `class` name and an unknown one are own misses, also next to `globalThis`.
// The expected answers are a Script's in a real global (a `vm` context makes a `var` configurable).
import { expect, it } from "vitest";
import { runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const DECLARATIONS = `var v = 1; let l = 1; const c = 1; class K {} function f() {} { function b() {} } w = 1;`;
const PRESENT = ["v", "f", "b", "w", "parseInt", "Array", "Math", "globalThis", "undefined", "NaN"];
const ENUMERABLE = ["v", "f", "b", "w"];
const ABSENT = ["l", "c", "K", "missing"];

/** Throws the key of a wrong answer: `test(key)` is a source expression over the constant key or a computed one. */
const agrees = async (test: (key: string) => string, present: readonly string[], absent: readonly string[]) => {
  const check = (key: string, name: string) =>
    `if (${test(key)} !== ${present.includes(name)}) throw ${JSON.stringify(name)};`;
  const names = [...present, ...absent];
  const constant = names.map((name) => check(JSON.stringify(name), name));
  const computed = names.map((name) =>
    check(`key(${JSON.stringify(name.slice(0, 1))}, ${JSON.stringify(name.slice(1))})`, name),
  );
  const key = `function key(head, tail) { return head + tail; }`;
  expect(await runPrepared(`${DECLARATIONS}\n${constant.join("\n")}`, runnerOptions())).toBe("returned");
  expect(await runPrepared(`${DECLARATIONS} ${key}\n${computed.join("\n")}`, runnerOptions())).toBe("returned");
};

it.each([
  ["hasOwnProperty.call", (key: string) => `Object.prototype.hasOwnProperty.call(globalThis, ${key})`],
  ["hasOwnProperty as a method", (key: string) => `globalThis.hasOwnProperty(${key})`],
  ["Object.hasOwn", (key: string) => `Object.hasOwn(globalThis, ${key})`],
  ["Object.hasOwn on this", (key: string) => `Object.hasOwn(this, ${key})`],
  ["in", (key: string) => `(${key} in globalThis)`],
])("%s answers for every kind of name", async (_form, test) => agrees(test, PRESENT, ABSENT), SLOW);

it(
  "propertyIsEnumerable tells the Script's declarations from the realm's globals",
  async () =>
    agrees((key) => `Object.prototype.propertyIsEnumerable.call(globalThis, ${key})`, ENUMERABLE, [
      ...ABSENT,
      ...PRESENT.filter((name) => !ENUMERABLE.includes(name)),
    ]),
  SLOW,
);

it(
  "a descriptor next to globalThis answers for a var, a block function, a lexical name and an unknown one",
  async () => {
    const describe = (key: string) => `(function (d) {
  return d === undefined ? "none" : typeof d.value + d.writable + d.enumerable + d.configurable;
})(Object.getOwnPropertyDescriptor(globalThis, "${key}"))`;
    const source = `${DECLARATIONS}
if (${describe("v")} !== "numbertruetruefalse") throw "v";
if (${describe("b")} !== "functiontruetruefalse") throw "b";
if (${describe("w")} !== "numbertruetruetrue") throw "w";
if (${describe("l")} !== "none" || ${describe("K")} !== "none" || ${describe("missing")} !== "none") throw "absent";`;
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  },
  SLOW,
);

it(
  "a shadowed globalThis is no global object",
  async () => {
    const source = `function f() {} { let globalThis = { own: 1 }; if (!("own" in globalThis) || "f" in globalThis) throw 1; }`;
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  },
  SLOW,
);

it(
  "other keys, an alias of the global object, and an ordinary object with a global's name",
  async () => {
    const source = `var v = 1; function f() {} var s = Symbol("s"), named = { toString: function () { return "f"; } };
var has = Object.prototype.hasOwnProperty, g = globalThis, o = { parseInt: 1 };
if (s in g || has.call(g, s) || Object.hasOwn(globalThis, s)) throw "symbol";
if (7 in g || has.call(g, 7) || Object.hasOwn(globalThis, 7)) throw "number";
if (!(named in g) || !has.call(g, named) || !Object.hasOwn(globalThis, named)) throw "object";
if (!("f" in g) || !has.call(g, "v") || !Object.hasOwn(g, "Array") || Object.hasOwn(g, "missing")) throw "alias";
if (!has.call(o, "parseInt") || has.call(o, "f") || "Array" in o) throw "ordinary";`;
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  },
  SLOW,
);
