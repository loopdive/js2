// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8502 — BigInt.asIntN and BigInt.asUintN on the Prepared path. The answers are node's, in a fresh realm.
import { afterEach, describe, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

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
