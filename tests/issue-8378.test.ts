// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8378 — a BigInt the checker cannot see (an untyped parameter, a member of an untyped object) under the numeric
// operators on the Prepared standalone path, ToNumber's TypeError for a BigInt, and `Number(v)` of one. Each program
// runs as written and with one wrong answer (`acceptedOnPrepared`).
import { describe } from "vitest";
import { acceptedOnPrepared as accepted } from "./helpers/prepared-accepted-cases.js";

const ID = "function id(x) { return x; }\n";
const thrown = (expression: string, error: string): string =>
  `${ID}var c = 0; try { ${expression}; } catch (x) { if (x instanceof ${error}) c = 1; } if (c !== 1) throw 1;`;

describe("#8378 — numeric operators on a BigInt the checker types as any", () => {
  accepted([
    [
      "a function of untyped parameters computes with BigInts and with Numbers",
      "function mul(a, b) { return a * b; }\nfunction neg(a) { return -a; }\nfunction inc(a) { a++; return a; }\n" +
        "if (mul(2n, 3n) !== 6n || neg(3n) !== -3n || inc(3n) !== 4n) throw 1;\n" +
        'if (mul(2, 3) !== 6 || neg(3) !== -3 || inc(3) !== 4 || typeof mul(2, 3) !== "number") throw 1;',
      ["inc(3n) !== 4n", "inc(3n) !== 4"],
    ],
    [
      "every operator on a BigInt out of an untyped call",
      ID +
        "var a = id(5n);\n" +
        "if (a - 1n !== 4n || a / 2n !== 2n || a % 2n !== 1n || a ** 2n !== 25n || a << 1n !== 10n) throw 1;\n" +
        "if ((a & 4n) !== 4n || ~a !== -6n || -a !== -5n) throw 1;\n" +
        "a++;\nvar b = a--;\na *= 3n;\na -= 1n;\nif (a !== 14n || b !== 6n) throw 1;",
      ["a !== 14n", "a !== 15n"],
    ],
    [
      "a member of a binding the checker types by an earlier declaration",
      "var x = 0n;\nvar x = { y: 0n };\nvar z = [null, [null, null, 0n]];\n" +
        "if (x.y++ !== 0n || x.y !== 1n || z[1][2]++ !== 0n || ++z[1][2] !== 2n) throw 1;",
      ["++z[1][2] !== 2n", "++z[1][2] !== 1n"],
    ],
    [
      "the Numbers, strings, null and undefined of such a program keep their answers",
      ID +
        "var big = 1n;\nvar n = id(7);\n" +
        "if (n - 1 !== 6 || n * 2 !== 14 || n / 2 !== 3.5 || n % 4 !== 3 || -n !== -7 || ~n !== -8) throw 1;\n" +
        "if (n << 1 !== 14 || n >>> 1 !== 3 || id('3') * 2 !== 6 || id(null) * 5 !== 0 || id(true) * 5 !== 5) throw 1;\n" +
        "n++;\nif (n !== 8 || !isNaN(id(undefined) - 1)) throw 1;",
      ["n !== 8", "n !== 7"],
    ],
    [
      "an operator over the result of another, of a call and of a local the checker takes for a number",
      "function mul(a, b) { return a * b; }\nfunction chain(a, b) { return mul(a, b) * a - -b; }\n" +
        "function locals(a, b) { var c = a * b; let d = c - a; d = d * d; return d; }\n" +
        "function member(a) { var o = {}; o.x = a * a; return o.x - a; }\nfunction bits(a, b) { return (a & b) | (a ^ b); }\n" +
        "if (chain(2n, 3n) !== 15n || locals(2n, 3n) !== 16n || member(3n) !== 6n || bits(6n, 3n) !== 7n) throw 1;\n" +
        "if (chain(2, 3) !== 15 || locals(2, 3) !== 16 || member(3) !== 6 || bits(6, 3) !== 7) throw 1;",
      ["locals(2n, 3n) !== 16n", "locals(2n, 3n) !== 16"],
    ],
    [
      "a top-level let or const the checker types as a number",
      ID +
        "let x = id(2n) * id(5n);\nconst y = x * x;\nlet z = 5;\nz = id(2n) * id(3n);\nlet n = id(4) * id(5);\nn -= 1;\n" +
        "if (x !== 10n || y !== 100n || z !== 6n || n !== 19) throw 1;",
      ["y !== 100n", "y !== 100"],
    ],
    [
      "nested bitwise operators over untyped Numbers and BigInts",
      "function mask(a, b) { return ((a & b) | (a << b)) ^ b; }\nfunction leaf(a) { return ((a | 0) + 1) | 0; }\n" +
        "if (mask(7n, 3n) !== 56n || mask(7, 3) !== 56 || leaf(5.5) !== 6) throw 1;",
      ["mask(7n, 3n) !== 56n", "mask(7n, 3n) !== 56"],
    ],
    ["a BigInt and a Number do not mix", thrown("id(5n) * 2", "TypeError"), ["TypeError", "RangeError"]],
    ["a Number and a BigInt do not mix", thrown("2 - id(5n)", "TypeError"), ["TypeError", "RangeError"]],
    [
      "an operator beside a Number answers a Number, also where a number is expected",
      ID +
        "var big = 1n;\nfunction f(o) { return { n: o.a * 2, m: 10 - o.a }; }\n" +
        "var r = f({ a: 2 });\nvar b = new ArrayBuffer(id(2) * 4);\n" +
        "if (r.n !== 4 || r.m !== 8 || b.byteLength !== 8) throw 1;",
      ["r.m !== 8", "r.m !== 9"],
    ],
    [
      "a numeric and a relational operator ask an object for a number, `+` for the default",
      `${ID}var big = id(1n); var o = {};\no[Symbol.toPrimitive] = function (hint) { return hint === 'number' ? 7n : hint === 'default' ? 100n : 'x'; };\n` +
        "if (id(o) * 2n !== 14n || !(id(o) < 8) || !(id(o) < 8n) || id(o) + 1n !== 101n || Number(id(o)) !== 7) throw 1;",
      ["id(o) * 2n !== 14n", "id(o) * 2n !== 200n"],
    ],
    ["an unsigned shift of BigInts", thrown("id(1n) >>> id(1n)", "TypeError"), ["TypeError", "RangeError"]],
  ]);
});

