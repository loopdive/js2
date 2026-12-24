// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8897 — the global object holds its functions (`parseInt` …) as values, a write of a built-in as its member is what
// a bare name then reads, and a Script's function declaration the program names beside the object is its property.
import { describe, expect, it } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  refusal,
  runnerOptions,
  scriptRealmOut,
} from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const agrees = (body: string) => agreesWithNode(`var out = "";\n${body}`, true, runnerOptions(), scriptRealmOut);

/** One compile per row; each compares `out` with Node's. */
const agreeing = (rows: Record<string, string>) =>
  it.each(Object.entries(rows))("%s", (_label, body) => agrees(body), SLOW);

describe("#8897 the global functions as values", () => {
  agreeing({
    "attributes, name and length": `var ds = [Object.getOwnPropertyDescriptor(this, "parseInt"), Object.getOwnPropertyDescriptor(this, "parseFloat"),
  Object.getOwnPropertyDescriptor(this, "isNaN"), Object.getOwnPropertyDescriptor(this, "isFinite")];
for (var i = 0; i < 4; i++) out += [ds[i].value.name, ds[i].value.length, ds[i].writable, ds[i].enumerable, ds[i].configurable] + ";";`,
    "calls through a value": `out += ["10", "10", "z"].map(parseInt).join() + ["1.5x", ".5"].map(parseFloat).join();
out += [1, NaN, "x", undefined, null].map(isNaN).join() + [1, Infinity, "2", "x"].map(isFinite).join();`,
    "the conversions of a call through a value": `var p = parseInt, log = "";
var text = { toString: function () { log += "s"; return "ff"; } }, radix = { valueOf: function () { log += "r"; return 16; } };
out += p(text, radix) + log + p("0x1f") + p("9", 4294967298) + p() + parseFloat.call(null, " -0") + (1 / parseFloat.call(null, "-0"));
var n = isNaN; try { n(Symbol()); } catch (e) { out += e.name; }`,
    "no constructor, as an array's species too": `var a = []; a.constructor = {}; a.constructor[Symbol.species] = parseInt;
try { a.slice(); } catch (e) { out += e.name; } a.constructor = parseInt; out += a.slice().length;
try { new parseInt("1"); } catch (e) { out += e.name; } out += "prototype" in isNaN;`,
  });
});

describe("#8897 a built-in written as a member of the global object", () => {
  agreeing({
    "a replaced function": `globalThis.parseFloat = function () { return 7; }; out += parseFloat("1");`,
    "a function an alias replaces and deletes": `var g = this; g.parseInt = function () { return "mine"; };
out += parseInt("5"); delete g.isNaN; try { isNaN(1); } catch (e) { out += e.name; } out += typeof isNaN;`,
    "a defined one": `Object.defineProperty(globalThis, "isNaN", { value: function () { return 7; } }); out += isNaN(1);`,
    "a constructor": `globalThis.Map = 5; out += typeof Map + Map;
globalThis.String = function () { return "x"; }; out += String("a");`,
    "a scope that shadows it": `globalThis.isNaN = 1; { let isNaN = 5; out += isNaN; } (function (isNaN) { out += isNaN; })(8); out += isNaN;`,
    "a new name": `globalThis.x = 1; function f() { return x; } out += f(); globalThis.x++; out += x; delete globalThis.x; out += typeof x;`,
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

describe("#8897 `with (globalThis)` and a called sloppy function", () => {
  agreeing({
    "vars, functions and writes": `var v = 1; function f() { return v; } with (globalThis) { v = 2; out += v + f(); } out += v;`,
    "names @@unscopables hides": `var v = 1; function f() { return 3; } let count = 0;
globalThis[Symbol.unscopables] = { v: true, f: true };
var ref = function (x) { with (globalThis) { count++; out += v + f(); } var v = x; with (globalThis) { out += v; v = 20; } out += v + "," + globalThis.v; };
ref(10); out += count;`,
    "a lexical name is no property": `let l = 1; with (globalThis) { out += l; l = 2; } out += l;`,
    "an own key a called function creates": `(function () { this._a = false; var _a = true; function cb() { return this._a; } out += [1].some(cb); })();`,
  });
});

describe("#8897 what stays refused or aborts", () => {
  it.each([
    [
      "an initialized var of a held function",
      `var parseInt = 5; out += typeof Object.getOwnPropertyDescriptor(this, "parseInt").value;`,
    ],
  ])(
    "refuses %s",
    async (_label, body) =>
      expect(await refusal(`var out = "";\n${body}`, runnerOptions())).toMatch(/binds the global's existing/),
    SLOW,
  );

  // A read member stores nothing: Test262's `$262.createRealm` reads most built-ins that way, in every program.
  it.each([
    ["the own keys of the object", "Object.keys(globalThis).length"],
    ["a built-in read as a member", "(globalThis.Map === Map)"],
  ])(
    "aborts for %s",
    async (_label, read) =>
      expect(await abortsAtRunTime(`var out = "" + ${read};`, runnerOptions(), undefined, freshRealmOut)).toContain(
        "%GlobalObject%",
      ),
    SLOW,
  );

  it(
    "keeps the plan of `new` beside a function that reads the built-in as a member",
    () =>
      agrees(`function realm() { return { Map: globalThis.Map, Proxy: globalThis.Proxy }; } var o = {}; o["k" + out] = 1;
out += new Map([[1, 2]]).get(1) + ("k" in new Proxy(o, {}));`),
    SLOW,
  );
});
