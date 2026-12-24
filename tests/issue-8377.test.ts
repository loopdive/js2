// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8377 — the remaining BigInt operators on the Prepared standalone path: `/ % **`, the shifts, `& | ^ ~`, `++`/`--`
// and every compound assignment, exact at any width, with their RangeErrors and TypeErrors. Each program runs as
// written and with one wrong answer (`acceptedOnPrepared`).
import { describe } from "vitest";
import { acceptedOnPrepared as accepted } from "./helpers/prepared-accepted-cases.js";

const WIDE =
  "var w = 123456789012345678901234567890n, v = -987654321098765432109876543210n, e = 0xFFFFFFFFFFFFFFFFn;\n";
const thrown = (expression: string, error: string): string =>
  `var c = 0; try { ${expression}; } catch (x) { if (x instanceof ${error}) c = 1; } if (c !== 1) throw 1;`;

describe("#8377 — BigInt division, remainder and exponentiation are exact on the Prepared path", () => {
  accepted([
    [
      "a quotient truncates toward zero and a remainder takes the dividend's sign",
      "if (-7n / 2n !== -3n || -7n % 2n !== -1n || 7n / -2n !== -3n || 7n % -2n !== 1n || 0n / 5n !== 0n) throw 1;",
      ["-7n % 2n !== -1n", "-7n % 2n !== 1n"],
    ],
    [
      "wide dividends and divisors",
      WIDE +
        "if (w / 7n !== 17636684144620811271604938270n || w % 7n !== 0n || v / w !== -8n) throw 1;\n" +
        "if (v % w !== -9000000000900000000090n || (e + 1n) / e !== 1n || (e + 1n) % e !== 1n) throw 1;\n" +
        "if (w / (e + 1n) !== 6692605942n || -0x8000000000000000n / -1n !== 9223372036854775808n) throw 1;",
      ["6692605942n", "6692605943n"],
    ],
    [
      "powers on both sides of 64 bits",
      WIDE +
        "if (3n ** 40n !== 12157665459056928801n || (-3n) ** 41n !== -36472996377170786403n) throw 1;\n" +
        "if (2n ** 64n !== 18446744073709551616n || (-2n) ** 63n !== -9223372036854775808n || 5n ** 0n !== 1n) throw 1;\n" +
        "if (w ** 3n !== 1881676372353657772546716040589641726257477229849409426207693797722198701224860897069000n) throw 1;",
      ["-36472996377170786403n", "36472996377170786403n"],
    ],
    [
      "a unit base at an exponent no memory could count",
      "var huge = 0x100000000000000000001n;\nif (1n ** huge !== 1n || (-1n) ** huge !== -1n || 0n ** huge !== 0n) throw 1;",
      ["(-1n) ** huge !== -1n", "(-1n) ** huge !== 1n"],
    ],
    ["a zero divisor is a RangeError", thrown("1n / 0n", "RangeError"), ["RangeError", "TypeError"]],
    ["a zero modulus is a RangeError", thrown("1n % 0n", "RangeError"), ["RangeError", "TypeError"]],
    ["a negative exponent is a RangeError", thrown("2n ** -1n", "RangeError"), ["RangeError", "TypeError"]],
  ]);
});

