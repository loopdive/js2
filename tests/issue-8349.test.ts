// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8349 — BigInt operators on the Prepared standalone path: exact `+`, `-`, `*` and unary `-` at any width, the
// comparisons of a BigInt with a BigInt, a Number, a string and a Boolean, and the TypeError of mixed arithmetic.
// Each program runs as written and with one wrong answer (`acceptedOnPrepared`).
import { describe } from "vitest";
import { acceptedOnPrepared as accepted } from "./helpers/prepared-accepted-cases.js";

describe("#8349 — BigInt arithmetic is exact on the Prepared path", () => {
  accepted([
    [
      "sum, difference and product",
      "if (1n + 2n !== 3n || 5n - 7n !== -2n || 6n * 7n !== 42n) throw 1;",
      ["42n", "41n"],
    ],
    [
      "a sum that leaves 64 bits and a difference that returns",
      "var edge = 0xFFFFFFFFFFFFFFFFn;\n" +
        "if (edge + 1n !== 0x10000000000000000n || 0x10000000000000000n - 1n !== edge) throw 1;\n" +
        'if ((9223372036854775807n + 1n).toString() !== "9223372036854775808") throw 1;',
      ['"9223372036854775808"', '"-9223372036854775808"'],
    ],
    [
      "a product of two wide values with its sign",
      "var p = 123456789012345678901234567890n * -987654321098765432109876543210n;\n" +
        'if (p.toString() !== "-121932631137021795226185032733622923332237463801111263526900") throw 1;',
      ["-1219326", "1219326"],
    ],
    [
      "the narrow carrier's lowest value on both sides of its edge",
      'if ((-0x8000000000000000n - 1n).toString() !== "-9223372036854775809") throw 1;\n' +
        "if (-9223372036854775808n + 0x8000000000000000n !== 0n || -(9223372036854775808n) !== -9223372036854775808n) throw 1;",
      ['"-9223372036854775809"', '"9223372036854775807"'],
    ],
    [
      "unary minus",
      "var a = 5n;\nif (-a !== 0n - 5n || -(-a) !== a || -0n !== 0n) throw 1;",
      ["-(-a) !== a", "-(-a) === a"],
    ],
    [
      "operands held by bindings, read in a function and returned from it",
      "var x = 10n;\nfunction cube() { return x * x * x; }\nvar y = x * x * x * x * x * x * x * x;\n" +
        'if (y !== 100000000n || typeof y !== "bigint" || cube() !== 1000n || cube() - 1n !== 999n) throw 1;',
      ["cube() !== 1000n", "cube() !== 1000"],
    ],
    ["a string operand still concatenates", 'if (1n + "a" !== "1a" || "a" + 1n !== "a1") throw 1;', ['"a1"', '"a1n"']],
    [
      "an object operand is its primitive",
      "var o = { valueOf() { return 2n; } };\nif (o + 1n !== 3n || 3n * o !== 6n || !(o > 1n)) throw 1;",
      ["3n * o !== 6n", "3n * o !== 5n"],
    ],
  ]);
});

describe("#8349 — BigInt arithmetic with another type is a TypeError", () => {
  const throwsTypeError = (expression: string) =>
    `var caught = 0;\ntry { ${expression}; } catch (e) { caught = e instanceof TypeError ? 1 : 2; }\nif (caught !== 1) throw 1;`;
  accepted(
    (["1n + 1", "1 - 1n", "1n * true", "null + 1n", "1n - undefined"] as const).map(
      (expression) => [expression, throwsTypeError(expression), ["caught !== 1", "caught !== 0"]] as const,
    ),
  );
});

describe("#8349 — BigInt comparisons are exact on the Prepared path", () => {
  accepted([
    [
      "two BigInts, narrow and wide",
      "if (!(1n < 2n) || 2n < 1n || !(2n > 1n) || !(1n <= 1n) || !(1n >= 1n)) throw 1;\n" +
        "if (!(0x10000000000000000n > 0xFFFFFFFFFFFFFFFFn) || !(-0x10000000000000000n < 1n)) throw 1;",
      ["2n < 1n", "2n > 1n"],
    ],
    [
      "a BigInt and a Number, by their mathematical values",
      "if (!(1n < 2) || !(1 < 2n) || 2n < 1 || !(2n > 1.5) || !(1n < 1.5) || 1n < 0.5 || !(-1n < -0.5) || !(0n > -0.5)) throw 1;\n" +
        "if (!(9007199254740993n > 9007199254740992) || 9007199254740993n == 9007199254740992) throw 1;",
      ["9007199254740993n == 9007199254740992", "9007199254740993n != 9007199254740992"],
    ],
    [
      "NaN and the infinities",
      "if (1n < NaN || 1n > NaN || 1n <= NaN || NaN >= 1n || 1n == NaN) throw 1;\n" +
        "if (!(1n < Infinity) || !(1n > -Infinity) || !(0x100000000000000000000n < Infinity)) throw 1;",
      ["1n <= NaN", "1n <= 1"],
    ],
    [
      "loose equality with a Number, a string and a Boolean",
      'if (!(1n == 1) || !(1 == 1n) || 1n == 2 || !(1n == "1") || !("1" == 1n) || 1n == "x" || !(1n == true)) throw 1;\n' +
        'if (!(0n == false) || !(0n == "") || !(0n == -0) || !(0x40000000000000000n == 73786976294838206464)) throw 1;',
      ['1n == "x"', '1n == "1"'],
    ],
    [
      "a string orders as its BigInt, and has no order where it is none",
      'if (!(1n < "2") || !("1" < 2n) || 1n < "x" || "x" > 1n || 1n >= "x") throw 1;',
      ['1n >= "x"', '1n >= "1"'],
    ],
    [
      "undefined and null equal no BigInt, and strict equality keeps the type",
      "if (1n == null || 1n == undefined || 1n === 1 || !(1n === 1n) || !(0n != null)) throw 1;",
      ["1n === 1", "1n == 1"],
    ],
  ]);
});
