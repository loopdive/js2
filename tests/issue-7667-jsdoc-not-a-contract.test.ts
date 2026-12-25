// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7667 — on the Prepared standalone lane a JavaScript source is parsed without its JSDoc, so a tag types nothing:
// not the parameter, result or binding it sits on, and not the values that flow there (a member of a literal passed
// for a `@param {PropertyDescriptor}` parameter, as test262's `verifyProperty` is called). Each program answers as
// node does, also where a call contradicts the tag. A TypeScript annotation is still a contract.
import { afterEach, describe, expect, it, vi } from "vitest";
import { agreesWithNode, preparedOptions, runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const ID = "function id(x) { return x; }\nfunction s(v) { return String(v) + ','; }\n";

/** `harness/propertyHelper.js`'s `verifyProperty`, reduced to its JSDoc, its signature and reads of its arguments. */
const VERIFY_PROPERTY = `${ID}
/**
 * @param {object} obj
 * @param {string|symbol} name
 * @param {PropertyDescriptor|undefined} desc
 * @param {object} [options]
 * @param {boolean} [options.label]
 * @param {boolean} [options.restore]
 */
function verifyProperty(obj, name, desc, options) {
  if (desc === undefined) return "none;";
  var r = (desc.writable ? "W" : "w") + (desc.enumerable ? "E" : "e") + (desc.configurable ? "C" : "c");
  r += typeof desc.value + typeof desc.enumerable;
  if (options && options.restore) r += "R";
  return r + ";";
}
var o = {};
`;

describe("#7667 — a JSDoc tag is not a contract", () => {
  it.each([
    [
      "a descriptor literal with dynamic, Boolean, missing and undefined members",
      `var t = id(true), f = id(false);
       var out = verifyProperty(o, "a", { value: 1, writable: false, enumerable: t, configurable: true }) +
         verifyProperty(o, "b", { value: "s", writable: f, enumerable: f, configurable: t }) +
         verifyProperty(o, "c", { value: 1 }) +
         verifyProperty(o, "d", { value: undefined, writable: undefined, enumerable: undefined }) +
         verifyProperty(o, "e", undefined) + verifyProperty(o, "f");`,
    ],
    [
      "members and options that contradict their tags",
      `var out = verifyProperty(o, "a", { value: null, writable: "yes", enumerable: 0, configurable: {} }) +
         verifyProperty(o, "b", { enumerable: id("") }, { restore: "r", label: null }) +
         verifyProperty(o, "c", { writable: id(1) }, { restore: id(0) });`,
    ],
  ])("calls verifyProperty with %s", async (_name, calls) => {
    await agreesWithNode(VERIFY_PROPERTY + calls, true, runnerOptions());
  });

  it("answers as node where a call contradicts a `@param` tag", async () => {
    await agreesWithNode(
      `${ID}/** @param {number} n */ function add(n) { return n + 1; }
       /** @param {number} n */ function test(n) { return n ? "t" : "f"; }
       /** @param {number} n */ function loose(n) { return n == 5 ? "t" : "f"; }
       /** @param {boolean} b */ function strict(b) { return b === true ? "t" : "f"; }
       /** @param {{x: number}} p */ function member(p) { return p.x + 1; }
       /** @param {number} a
        *  @param {number} b */ function sum(a, b) { return a + b; }
       var out = s(add("5")) + s(add(null)) + s(add({})) + s(add(undefined)) + s(add(true)) + s(add(7)) +
         test("") + test("0") + test(null) + test({}) + loose("5") + loose(null) + strict(1) + strict(true) + ";" +
         s(member({ x: "s" })) + s(member({})) + s(member({ x: null })) + s(sum("1", 2)) + s(sum(1, "2")) + s(sum(1));
       try { member(null); } catch (e) { out += ";threw"; }`,
    );
  });

  it("answers as node under `@type`, `@returns`, a cast, `@enum`, `@typedef` and `@template`", async () => {
    await agreesWithNode(
      `${ID}/** @type {number} */ var n = "5";
       /** @type {{a: number, b: boolean}} */ var p = { a: id("1"), b: id(0) };
       /** @returns {number} */ function result() { return id("5"); }
       /** @enum {number} */ var E = { A: "a", B: 2 };
       /** @typedef {{n: number, ok: boolean}} Box */
       /** @param {Box} b */ function box(b) { return (b.ok ? "y" : "n") + b.n; }
       /** @template T
        *  @param {T} v
        *  @returns {T} */ function same(v) { return v; }
       /** @type {function(): number} */ var g = function () { return id("5"); };
       var cast = /** @type {number} */ (id("5"));
       var out = s(n + 1) + typeof n + s(p.a + 1) + (p.b ? "t" : "f") + s(result() + 1) + typeof result() +
         s(E.A + 1) + s(E.B + 1) + box({ n: id("5"), ok: id(1) }) + box({ n: 5, ok: "" }) + s(same("5") + 1) +
         s(same(5) + 1) + s(g() + 1) + s(cast + 1) + typeof cast;`,
    );
  });

  // (#9018)
  it("takes a TypeScript annotation for a hint as well", async () => {
    const typescript = { ...preparedOptions(), fileName: "test.ts", allowJs: false };
    const program = (argument: string, answer: unknown) =>
      "function id(x: any): any { return x; }\nfunction k(x: number): number { return x + 1; }\n" +
      `if (k(${argument}) !== ${JSON.stringify(answer)}) throw 1;`;
    expect(await runPrepared(program("2", 3), typescript)).toBe("returned");
    expect(await runPrepared(program("2", 4), typescript)).toBe("threw");
    expect(await runPrepared(program("id('2')", "21"), typescript)).toBe("returned");
  });
});