describe("#8377 — BigInt shifts and bitwise operators read the two's complement", () => {
  accepted([
    [
      "shifts across limb edges, both ways",
      WIDE +
        "if (1n << 64n !== 18446744073709551616n || -1n << 63n !== -9223372036854775808n) throw 1;\n" +
        "if (w << 70n !== 145752050628652680975897013633443949312730317455360n || w >> 70n !== 104571967n) throw 1;\n" +
        "if (1n << -1n !== 0n || 8n >> -2n !== 32n || (e + 1n) >> 64n !== 1n) throw 1;",
      ["104571967n", "104571968n"],
    ],
    [
      "a right shift of a negative value rounds down",
      WIDE +
        "if (v >> 70n !== -836575751n || -1n >> 100n !== -1n || -5n >> 1n !== -3n) throw 1;\n" +
        "if (-(e + 1n) >> 64n !== -1n || -(e + 2n) >> 64n !== -2n) throw 1;",
      ["-836575751n", "-836575750n"],
    ],
    [
      "and, or and xor of mixed signs and widths",
      WIDE +
        "if ((w & v) !== 121512828827855409466171785234n || (w | v) !== -985710360914275162674813760554n) throw 1;\n" +
        "if ((w ^ v) !== -1107223189742130572140985545788n || (-1n & e) !== e || (-5n | 3n) !== -5n) throw 1;\n" +
        "if ((-5n ^ (e + 1n)) !== -18446744073709551621n || (e & (e + 1n)) !== 0n) throw 1;",
      ["-18446744073709551621n", "18446744073709551621n"],
    ],
    [
      "the complement",
      WIDE +
        "if (~w !== -123456789012345678901234567891n || ~v !== 987654321098765432109876543209n) throw 1;\n" +
        "if (~0n !== -1n || ~-1n !== 0n || ~e !== -18446744073709551616n) throw 1;",
      ["~-1n !== 0n", "~-1n !== 1n"],
    ],
    [
      "past the size limit a shift and a power are RangeErrors, and zero is zero",
      "var c = '', huge = 1n << 40n, count = 0xFFFFFFFFn;\n" +
        "function f(g) { try { g(); } catch (e) { c += e.name + ': ' + e.message + ';'; } }\n" +
        "f(function () { 1n << huge; }); f(function () { -1n >> -huge; }); f(function () { 2n ** huge; });\n" +
        "f(function () { 2n ** -1n; }); f(function () { 2n ** -huge; });\n" +
        "var size = 'RangeError: Maximum BigInt size exceeded;', sign = 'RangeError: Exponent must be positive;';\n" +
        "if (c !== size + size + size + sign + sign) throw c;\n" +
        "if (0n << count !== 0n || 0n << huge !== 0n || 0n >> -huge !== 0n || 5n >> huge !== 0n) throw 1;",
      ["0n << huge !== 0n", "0n << huge !== 1n"],
    ],
    ["an unsigned shift is a TypeError", thrown("1n >>> 0n", "TypeError"), ["TypeError", "RangeError"]],
    ["a BigInt and a Number do not mix", thrown("1n << 1", "TypeError"), ["TypeError", "RangeError"]],
  ]);
});

describe("#8377 — BigInt updates and compound assignments", () => {
  accepted([
    [
      "++ and -- answer the old or the new value",
      "var x = 9223372036854775807n;\nvar old = x++;\n" +
        "if (old !== 9223372036854775807n || x !== 9223372036854775808n || --x !== old || x-- !== old) throw 1;\n" +
        "if (++x !== old) throw 1;",
      ["x !== 9223372036854775808n", "x !== 9223372036854775807n"],
    ],
    [
      "every compound assignment in turn",
      "var x = 10n;\nx += 5n; x -= 1n; x *= 3n; x /= 4n; x %= 7n; x **= 3n; x <<= 70n; x >>= 68n; x &= 6n; x |= 1n;\n" +
        "x ^= 15n;\nif (x !== 10n) throw 1;",
      ["x !== 10n", "x !== 11n"],
    ],
    [
      "on a property, an element and a captured binding",
      'var o = { p: 5n };\no.p++; ++o.p; o.p **= 2n; o.p <<= 1n; o["p"] %= 9n;\n' +
        "var a = [3n];\na[0]--; a[0] *= 4n; a[0] /= 3n;\n" +
        "function counter() { var c = 1n; return function () { c *= 2n; c++; return c; }; }\n" +
        "var next = counter();\nnext();\nif (o.p !== 8n || a[0] !== 2n || next() !== 7n) throw 1;",
      ["next() !== 7n", "next() !== 6n"],
    ],
    [
      "an operand that is an object with a BigInt value",
      "var o = { valueOf() { return 6n; } };\nvar t = 2n;\nif (t * o !== 12n || o / t !== 3n || (o & 3n) !== 2n) throw 1;",
      ["o / t !== 3n", "o / t !== 2n"],
    ],
    [
      "a binding the checker types as BigInt that holds a Number",
      "var x = 5n;\nx = 7;\n" +
        "if (x % 4 !== 3 || x ** 2 !== 49 || x / 2 !== 3.5 || x << 2 !== 28 || x >>> 1 !== 3 || ~x !== -8) throw 1;\n" +
        "x++;\nif (x !== 8) throw 1;",
      ["x !== 8", "x !== 9"],
    ],
    ["a compound division by zero", thrown("var x = 1n; x /= 0n", "RangeError"), ["RangeError", "TypeError"]],
  ]);
});

