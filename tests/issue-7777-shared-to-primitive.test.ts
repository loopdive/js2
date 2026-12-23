// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7777 — One shared OrdinaryToPrimitive per program on the Prepared path. The algorithm used to be written out at
// every ToString / ToNumber / `+` site of a value that may be an object or a function; a program now holds it once
// per variant (receiver and hint) its sites call, as a derived function of its initializer, and a site calls it and
// keeps only its own finish. (#8030) Mixed numeric sites also share their slow conversion to f64.
//
// The answers are checked against node in a fresh realm, with a wrong answer that must throw
// (tests/helpers/prepared-node-agreement.ts). The sharing itself is read from the emitted module: the helpers'
// definitions, and what one more conversion site costs.
import { describe, expect, it } from "vitest";
import { BIGINT_ABORT } from "../src/ir/program/dynamic-bigint.js";
import {
  compile,
  requiredPreparedAbortBodies,
  requiredPreparedAbortSites,
  requiredPreparedEmission,
  type Test262CompileOptions,
} from "../src/test262/test262-prepared-entry.js";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  preparedOptions,
  runnerOptions,
  yieldToRpc,
} from "./helpers/prepared-node-agreement.js";
import { compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { watCallTargets, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;
const SLOW_NUMBER = "__to_number_slow";
const HELPERS = [
  SLOW_NUMBER,
  "__to_primitive_function_default",
  "__to_primitive_function_number",
  "__to_primitive_function_string",
  "__to_primitive_object_number",
  "__to_primitive_object_string",
];

const withWat = (): Test262CompileOptions => ({ ...runnerOptions(), emitWat: true });

/** `source` compiled, which must succeed: its binary's size and the shared helpers it defines, sorted. */
async function emitted(source: string) {
  await yieldToRpc();
  const result = await compile(source, withWat());
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  expect(WebAssembly.validate(result.binary)).toBe(true);
  const wat = result.wat!;
  const helpers = watFunctionNames(wat).filter((name) => name.startsWith("__to_primitive_") || name === SLOW_NUMBER);
  const numberCalls = watCallTargets(wat, wat).filter((target) => target === SLOW_NUMBER).length;
  return {
    bytes: result.binary.length,
    helpers: helpers.sort(),
    numberCalls,
    sites: requiredPreparedAbortSites(result),
  };
}

/** A program whose `conv` converts its argument by every hint, `statements` times. */
const converting = (statements: number): string =>
  `var o = { toString: function () { return "o"; } };
var w = new Number(5);
function conv(v) {
  var s = "";
  ${Array.from({ length: statements }, () => "s = s + String(v) + (v + 1) + (+v);").join("\n  ")}
  return s;
}
var out = conv(o) + conv(w);`;

describe("#7777 shared OrdinaryToPrimitive", () => {
  it(
    "objects, functions and wrappers convert by every hint as in node",
    async () => {
      await agreesWithNode(
        `var o = { toString: function () { return "o"; }, valueOf: function () { return 7; } };
var skipped = { toString: function () { return {}; }, valueOf: function () { return "v"; } };
var f = function () { return 1; };
f.toString = function () { return "f"; };
f.valueOf = function () { return f; };
var bare = function () {};
function conv(v) { return String(v) + "|" + (v + 1) + "|" + (+v) + "|" + ("" + v) + "|" + (v == String(v)); }
var thrown;
try { String({ toString: function () { return {}; }, valueOf: function () { return {}; } }); } catch (e) { thrown = e instanceof TypeError; }
var out = [conv(o), conv(skipped), conv(f), conv({}), conv(new Number(5)), conv(new String("s")),
  conv(new Boolean(false)), conv(new Error("x")), String(+bare), String(thrown)].join("/");`,
        true,
        runnerOptions(),
        freshRealmOut,
      );
    },
    SLOW,
  );

  it(
    "ToNumber reads its operand once, observes reentrant changes and propagates a callable's throw",
    async () => {
      const source = `var trace = "", box = {};
function read(b) { return +b.value; }
Object.defineProperty(box, "value", { get: function () { trace += "g"; return current; } });
var current = {
  valueOf: function () {
    trace += "v";
    current = 6;
    var n = read(box);
    this.toString = function () { trace += "s"; return "17"; };
    trace += n;
    return this;
  },
  toString: function () { trace += "stale"; return "9"; }
};
var out = read(box) + ":" + read(box);
current = function () {};
current.valueOf = function () { trace += this === current ? "f" : "wrong"; throw 43; };
current.toString = function () { trace += "late"; return "5"; };
try { read(box); } catch (e) { trace += "!" + e; }
out += ":" + trace;`;
      expect((await emitted(source)).numberCalls).toBeGreaterThan(0);
      await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
    },
    SLOW,
  );

  it(
    "a program holds each variant once, and a conversion site is a call of it",
    async () => {
      const [one, many] = [await emitted(converting(1)), await emitted(converting(21))];
      expect(one.helpers).toEqual(HELPERS);
      expect(many.helpers).toEqual(HELPERS);
      expect(one.numberCalls).toBeGreaterThan(0);
      expect(many.numberCalls).toBeGreaterThan(one.numberCalls);
      // Three conversions and their concatenations cost 4,670 bytes a statement when written out at each site.
      expect((many.bytes - one.bytes) / 20).toBeLessThan(2000);
    },
    SLOW,
  );

  it(
    "a program holds only the variants its sites call",
    async () => {
      // `+` converts by the default hint, which is an object's `number` variant.
      expect((await emitted('var o = { a: 1 };\nvar out = "" + o;')).helpers).toEqual(["__to_primitive_object_number"]);
      // No conversion, no helper: its algorithm would ask the program for the dispatcher.
      const quiet = "var o = { a: 1 };\nvar f = function () { return 1; };\nif (f() !== 1 || o.a !== 1) throw 1;";
      expect((await emitted(quiet)).helpers).toEqual([]);
    },
    SLOW,
  );

  it(
    "shares conversions through a re-export-only entry with an initializing dependency",
    async () => {
      const result = await compileMultiAfterRpc(
        {
          "entry.ts": 'export { probe } from "./dependency";',
          "dependency.ts": `
            var calls = 0;
            export function probe(): number {
              var input = [[1, 2], { toString() { calls++; return "object"; } }, null];
              return input.join("|") === "1,2|object|" ? calls : -1;
            }
          `,
        },
        "entry.ts",
        { ...preparedOptions(), deferTopLevelInit: true, emitWat: true },
      );
      expect(result.errors.map(({ message }) => message)).toEqual([]);
      expect(requiredPreparedEmission(result)?.target).toBe("standalone");
      expect(requiredPreparedAbortBodies(result)).toEqual([]);
      const helpers = watFunctionNames(result.wat!).filter((name) => name.startsWith("__to_primitive_"));
      expect(helpers).toContain("__to_primitive_object_string");
      expect(new Set(helpers).size).toBe(helpers.length);
      const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(result.binary)));
      (exports.__module_init as () => void)();
      const probe = exports.probe as () => number;
      expect(probe()).toBe(1);
      expect(probe()).toBe(2);
    },
    SLOW,
  );

  it(
    "a script without top-level code has no initializer to hold a helper, and converts in place",
    async () => {
      const { helpers } = await emitted(
        'function conv(v) {\n  var o = { toString: function () { return "o"; } };\n  return String(v) + (o + 1);\n}',
      );
      expect(helpers).toEqual([]);
    },
    SLOW,
  );

  it(
    "a BigInt from valueOf still aborts by the original numeric site's name",
    async () => {
      const source = `function read(box) { return +box.value; }
var box = { value: { valueOf: function () { return BigInt("1"); } } };
try { read(box); } catch (e) {}`;
      const { numberCalls, sites } = await emitted(source);
      expect(numberCalls).toBeGreaterThan(0);
      expect(sites!.filter((site) => site.detail === BIGINT_ABORT.toNumber).map((site) => site.name)).toEqual(["read"]);
      await abortsAtRunTime(source, runnerOptions(), BIGINT_ABORT.toNumber);
    },
    SLOW,
  );

  it(
    "`+` of a bound function without stored source aborts by its own reason, at the shared helper",
    async () => {
      const source = "function f() {}\nvar out = f.bind(null) + 1;";
      const reason = "+ of a function: its source text, which the closure does not carry";
      await abortsAtRunTime(source, runnerOptions(), reason);
      const sites = requiredPreparedAbortSites(await compile(source, runnerOptions()))!;
      expect(sites.filter((site) => site.detail === reason).map((site) => site.name)).toEqual([
        "__to_primitive_function_default",
      ]);
    },
    SLOW,
  );
});
