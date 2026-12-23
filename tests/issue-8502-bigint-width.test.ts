// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8502 — BigInt.asIntN and BigInt.asUintN on the Prepared path. The answers are node's, in a fresh realm.
import { afterEach, describe, it, vi } from "vitest";
import { BIGINT_ABORT } from "../src/ir/program/dynamic-bigint.js";
import { acceptedOnPrepared as accepted } from "./helpers/prepared-accepted-cases.js";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

/** `source` answers as node in a fresh realm, compiled as the runner compiles a script: with untyped arguments. */
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

/** `answer(f)`: what `f` returns or throws, with the conversions it ran. */
const ANSWER = `var trace = "", out = "";
function answer(f) {
  var text;
  try { var v = f(); text = typeof v + " " + String(v); } catch (e) { text = e.name + ": " + e.message; }
  out += text + " [" + trace + "]\\n";
  trace = "";
}
`;
const BITS = [0, 1, 2, 3, 8, 31, 32, 63, 64, 65, 128];
const VALUES = ["0", "1", "3", "4", "127", "128", "129", "2147483648", "9223372036854775807", "9223372036854775808"];
const WIDE = "12345678901234567890003";

describe("#8502 — BigInt.asIntN and BigInt.asUintN", () => {
  it("answer as node at every width, for narrow and wide values of both signs", async () => {
    const values = [...VALUES, WIDE].flatMap((digits) => [`${digits}n`, `-${digits}n`]);
    await agrees(
      `var out = "", bits = [${BITS.join(", ")}], values = [${values.join(", ")}];
for (var i = 0; i < bits.length; i++) for (var j = 0; j < values.length; j++)
  out += BigInt.asIntN(bits[i], values[j]) + " " + BigInt.asUintN(bits[i], values[j]) + "\\n";`,
    );
  });

  it("convert the bits with ToIndex", async () => {
    const bits = ["undefined", "null", "true", "0 / 0", "-0.9", "3.9", "'3'", "'x'", "[3]", "({})"];
    const outside = ["9007199254740991", "9007199254740992", "-1", "1 / 0", "Symbol()"];
    await agrees(
      `${ANSWER}var bits = [${[...bits, ...outside].join(", ")}];
for (var i = 0; i < bits.length; i++) answer(function () { return BigInt.asIntN(bits[i], 10n); });`,
    );
  });

  it("convert the value with ToBigInt, which takes no Number", async () => {
    const values = ["undefined", "null", "true", "5", "0 / 0", "'1'", "''", "' 0xa '", "'x'", "[10n]", "['1']", "({})"];
    await agrees(
      `${ANSWER}var values = [${values.join(", ")}];
for (var i = 0; i < values.length; i++) answer(function () { return BigInt.asUintN(3, values[i]); });
answer(function () { return BigInt.asIntN(); });
answer(function () { return BigInt.asIntN(3); });
answer(function () { return BigInt.asUintN(2 ** 40, -1n); });
answer(function () { return BigInt.asIntN(2 ** 40, -1n); });`,
    );
  });

  it("convert the bits wholly before the value", async () => {
    const converting = (name: string, letter: string, body: string) =>
      `var ${name} = { valueOf: function () { trace += "${letter}"; ${body} } };\n`;
    await agrees(
      ANSWER +
        converting("bits", "b", "return 3;") +
        converting("negative", "b", "return -1;") +
        converting("throwing", "b", 'throw new RangeError("bits");') +
        converting("value", "v", "return 10n;") +
        converting("number", "v", "return 7;") +
        [
          ["bits", "value"],
          ["negative", "value"],
          ["throwing", "value"],
          ["bits", "number"],
          ["bits", "throwing"],
        ]
          .map(([b, v]) => `answer(function () { return BigInt.asIntN(${b}, ${v}); });`)
          .join("\n"),
    );
  });

  it("are functions: called through a value, untyped, replaced, listed", async () => {
    await agrees(
      `${ANSWER}var asUintN = BigInt.asUintN;
function narrow(bits, value) { return BigInt.asIntN(bits, value) + 1n; }
answer(function () { return asUintN(8, 257n); });
answer(function () { return BigInt.asIntN.call(null, 8, 255n); });
answer(function () { return narrow("8", 255n); });
out += BigInt.asIntN.name + BigInt.asIntN.length + Object.getOwnPropertyNames(BigInt).join() + ("asIntN" in BigInt);
BigInt.asIntN = function () { return 1; };
answer(function () { return BigInt.asIntN(8, 255n); });`,
    );
  });

  it("BigInt(v) converts an object with ToPrimitive(v, number)", async () => {
    await agrees(
      `${ANSWER}var values = [{ valueOf: function () { trace += "v"; return 12n; } }, [7], {},
  { valueOf: function () { throw new RangeError("own"); } }];
for (var i = 0; i < values.length; i++) answer(function () { return BigInt(values[i]); });`,
    );
  });
});

describe("#8502 — review: a `Symbol` of the program's own, and a function as the value", () => {
  // A dynamic `+` would refuse such a program itself (#8037), so each answer is compared.
  const OWN_SYMBOL = "(function () { var Symbol = 3; if (Symbol !== 3) throw 1; })();\n";
  accepted([
    [
      "BigInt is a function",
      `${OWN_SYMBOL}if (typeof BigInt !== "function") throw 1;`,
      ['!== "function"', '!== "undefined"'],
    ],
    [
      "BigInt converts primitives, called by name, through a value and in a function",
      `${OWN_SYMBOL}var g = BigInt; function f(x) { return BigInt(x); }
if (BigInt("5") !== 5n || BigInt(5) !== 5n || g("7") !== 7n || f(true) !== 1n || f(4n) !== 4n) throw 1;
var caught = 0; try { f(1.5); } catch (e) { caught = 1; } if (caught !== 1) throw 1;`,
      ["!== 7n", "!== 8n"],
    ],
    [
      "with a `Symbol` of the script",
      'var Symbol = 3; if (Symbol !== 3 || BigInt("5") !== 5n) throw 1;',
      ["!== 5n", "!== 6n"],
    ],
    [
      "beside a member of the program's own named asIntN",
      `${OWN_SYMBOL}var own = { asIntN: function (bits, value) { return value; } }; if (own.asIntN(1, 5n) !== 5n) throw 1;`,
      ["!== 5n", "!== 6n"],
    ],
  ]);

  const caught = (call: string) => `try { ${call}; } catch (e) {}`;
  const stops = (source: string, reason: string) => abortsAtRunTime(source, runnerOptions(), reason);

  it("and stops by name at an object", async () => {
    await stops(`${OWN_SYMBOL}var o = {}; ${caught("BigInt(o)")}`, BIGINT_ABORT.object);
  });

  it("a built-in function's text is no BigInt, a function's own conversion is asked", async () => {
    await agrees(
      `var out = "", f = function () {};
[function () { return BigInt(Math.max); }, function () { return BigInt.asUintN(16, Math.max); }].forEach(function (g) {
  try { out += g(); } catch (e) { out += e.name; }
});
f.valueOf = function () { return 7n; };
out += BigInt(f) + BigInt.asUintN(2, f);`,
    );
  });

  it("the text of the program's own functions is no BigInt, a bound function's is not known", async () => {
    await agrees(`${ANSWER}var f = function () {};
answer(function () { return BigInt(f); });
answer(function () { return BigInt.asUintN(16, f); });`);
    const text = "ordering or ToBigInt of a function: its source text, which the closure does not carry";
    await stops(`var f = function () {}.bind(); ${caught("BigInt(f)")}`, text);
  });
});
