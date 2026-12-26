// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9136) Property keys that an object answers as a Symbol, and members of primitives under a computed key.
import { describe, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (_what: string, source: string) => agreesWithNode(source, true, runnerOptions());
const ID = "var id = function (x) { return x; };";

describe("#9136 ToPropertyKey of an object whose primitive is a Symbol", () => {
  const KEYS = `var out = "", s = Symbol("s"), k1 = { toString() { return s; } }, k2 = { toString: undefined, valueOf() { return s; } },
    k3 = { [Symbol.toPrimitive]() { return s; } }, o = {}; o[s] = 7;`;
  it.each([
    [
      "own-property queries",
      `${KEYS} out = [o.hasOwnProperty(k1), o.propertyIsEnumerable(k2), Object.hasOwn(o, k3), k1 in o,
        Reflect.has(o, k2), Object.getOwnPropertyDescriptor(o, k3).value].join();`,
    ],
    [
      "member accesses",
      `${KEYS} out += o[k1]; o[k2] = 8; out += o[s]; o[k3] += 1; out += o[s] + "" + (function () {})[k1]; delete o[k1];
       out += s in o; out += { a: 3 }[{ toString() { return "a"; } }];`,
    ],
    [
      "computed names",
      `${KEYS} var { [k1]: v } = o; class C { static [k2]() { return 5; } } out = [v, C[s](), { [k3]: 3 }[s]].join();`,
    ],
    [
      "once, before the write",
      `var out = "", s = Symbol(), k = { toString() { out += "k"; return s; } }, o = {}; o[k] = (out += "v", 1); out += o[s];`,
    ],
  ])("%s", { timeout: 120_000 }, agrees);
});

describe("#9136 a member of a primitive under a computed key", () => {
  it.each([
    [
      "a write that no setter takes is dropped, and a TypeError in strict code",
      `${ID} var s = Symbol("s"), out = []; [id(s), id(5), id(true)].forEach(function (p) { p[id("ab")] = 1; p[62] = 1; p[s] = 1; out.push(typeof p, p[62]); });
       [s, 5, "abc"].forEach(function (p) { "use strict"; [id("ab"), s, 62].forEach(function (k) { try { p[k] = 1; } catch (e) { out.push(e.name); } }); });
       out = out.join();`,
    ],
    [
      "a string's own keys are read only",
      `${ID} var out = ""; ["length", "1", 1].forEach(function (k) { "use strict"; try { "abc"[id(k)] = 1; } catch (e) { out += e.message.slice(0, 40); } });`,
    ],
    [
      "a setter and a getter run with the primitive as this",
      `${ID} var out = "", s = Symbol(), d = { get() { "use strict"; return typeof this; }, set(v) { "use strict"; out += typeof this + v; }, configurable: true };
       Object.defineProperty(Number.prototype, "ab", d); Object.defineProperty(String.prototype, s, d);
       id(5)[id("ab")] = 3; out += id(5)[id("ab")]; id("x")[id(s)] = 4; out += id("x")[id(s)];
       delete Number.prototype.ab; delete String.prototype[s];`,
    ],
  ])("%s", { timeout: 120_000 }, agrees);
});

describe("#9136 a member of a primitive that the program does not hold", () => {
  it.each([
    ["a method, read", `Object.prototype.zz = 1; ${ID} var out = typeof (5)[id("toFixed")];`],
    ["a method under a Symbol, read", `Object.prototype.zz = 1; ${ID} var out = typeof "s"[id(Symbol.iterator)];`],
    [
      "a well-known Symbol",
      `var out = [typeof "s"[Symbol.iterator], typeof (5)[Symbol.iterator]]; "s"[Symbol.iterator] = 1;
       (function () { "use strict"; try { "s"[Symbol.iterator] = 1; } catch (e) { out.push(e.name); } })(); out = out.join();`,
    ],
    [
      "a setter on the root",
      `${ID} var out = "no"; String.prototype.zz = 1;
       Object.defineProperty(Object.prototype, "ab", { set() { out = "ab"; }, configurable: true });
       "abc"[id("ab")] = 1; delete Object.prototype.ab; delete String.prototype.zz;`,
    ],
  ])("%s", { timeout: 120_000 }, agrees);

  it.each([
    ["`__proto__`, written", `var out = ""; (function () { "use strict"; (5)[id("__pro" + "to__")] = 1; })();`],
    [
      "a method, written past the root's setter",
      `var out = ""; Object.defineProperty(Object.prototype, "charAt", { set() { out = "ran"; } }); "abc"[id("charAt")] = 1;`,
    ],
  ])("is the run-time abort: %s", { timeout: 120_000 }, async (_what, source) => {
    await abortsAtRunTime(`${ID} ${source}`, runnerOptions(), undefined, freshRealmOut);
  });
});

describe("#9136 a species that is a built-in without [[Construct]]", () => {
  it("is the TypeError", { timeout: 120_000 }, () =>
    agrees(
      "",
      `var out = "", a = []; a.constructor = {}; a.constructor[Symbol.species] = parseInt;
       [function () { a.slice(); }, function () { a.splice(0); }, function () { a.concat(1); },
        function () { a.map(function (x) { return x; }); }, function () { a.filter(function () { return true; }); }]
         .forEach(function (f) { try { f(); } catch (e) { out += e.name; } });`,
    ),
  );
});
