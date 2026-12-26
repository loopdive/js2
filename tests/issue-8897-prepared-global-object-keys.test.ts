// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8897 — a Script's function declaration the program names beside the global object is its property, a `with` over
// that object reads its `var`s, and it stores the global functions of a string for the names beside it.
import { describe, expect, it } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  runnerOptions,
  scriptRealmOut,
} from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const agrees = (body: string) => agreesWithNode(`var out = "";\n${body}`, true, runnerOptions(), scriptRealmOut);

/** One compile per row; each compares `out` with Node's. */
const agreeing = (rows: Record<string, string>) =>
  it.each(Object.entries(rows))("%s", (_label, body) => agrees(body), SLOW);

describe("#8897 the global functions of a string beside the global object", () => {
  agreeing({
    "attributes, name and length": `var g = this, ds = [Object.getOwnPropertyDescriptor(this, "decodeURI"),
  Object.getOwnPropertyDescriptor(g, "encodeURIComponent"), Object.getOwnPropertyDescriptor(globalThis, "escape")];
for (var i = 0; i < 3; i++) out += [ds[i].value.name, ds[i].value.length, ds[i].writable, ds[i].enumerable, ds[i].configurable] + ";";
out += (ds[0].value === decodeURI) + decodeURI("%41") + ds[1].value("/");`,
    "a replaced one, which a direct call reads": `Object.defineProperty(this, "decodeURI", { value: function () { return "mine"; } });
out += decodeURI("%41") + encodeURI("/ ");`,
    "a deleted one": `out += typeof Object.getOwnPropertyDescriptor(this, "unescape").value; delete this.unescape;
out += typeof unescape; try { unescape("a"); } catch (e) { out += e.name; }`,
  });
});

describe("#8897 a built-in that is no constructor as an array's species", () => {
  agreeing({
    "the TypeError": `var a = [1]; a.constructor = {}; a.constructor[Symbol.species] = parseInt;
["slice", "concat", "splice", "filter", "map"].forEach(function (m) { try { a[m](function () { return true; }); } catch (e) { out += e.name; } });
a.constructor = parseInt; out += a.slice().length;`,
  });
});

describe("#8897 a Script function as a property of the global object", () => {
  agreeing({
    "a replaced function": `var done = $DONE; function $DONE() { return 5; } var n = 0;
globalThis.$DONE = function () { n++; }; function t() { return $DONE(); } t(); out += n + "," + done();`,
    "identity and other values": `function f(a, b) { return a + b; } f.x = 3; var o = { f: f };
out += (globalThis.f === f) + f.x + o.f(1, 1) + [1, 2].map(f).join(); f = 4; out += f + globalThis.f;`,
    "the last of two declarations": `function f() { return 1; } function f() { return 2; } out += f() + globalThis.f();`,
    "a write before the declaration's place": `globalThis.f = 1; function f() {} out += typeof f;`,
    "a delete, which fails": `function f() { return 1; } out += delete globalThis.f; out += f();`,
    "names the program gives the object (#9132)": `var root = null || Function("return this")(), g; g = root; function f() { return 1; } function h() { return 2; }
var was = [f, h]; root.f = function () { return 3; }; g.h = function () { return 4; }; out += [f(), h(), was[0](), was[1](), root.f === f].join();`,
    "a local of such a name": `var self = this; function run() { return 1; } function T() { var self = {}; self.run = 5; return self.run; } out += T() + run();`,
    "generators and async functions": `function* g() { yield 1; } async function a() {} out += typeof globalThis.a + typeof this.g + g().next().value;`,
    "its receiver and arguments": `function f() { return typeof this + arguments.length + (arguments.callee === f); } out += f(1) + globalThis.f(1, 2);`,
  });

  // Node's `vm` answers `configurable: true`, unlike CreateGlobalFunctionBinding (§9.1.1.4.18 step 5 with D false).
  it(
    "is not configurable",
    () =>
      agreesWithNode(
        `var d = Object.getOwnPropertyDescriptor(this, "own"); function own() {}
var out = [d.value === own, d.writable, d.enumerable, d.configurable && typeof process === "object"].join();`,
        true,
        runnerOptions(),
        () => "true,true,true,false",
      ),
    SLOW,
  );
});

