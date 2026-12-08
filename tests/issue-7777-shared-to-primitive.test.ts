// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7777 — One shared OrdinaryToPrimitive per program on the Prepared path. The algorithm used to be written out at
// every ToString / ToNumber / `+` site of a value that may be an object or a function; a program now holds it once
// per variant (receiver and hint) its sites call, as a derived function of its initializer, and a site calls it and
// keeps only its own finish.
//
// The answers are checked against node in a fresh realm, with a wrong answer that must throw
// (tests/helpers/prepared-node-agreement.ts). The sharing itself is read from the emitted module: the helpers'
// definitions, and what one more conversion site costs.
import { describe, expect, it } from "vitest";
import {
  compile,
  requiredPreparedAbortSites,
  type Test262CompileOptions,
} from "../src/test262/test262-prepared-entry.js";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  runnerOptions,
  yieldToRpc,
} from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const HELPERS = [
  "__to_primitive_function_default",
  "__to_primitive_function_number",
  "__to_primitive_function_string",
  "__to_primitive_object_number",
  "__to_primitive_object_string",
];

const withWat = (): Test262CompileOptions => ({ ...runnerOptions(), emitWat: true });

/** `source` compiled, which must succeed: its binary's size and the shared helpers it defines, sorted. */
async function emitted(source: string): Promise<{ readonly bytes: number; readonly helpers: string[] }> {
  await yieldToRpc();
  const result = await compile(source, withWat());
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  expect(WebAssembly.validate(result.binary)).toBe(true);
  const helpers = [...result.wat!.matchAll(/\(func \$(__to_primitive_\w+)/g)].map((match) => match[1]!);
  return { bytes: result.binary.length, helpers: helpers.sort() };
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
    "a program holds each variant once, and a conversion site is a call of it",
    async () => {
      const [one, many] = [await emitted(converting(1)), await emitted(converting(21))];
      expect(one.helpers).toEqual(HELPERS);
      expect(many.helpers).toEqual(HELPERS);
      // Three conversions and their concatenations: 1,124 bytes a statement here, 4,670 written out at each site.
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
    "`+` of a function without a toString aborts by its own reason, at the shared helper",
    async () => {
      const source = "var f = function () {};\nvar out = f + 1;";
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
