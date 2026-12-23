// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8848 — on the Prepared standalone path, the implicit ToString of an object without a `toString` of its own
// (`String(o)`, a template, `o + ""`, a key, `==`) answers Object.prototype.toString's algorithm, so an @@toStringTag
// the program gives the object is its tag. Each program is checked against node (tests/helpers/prepared-node-agreement.ts).
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

describe("#8848 — the implicit ToString of an object reads its @@toStringTag, as node", () => {
  it.each([
    [
      "a literal's data and getter tag, a tag written later, and every implicit conversion",
      `var out = "";
var o = { [Symbol.toStringTag]: "OO" };
var g = { get [Symbol.toStringTag]() { return "G"; } };
var later = {}; out += String(later); later[Symbol.toStringTag] = "L";
out += String(o) + \`|\${o}|\` + (o + "") + "|" + g + "|" + String(later) + "|" + [o, 1].join() + "|" + String([o]);
var k = {}; k[o] = 1; out += "|" + Object.keys(k)[0] + "|" + (o == "[object OO]") + (o < "[object P]") + (o > "[object A]");`,
    ],
    [
      "a class getter, a constructor's prototype, a non-String tag and an object without one",
      `var out = "";
function main() {
  class A { get [Symbol.toStringTag]() { return "T"; } }
  function F() {} F.prototype[Symbol.toStringTag] = "FP";
  out += String(new A()) + "|" + (new F() + "") + "|" + String({ [Symbol.toStringTag]: 5 }) + "|" + String({});
}
main();`,
    ],
    [
      "an own toString, a valueOf and a Symbol.toPrimitive still come first",
      `var out = "";
var s = { [Symbol.toStringTag]: "T", toString() { return "own"; } };
var v = { [Symbol.toStringTag]: "T", valueOf() { return 7; } };
var p = { [Symbol.toStringTag]: "T", [Symbol.toPrimitive](h) { return "prim-" + h; } };
out += String(s) + (s + "") + \`\${s}\` + "|" + String(v) + (v + "") + \`\${v}\` + "|" + String(p) + (p + "") + \`\${p}\`;`,
    ],
    [
      "an array, an error, a Date, a function and a null-prototype object with a tag (the last three by Object.prototype.toString.call)",
      `var out = "";
var a = [3]; a[Symbol.toStringTag] = "A";
var e = new Error("m"); e[Symbol.toStringTag] = "E";
var d = new Date(0); d[Symbol.toStringTag] = "D";
var f = function () {}; f[Symbol.toStringTag] = "F";
var n = Object.create(null); n[Symbol.toStringTag] = "N";
var tag = Object.prototype.toString;
out += String(a) + a + \`\${a}\` + tag.call(a) + "|" + String(e) + e + tag.call(e) + "|" + tag.call(d) + "|" + tag.call(f)
  + "|" + tag.call(n) + "|" + String([1, 2]);`,
    ],
    [
      "a tag getter's TypeError reaches the caller",
      `var out = "";
var o = { get [Symbol.toStringTag]() { throw new TypeError("x"); } };
try { out += String(o); } catch (e) { out += e.constructor === TypeError; }`,
    ],
  ])("%s", (_label, body) => agrees(body), SLOW);
});