describe("#8378 — ToNumber of a BigInt throws, Number(v) converts", () => {
  accepted([
    ["unary + of a BigInt literal", thrown("+5n", "TypeError"), ["TypeError", "RangeError"]],
    ["unary + of an untyped BigInt", thrown("+id(5n)", "TypeError"), ["TypeError", "RangeError"]],
    ["Math.abs of a BigInt", thrown("Math.abs(5n)", "TypeError"), ["TypeError", "RangeError"]],
    ["isNaN of a BigInt", thrown("isNaN(id(5n))", "TypeError"), ["TypeError", "RangeError"]],
    [
      "Number(v) of a BigInt is its value, and of any other value ToNumber",
      ID +
        "if (Number(5n) !== 5 || Number(id(-7n)) !== -7 || Number(id(0x20000000000000n)) !== 9007199254740992) throw 1;\n" +
        "if (Number(id('8')) !== 8 || Number(id(3)) !== 3 || Number() !== 0 || !isNaN(Number(id(undefined)))) throw 1;",
      ["Number(id(-7n)) !== -7", "Number(id(-7n)) !== 7"],
    ],
    [
      "new Number(v) and Number as a function value convert a BigInt too",
      "if (new Number(3n).valueOf() !== 3 || Number.call(null, 4n) !== 4 || [1n, 2n].map(Number).join() !== '1,2') throw 1;",
      ["valueOf() !== 3", "valueOf() !== 4"],
    ],
    [
      "Number(v) of an object whose valueOf answers a BigInt",
      `${ID}var o = { valueOf() { return 6n; } };\nif (Number(o) !== 6 || Number(id(o)) !== 6 || new Number(o).valueOf() !== 6) throw 1;`,
      ["Number(o) !== 6", "Number(o) !== 7"],
    ],
  ]);
});

// The int32 fast path of a bitwise operator must not read a nested bitwise operand as an int32 where its operands may
// be BigInts the checker cannot see (#8377's review, for untyped operands).
describe("#8378 — a nested bitwise operator over untyped operands", () => {
  accepted([
    [
      "computes on BigInts and on Numbers",
      "function f(a, b, c) { return (a & b) | c; }\nfunction g(a, b) { return ((a & b) | (a << b)) ^ b; }\n" +
        "if (f(7n, 3n, 8n) !== 11n || g(7n, 3n) !== 56n) throw 1;\n" +
        "if (f(7, 3, 8) !== 11 || g(7, 3) !== 56) throw 1;",
      ["g(7n, 3n) !== 56n", "g(7n, 3n) !== 57n"],
    ],
    [
      "mixes with a Number as a TypeError",
      "function f(a, b) { return (a & b) | 2; }\n" + thrown("f(5n, 1n)", "TypeError") + "\nif (f(5, 1) !== 3) throw 1;",
      ["TypeError", "RangeError"],
    ],
    ["under `| 0` mixes too", thrown("(id(5n) & id(5n)) | 0", "TypeError"), ["TypeError", "RangeError"]],
    [
      "under `| 0` answers a Number for Numbers, in a program with BigInts",
      `${ID}var big = id(1n);\nif (((id(5) & id(4)) | 0) !== 4 || [10, 20, 30][(id(5) & 1) | 0] !== 20) throw 1;`,
      ["!== 20", "!== 10"],
    ],
    [
      "under `| 0` converts its operands after it read both, without a BigInt in the program",
      "var log = ''; function g(n) { log += 'g' + n; return { valueOf() { log += 'v' + n; return n; } }; }\n" +
        "if (((g(5) & g(4)) | 0) !== 4 || log !== 'g5g4v5v4') throw 1;",
      ["g5g4v5v4", "g5v5g4v4"],
    ],
  ]);
});
