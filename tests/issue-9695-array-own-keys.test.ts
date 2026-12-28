// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const PROGRAM = `var out = "";
function put(v) { out += String(v) + ";"; }
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
var has = Object.prototype.hasOwnProperty;
function owns(o, k) { return has.call(o, k); }
function ask(o) {
  var keys = ["pos", "end", "length", "0", "1", "00", "", "-1", "push", "constructor", "x" + "pos", "po" + "s", 0, 1, 1.5, null, undefined, true, "é"];
  put(keys.map(function (k) { return attempt(function () { return owns(o, k); }); }).join());
}
`;
const ROWS: readonly (readonly [string, string])[] = [
  [
    "names, elements, holes and deleted keys of arrays",
    `ask([]); ask([1]); ask([, 1]); ask(new Array(5000)); var a = [1, 2]; a.pos = undefined; a.end = 3; ask(a); delete a.pos; ask(a); a.pos = 1; ask(a);
delete a[0]; ask(a); a.length = 0; ask(a); Object.defineProperty(a, "end", { get: function () { return 1; }, enumerable: false, configurable: true }); ask(a);
for (var i = 0; i < 40; i++) a["n" + i] = i; ask(a); put(owns(a, "n7")); put(owns(a, "n40")); delete a.n7; put(owns(a, "n7")); a[1] = 1; ask(a); ask(Object.freeze([1]));`,
  ],
  [
    "other receivers",
    `ask(Array.prototype); ask({ pos: 1 }); ask(Object.create([1])); ask("ab"); ask(5); ask(null); ask(undefined); ask(function () {}); ask("ab".match(/b/));
class List extends Array {} var l = new List(); l.pos = 1; ask(l); (function () { ask(arguments); })(1); ask(new Uint8Array(1)); ask(new String("ab"));`,
  ],
  [
    "a proxy of an array",
    `var seen = [], t = [1]; t.pos = 1; var p = new Proxy(t, { getOwnPropertyDescriptor: function (o, k) { seen.push(String(k)); return Reflect.getOwnPropertyDescriptor(o, k); } });
put(owns(p, "pos")); put(owns(p, "end")); put(owns(p, "length")); put(seen.join()); put(owns(new Proxy(t, {}), "pos"));`,
  ],
  [
    "built-ins called through a value, whose answer needs what their test computed",
    `function pick(i) { return [Number.prototype.toString, Object.prototype.hasOwnProperty, Boolean.prototype.toString, String.prototype.toString, Array.prototype.toString, Object.prototype.toString][i]; }
[255, true, "ab", [1, 2], {}].forEach(function (v) { for (var i = 0; i < 6; i++) put(attempt(function () { return pick(i).call(v, 16); })); });
var o = { toString: Number.prototype.toString }; put(attempt(function () { return o.toString(); })); Number.prototype.show = pick(0); put((255).show(16)); put((255).show());`,
  ],
  [
    "symbols, objects as keys and other ways to call it",
    `var s = Symbol("s"), a = [1]; put(owns(a, s)); a[s] = 1; put(owns(a, s)); put(owns(a, Symbol.iterator)); put(owns(a, { toString: function () { return "length"; } }));
put(a.hasOwnProperty("length")); put(a.hasOwnProperty()); put(has.apply(a, ["0"])); put(["pos", "length"].map(has, a)); put(a.propertyIsEnumerable("length")); put(has.bind(a)("length"));
a.hasOwnProperty = function () { return "own"; }; put(a.hasOwnProperty("x")); put(owns(a, "hasOwnProperty"));`,
  ],
];
describe("#9695 hasOwnProperty of arrays", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => agreesWithNode(PROGRAM + source, false, runnerOptions(), freshRealmOut),
    SLOW,
  );
  it(
    "asks the array first",
    async () => {
      const { wat } = await compileAfterRpc(PROGRAM + "ask([1]);", { ...runnerOptions(), emitWat: true });
      expect(wat).toContain("js.object.try-array-has-own");
    },
    SLOW,
  );
});
