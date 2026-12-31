// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10769: null is an element of a dense array like any other, and `===` asks for one reference first. */
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const HELPERS = `
  var out = "";
  function put(value) { out += String(value) + ";"; }
  function second(a) { return a[1]; }
  function at(a, i) { return a[i]; }
  function each(a) { for (var value of a) put(value); }
  function count(a) { var n = 0; for (var i = 0; i < a.length; i++) if (a[i]) n += +a[i]; else put(a[i]); return n; }
  function show(a) { put(second(a)); for (var i = 0; i < 5; i++) put(at(a, i)); each(a); put(count(a)); }
`;
const ELEMENTS: Record<string, string> = {
  "null and undefined": `show([1, null, undefined, 0]); show([null]); show([undefined, undefined]);`,
  "holes, own and inherited": `var a = [1, , null]; show(a); a.length = 1; show(a);
    a = [1, 2, 3]; a.pop(); a.pop(); Object.setPrototypeOf(a, { 1: "inherited", 2: null, __proto__: Array.prototype }); show(a);`,
  "null pushed, written and taken back": `var a = [1, 2]; a.push(null); show(a); a[1] = null; show(a); a[1] = 7; show(a);
    a.length = 6; show(a); a[5] = null; show(a); delete a[1]; show(a);`,
  "arrays that fill": `var a = []; a[3] = null; a[1] = 5; show(a); a[0] = null; a[2] = undefined; show(a);`,
  "frozen arrays and getters": `show(Object.freeze([1, null, undefined])); var a = [null, null, 3]; var n = 0;
    Object.defineProperty(a, 1, { get() { return n++ % 2 ? null : undefined; } }); show(a); put(n);`,
  "other receivers": `show("a1"); show({ length: 2, 0: null, 1: undefined, [Symbol.iterator]: Array.prototype[Symbol.iterator] });
    show(new Proxy([null, 1], {})); show(new Uint8Array([0, 1])); (function () { show(arguments); })(null, undefined, 4);`,
  "a list that is read into itself": `var record = ["s", null]; function add(value) { record[1] = { value: value, rest: record[1] }; }
    put(record[1] === null); add(1); add(null); for (var p = record[1]; p !== null; p = p.rest) put(p.value);`,
};
const EQUAL = `
  var object = { v: 1 }, list = [null], half = 0.5, text = "ab", made = "a" + String.fromCharCode(98), f = function () {};
  var values = [object, { v: 1 }, list, [null], f, function () {}, null, undefined, true, false, 0, -0, 1, half, 1 / 2, NaN, 0 / 0,
    1e300, "", text, made, "b", 10n, 5n + 5n, 2n ** 80n, 2n ** 80n, Symbol.iterator, Symbol("a"), new Boolean(true), new String("ab"), new Number(NaN)];
  function same(a, b) { return a === b; }
  function differs(a, b) { return a !== b; }
  function loose(a, b) { try { return a == b; } catch (e) { return e.name; } }
  for (var i = 0; i < values.length; i++) {
    var line = "";
    for (var j = 0; j < values.length; j++) line += +same(values[i], values[j]) + "" + +differs(values[i], values[j]) + +Object.is(values[i], values[j]) + +loose(values[i], values[j]);
    put(line); put(values.indexOf(values[i])); put(values.includes(values[i])); put(new Set(values).has(values[i]));
  }`;

describe("#10769 null elements and identity", { timeout: 180_000 }, () => {
  it.each(Object.entries(ELEMENTS))("%s", (_, source) =>
    agreesWithNode(HELPERS + source, true, runnerOptions(), freshRealmOut),
  );
  it("strict equality of all kinds of values", () =>
    agreesWithNode(HELPERS + EQUAL, true, runnerOptions(), freshRealmOut));
});