describe("#8897 `with (globalThis)`", () => {
  agreeing({
    "vars, functions and writes": `var v = 1; function f() { return v; } with (globalThis) { v = 2; out += v + f(); } out += v;`,
    "names @@unscopables hides": `var v = 1; function f() { return 3; } let count = 0;
globalThis[Symbol.unscopables] = { v: true, f: true };
var ref = function (x) { with (globalThis) { count++; out += v + f(); } var v = x; with (globalThis) { out += v; v = 20; } out += v + "," + globalThis.v; };
ref(10); out += count;`,
    "a lexical name is no property": `let l = 1; with (globalThis) { out += l; l = 2; } out += l;`,
  });
});

describe("#8897 a built-in's name the Script declares", () => {
  // The names of a call's arguments beside the global object may only be text to it.
  agreeing({
    "a `var` of a string function's name": `var escape = 7; function rec(o, s) { return s; } out += rec(this, "escape") + escape;`,
    "a `var` beside a declared alias": `var g = this; var Map = 7; function rec(o, s) { return s; } out += rec(g, "Map") + Map;`,
    "a local of an alias's name": `var o = this; function rec(o, s) { return s; } function t() { var o = {}; return rec(o, "Promise"); }
var Promise = 7; out += t() + Promise;`,
    "a `var` the program writes as a member too (#8762)": `var g = this; function f() { let Map = 1; return Map; } var Set = 7; Set = 8; g.Map = 5; out += Set + typeof Map + f();`,
    "a `let`, which leaves the built-in's property beside it": `let Array;
out += typeof Object.getOwnPropertyDescriptor(this, "Array").value + Array;`,
    "a `var` without a value, which leaves the built-in": `var Map; out += Object.getOwnPropertyDescriptor(this, "Map").value === Map;`,
    "a function's own function, which leaves the built-in": `function t() { function Map() { return "m"; } return Map(); }
out += t() + (Object.getOwnPropertyDescriptor(this, "Map").value === Map);`,
  });

  // The property is the Script's function, which this path does not store: never the built-in's answer.
  it.each([
    [
      "beside `globalThis`",
      `function unescape() {} out += Object.getOwnPropertyDescriptor(globalThis, "unescape").enumerable;`,
    ],
    ["beside `this`", `function Map() {} out += Object.getOwnPropertyDescriptor(this, "Map").enumerable;`],
    ["beside an alias", `var g = this; function Map() {} out += Object.getOwnPropertyDescriptor(g, "Map").enumerable;`],
    [
      "read by a computed key",
      `function escape() { return "mine"; } function rd(o, k) { return o[k]; } var h = rd; out += rd(this, "escape")("a b");`,
    ],
  ])(
    "aborts for a function %s",
    async (_label, body) =>
      expect(await abortsAtRunTime(`var out = "";\n${body}`, runnerOptions(), undefined, scriptRealmOut)).toContain(
        "%GlobalObject%",
      ),
    SLOW,
  );
});

describe("#8897 what still aborts", () => {
  it.each([
    // (#9603) `Object.keys(globalThis)` lists the object's keys (`issue-9603-global-object-enumerable-own-keys.test.ts`).
    // (#9419) Test262's `$262.createRealm` returns such a table of most built-ins, in every program.
    [
      "a table of built-ins beside a store under any key",
      `var o = {}; o["k" + 1] = 1; var table = { Map: globalThis.Map }; var out = String(table.Map === Map);`,
    ],
  ])(
    "aborts for %s",
    async (_label, source) =>
      expect(await abortsAtRunTime(source, runnerOptions(), undefined, freshRealmOut)).toContain("%GlobalObject%"),
    SLOW,
  );

  it("(#9345) answers a built-in read as a member", () => agrees("out += globalThis.Map === Map;"), SLOW);

  it(
    "keeps the plan of `new` beside a function that reads the built-in as a member",
    () =>
      agrees(`function realm() { return { Map: globalThis.Map, Proxy: globalThis.Proxy }; } var o = {}; o["k" + out] = 1;
out += new Map([[1, 2]]).get(1) + ("k" in new Proxy(o, {}));`),
    SLOW,
  );
});
