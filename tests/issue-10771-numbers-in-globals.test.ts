// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10771: a name of a function that runs once, and that only ever holds numbers, lives in a global for numbers, however
 * the code gets at them.
 */
import { describe, it } from "vitest";
import { agrees, programOf } from "./helpers/sealed-programs.js";

const TIMEOUT = { timeout: 120_000 };
const CLASS = "var V = class { constructor(v) { this.v = v; } get() { return this.v; } };";

/** Each leaves a number in `n`. */
const STORES: readonly (readonly [what: string, code: string])[] = [
  ["the length of a list that a text gives", 'var n = "a b c".split(" ").length;'],
  ["the length of a list outside", "var n = list.length;"],
  ["the size of a map", "var n = new Map([[1, 2]]).size;"],
  ["a built-in method", 'var n = "abc".charCodeAt(1);'],
  ["a callback", "var n = [1, 2, 3].reduce((a, b) => a + b, 0);"],
  ["a typed array", "var n = new Uint8Array(8).length;"],
  ["a later store", 'var n = 0; n = "a b".split(" ").length;'],
  ["a sum", "var n = 0; n += list.length; n -= given.p;"],
  ["a logical assignment", "var n = 0; n ||= list.length; n &&= n + given.p;"],
  ["a step", "var n = list.length; n++; --n; n++;"],
  ["a pattern", "var { p: n } = given;"],
  ["an assignment pattern", "var n = 0; ({ p: n } = given); [n] = [n + list.length];"],
  ["a pattern with a default", "var { q: n = list.length } = given;"],
  ["a loop over a list", "var n = 0; for (n of list);"],
  ["a loop that counts", "var n; for (n = 0; n < list.length; n++);"],
  ["a loop over names", "var n = 0; for (var name in given) n += name.length;"],
  ["two names at once", "var m, n = m = list.length; n += m;"],
  ["a choice", "var n = given.p > 2 ? list.length : 0.5;"],
  ["NaN and -0", "var n = -0; n = 1 / n === -Infinity ? NaN : 1; n = Number.isNaN(n) ? -0 : 2; n = 1 / n;"],
  ["a boolean that counts", "var n = 1; n += given.p > 2; n *= true;"],
];

/** What can also hold something else. */
const OTHERS: readonly (readonly [what: string, code: string])[] = [
  ["an element past the end", "var n = list[7];"],
  ["nothing yet", "var seen = typeof n; var n = 1; n = seen;"],
  ["a text", 'var n = 1; n += "x";'],
  ["a BigInt", "var n = 1; n = 2n; n += 3n;"],
  ["what the program gets", 'var n = JSON.parse("[1]")[0]; n = JSON.parse("null");'],
];

const all = [...STORES, ...OTHERS];

describe("#10771 a number in a global", TIMEOUT, () => {
  it.each(all)("holds %s, in a function called in place", (_, code) =>
    agrees(
      programOf(`var get, list = [4, 5, 6], given = { p: 3 };
        (function () { "use strict"; ${CLASS} ${code} get = function () { return new V(n).get() + ":" + typeof n + n; }; })(); see(get()); see(get());`),
    ),
  );
  it.each(all)("holds %s, in a module", (_, code) =>
    agrees(
      programOf(`var cjs = (run, mod) => () => (mod || run((mod = { exports: {} }).exports, mod), mod.exports); var list = [4, 5, 6], given = { p: 3 };
        var load = cjs((exports) => { ${CLASS} ${code} exports.get = () => new V(n).get() + ":" + typeof n + n; }); see(load().get()); see(load().get());`),
    ),
  );
  it("changes in functions", () =>
    agrees(
      programOf(`(function () { "use strict"; ${CLASS} var made = 0, last = 0;
        function add(list) { made += list.length; [last] = [made * 2]; return new V(made).get() + new V(last).get(); }
        see(add("a b c".split(" "))); see(add([1])); see(add("")); })();`),
    ));
});
