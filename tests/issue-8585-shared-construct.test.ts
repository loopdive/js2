// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8585 — `new` of a value is one shared function per operand count. Each site used to write every construction a
// value may ask for, which with TypedArrays is about 1,900 instructions a site. The answers are checked against node in
// a fresh realm (tests/helpers/prepared-node-agreement.ts); the sharing is read from the emitted module.
import { describe, expect, it } from "vitest";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { compileAfterRpc, compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import {
  abortBodies,
  agreesWithNode,
  freshRealmOut,
  preparedOptions,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;
const SHARED = "__construct:";
const NAMES_A_TYPED_ARRAY = `var bytes = [Uint8Array];`;

async function emitted(source: string) {
  const result = await compileAfterRpc(source, {
    ...runnerOptions(),
    emitWat: true,
  });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  const wat = result.wat!;
  const shared = (names: readonly string[]) => names.filter((name) => name.startsWith(SHARED)).sort();
  return {
    functions: shared(watFunctionNames(wat)),
    calledBy: (name: string) => shared(watCallTargets(wat, watFunction(wat, name))),
  };
}

const OUTCOME = `function make(C, a) { return new C(a); }
function outcome(C, a) {
  try { return String(make(C, a)); } catch (e) { return e instanceof TypeError ? "TypeError" : String(e); }
}`;

describe("#8585 `new` of a value", () => {
  it.each([
    [
      "a source function, its object result, its prototype and a callee that is none",
      `${OUTCOME}
function Point(x) { this.x = x; }
Point.prototype.toString = function () { return "point " + this.x; };
function Other() { return { toString: function () { return "other"; } }; }
var arrow = [function () { return () => 1; }][0]();
var plain = { m() {} };
var out = [make(Point, 3) instanceof Point, outcome(Point, 3), outcome(Other), outcome(arrow), outcome(plain.m),
  outcome(undefined), outcome(null), outcome(7), outcome("s"), outcome({})].join("|");`,
    ],
    [
      "the constructors the realm holds",
      `${OUTCOME}
var out = [outcome(Number, "12"), typeof make(Number, 1), outcome(String, 5), outcome(Boolean, 0),
  outcome(Object, 4), typeof make(Object, 4)].join("|");`,
    ],
    [
      "a TypedArray of a length, an array, an iterable, a TypedArray and a buffer",
      `${OUTCOME}
var from = [2, [1, 300, 3], new Set([4, 5]), new Int16Array([6, -7]), new Uint8Array([1, 2, 3, 4]).buffer, { length: 1, 0: 9 }];
var kinds = [Uint8Array, Int16Array, Float64Array];
var out = "";
for (var k = 0; k < 2; k++) for (var i = 0; i < from.length; i++) out += outcome(kinds[k], from[i]) + ";";
out += outcome(kinds[2], from[1]) + new Uint8Array(from[1]) + new Uint8Array(from[3]) + new Uint8Array(2).length;`,
    ],
    [
      "a bound function and one that observes new.target",
      `${OUTCOME}
function Seen(a) { this.seen = new.target === Seen; this.a = a; }
Seen.prototype.toString = function () { return this.seen + ":" + this.a; };
var out = [outcome(Seen, 1), outcome(Seen.bind(null, 8), 9)].join("|");`,
    ],
    [
      "a constructor of the realm named at the site, in a program with proxies",
      `var p = new Proxy({ a: 1 }, {});
var out = [p.a, new Set([1, 1]).size, new Error("text").message, new Uint8Array([7])[0]].join("|");`,
    ],
    [
      "a proxy with and without a trap",
      `${OUTCOME}
function Point(x) { this.x = x; }
Point.prototype.toString = function () { return "point " + this.x; };
var trapped = new Proxy(Point, { construct: function (t, list) { return { passed: list.length }; } });
var wrong = new Proxy(Point, { construct: function () { return 1; } });
var out = [make(trapped, 1).passed, outcome(new Proxy(Point, {}), 2), outcome(wrong), outcome(new Proxy({}, {}))].join("|");`,
    ],
    [
      "a prototype that is a primitive, and setters on the prototype chain and on Object.prototype",
      `${OUTCOME}
function Bare(v) { this.set = v; this.root = v; }
Bare.prototype = 1;
Object.defineProperty(Object.prototype, "root", { set: function (v) { seen += "root" + v; }, configurable: true });
var seen = "";
function Chained(v) { this.set = v; this.root = v; }
Object.defineProperty(Chained.prototype, "set", { set: function (v) { seen += "set" + v; } });
var a = make(Bare, 1), b = make(Chained, 2);
var out = [Object.getPrototypeOf(a) === Object.prototype, a.set, b.hasOwnProperty("set"), seen].join("|");
delete Object.prototype.root;`,
    ],
    [
      "a source function named at the site, then reassigned to what is none",
      `${NAMES_A_TYPED_ARRAY}
function C(a) { this.a = a; }
function made(a) { return new C(a); }
var out = "" + made(5).a;
C = bytes[0];
out += "|" + made([1, 2]) + "|" + made(3).length;
C = 1;
try { made(1); } catch (e) { out += "|" + (e instanceof TypeError); }`,
    ],
    [
      "the operands in order, before the callee is tested",
      `${NAMES_A_TYPED_ARRAY}
var log = "", held = { get C() { log += "c"; return 1; } };
function arg(n) { log += n; return n; }
try { new held["C"](arg(1), arg(2)); } catch (e) { log += e instanceof TypeError; }
var out = log;`,
    ],
  ])(
    "%s",
    async (_name, source) => {
      await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
    },
    SLOW,
  );

  it(
    "is one function per operand count, however many sites construct",
    async () => {
      const { functions, calledBy } = await emitted(`${NAMES_A_TYPED_ARRAY}
function one(C, a) { return [new C(a), new C(a)]; }
function two(C, a) { return new C(a, a); }
var out = String(one(bytes[0], [1])) + two(bytes[0], 1);`);
      expect(functions).toEqual([`${SHARED}1`, `${SHARED}2`]);
      expect(calledBy("one")).toEqual([`${SHARED}1`, `${SHARED}1`]);
      expect(calledBy("two")).toEqual([`${SHARED}2`]);
    },
    SLOW,
  );

  it(
    "is asked for whatever the arguments, where the value may be a proxy as well as a TypedArray",
    async () => {
      const { calledBy } = await emitted(`${NAMES_A_TYPED_ARRAY}
var values = [new Proxy(bytes[0], {})];
function made(C) { return new C(1).length + new C(2).length; }
var out = "" + made(values[0]);`);
      expect(calledBy("made")).toEqual([`${SHARED}1`, `${SHARED}1`]);
    },
    SLOW,
  );

  it.each([
    [
      "a function named at the site, where the realm's constructors are none of the program's values",
      `function Point(x) { this.x = x; }\nvar out = "" + new Point(1).x;`,
    ],
    [
      "a TypedArray of a length, named or not",
      `${NAMES_A_TYPED_ARRAY}\nvar out = new Uint8Array(4).length + new bytes[0](4);`,
    ],
  ])(
    "is not asked for by %s",
    async (_name, source) => {
      expect((await emitted(source)).functions).toEqual([]);
    },
    SLOW,
  );

  it(
    "leaves a refusal to the function that constructs, in a program with a `Symbol` of its own",
    async () => {
      const refused = await abortBodies(
        `function use(a) { return new Uint8Array(a); }
function own(Symbol) { return Symbol; }
own(1);
var out = "fine";`,
        runnerOptions(),
      );
      expect(refused).toEqual([expect.stringMatching(/^use: .*in a program that names 'Symbol'/)]);
    },
    SLOW,
  );

  it.each([
    ["by the shared function", `new C([1, 2])[1]`, "[Uint8Array][0]", 2, [`${SHARED}1`]],
    ["at the site in a program that shares no functions", `new C(4).x`, "Point", 4, []],
  ])(
    "works in a module whose importing entry has no top-level code, %s",
    async (_name, expression, callee, answer, functions) => {
      const run = async (expected: number) => {
        const files = {
          "./entry.js": 'export { v } from "./lib.js";',
          "./lib.js": `function Point(x) { this.x = x; }
function read(C) { return ${expression}; }
export var v = read(${callee}) === ${expected} ? 1 : 0;
if (v !== 1) throw new Error("other answer");`,
        };
        const result = await compileMultiAfterRpc(files, "./entry.js", {
          ...preparedOptions(),
          emitWat: true,
        });
        expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
        expect(watFunctionNames(result.wat!).filter((name) => name.startsWith(SHARED))).toEqual(functions);
        return () => instantiatePreparedArtifact(result);
      };
      expect(await run(answer)).not.toThrow();
      expect(await run(answer + 1)).toThrow();
    },
    SLOW,
  );
});