// The int32 fast path of a bitwise operator reads a nested bitwise operand as an int32 from its syntax. Over BigInts
// that operand is a carrier of any size, so each of these was a wrong answer, a missing TypeError or a compiler crash.
describe("#8377 — a bitwise operator nested in another one computes on BigInts", () => {
  const VARS = "var x = 5n, y = 6n, h = 1n;\n";
  accepted([
    [
      "bitwise operators on both sides of a bitwise operator",
      VARS +
        "if (((x << 8n) | (x >> 8n)) !== 1280n || ((x & 0xffn) ^ (y & 0xffn)) !== 3n) throw 1;\n" +
        "if ((5n & 3n | 8n ^ 1n) !== 9n || ((x & 3n) + (x & 1n) | (x & 4n)) !== 6n) throw 1;",
      ["!== 1280n", "!== 1281n"],
    ],
    [
      "inside a function, and through names that hold bitwise results",
      "function f(h) { return ((h << 13n) | (h >> 51n)) === 8192n; }\n" +
        "function g() { var x = 7n; const y = x & 3n, z = x >> 1n; return (y | z) === 3n && String(y | z) === '3'; }\n" +
        "var x = 7n; const y = x & 3n, z = x >> 1n;\n" +
        "if (!f(1n) || !g() || (y | z) !== 3n) throw 1;",
      ["=== 8192n", "=== 8193n"],
    ],
    [
      "as an assigned value, a condition and a loop's step",
      VARS +
        "x = (x & 1n) | (x & 4n); var r = 0; if ((x & 4n) | (x & 1n)) r = 1;\n" +
        "function s(v) { let y = v & 3n; for (let i = 0; i < 3; i++) y = (y << 1n) ^ 1n; return y; }\n" +
        "if (x !== 5n || r !== 1 || s(7n) !== 31n) throw 1;",
      ["s(7n) !== 31n", "s(7n) !== 30n"],
    ],
    ...["(x & 1n) | 2", "2 | (x & 1n)", "(x & 1n) << 2", "(x | 1n) ^ 2", "(x & 3n) >>> 0", "(x & 1n) | 0"].map(
      (mix): [string, string, [string, string]] => [
        `${mix} mixes a BigInt and a Number`,
        VARS + thrown(mix, "TypeError"),
        ["TypeError", "RangeError"],
      ],
    ),
    [
      "a binding typed as a BigInt that holds a Number",
      "var x = 5n; x = 6;\nif (((x | 0) | 1) !== 7 || ((x & 3) | (x << 2)) !== 26 || ((x | 0) >>> 0) !== 6) throw 1;",
      ["!== 26", "!== 27"],
    ],
  ]);
});

describe("#8377 — review of 8469: ToPrimitive's hint", () => {
  accepted([
    [
      "every operator asks an object beside a BigInt with hint number",
      "var hints = '';\nvar o = { [Symbol.toPrimitive]: function (h) { hints += h + ' '; return 5n; } };\n" +
        "if (o / 2n !== 2n || 7n % o !== 2n || o ** 2n !== 25n || o << 1n !== 10n || (o & 4n) !== 4n) throw 1;\n" +
        "if (hints !== 'number number number number number ') throw 1;",
      ["o ** 2n !== 25n", "o ** 2n !== 24n"],
    ],
  ]);
});

describe("#8377 — logical assignment (#8468) and `+=` over BigInts", () => {
  const VALUES = "var log = '', values = [0n, 5n, 0, 'a', undefined];\n";
  const step = (target: string) =>
    `${target} &&= 1n; log += typeof t(); r(); ${target} ||= 1n; log += typeof t(); r(); ${target} ??= 1n; log += typeof t(); r();`;
  const answers = "bigintbigintbigintbigintbigintbigintnumberbigintnumberbigintstringstringundefinedbigintbigint";
  const body = (declaration: string, target: string) =>
    `${VALUES}for (var i = 0; i < values.length; i++) { ${declaration} = values[i]; ` +
    `var t = function () { return ${target}; }, r = function () { ${target} = values[i]; }; ${step(target)} }\n` +
    `if (log !== "${answers}") throw 1;\n` +
    `${target} = 5n; ${target} += 1n; if (${target} !== 6n) throw 1; ${target} = 's'; ${target} += 1n; if (${target} !== 's1') throw 1;\n` +
    `${target} = 1; ${thrown(`${target} += 1n`, "TypeError")}`;
  const wrong: [string, string] = ["!== 6n", "!== 7n"];
  accepted([
    ["of a variable", body("var x", "x"), wrong],
    ["of a property", body("var o = {}; o.p", "o.p"), wrong],
    ["of an element", body("var a = [0], k = 0; a[k]", "a[k]"), wrong],
  ]);
});
