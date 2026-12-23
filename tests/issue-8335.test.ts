// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8335 — BigInt literals on the Prepared standalone path: the realm's exact BigInt of the literal's value, wherever
// a value stands (module init, a function result, a closure, an object literal). Each program runs as written and
// with one wrong answer (`acceptedOnPrepared`).
import { describe } from "vitest";
import { acceptedOnPrepared as accepted } from "./helpers/prepared-accepted-cases.js";

describe("#8335 — BigInt literals are exact values on the Prepared path", () => {
  accepted([
    ["typeof a literal", 'var a = 5n;\nif (typeof a !== "bigint") throw 1;', ['"bigint"', '"number"']],
    [
      "a literal equals the BigInt of its digits and no other",
      'if (7n !== BigInt("7") || 7n === BigInt("8")) throw 1;',
      ['7n === BigInt("8")', '7n === BigInt("7")'],
    ],
    [
      "hex, octal and binary literals and numeric separators spell their value",
      'if (String(0xffn) !== "255" || String(0o17n) !== "15" || String(0b101n) !== "5" || String(1_000n) !== "1000") throw 1;',
      ['"1000"', '"1_000"'],
    ],
    [
      "a literal beyond 64 bits keeps every digit",
      "var a = 123456789012345678901234567890n;\n" +
        'if (a.toString() !== "123456789012345678901234567890" || a === 123456789012345678901234567891n) throw 1;',
      ['"123456789012345678901234567890"', '"123456789012345677877719597056"'],
    ],
    [
      "ToBoolean of a literal's value",
      "function truthy(x) { return x ? 1 : 0; }\nif (truthy(0n) !== 0 || truthy(1n) !== 1) throw 1;",
      ["truthy(0n) !== 0", "truthy(0n) !== 1"],
    ],
    [
      "a function returning a literal",
      'function f(year) { return 31536000000000000n; }\nif (f(1) !== 31536000000000000n || typeof f(1) !== "bigint") throw 1;',
      ["f(1) !== 31536000000000000n", "f(1) !== 31536000000000001n"],
    ],
    [
      "a literal captured by a closure and one an arrow returns",
      "const held = 2n;\nfunction read() { return held; }\nvar make = () => 3n;\n" +
        "if (read() !== 2n || make() !== 3n) throw 1;",
      ["make() !== 3n", "make() !== 2n"],
    ],
    [
      "a literal as an object literal's property value and method result",
      "var o = { a: 1n, f() { return 2n; } };\nif (o.a !== 1n || o.f() !== 2n) throw 1;",
      ["o.a !== 1n", "o.a !== 2n"],
    ],
    [
      "a literal passed as an argument and stored by assignment",
      'function kind(x) { return typeof x; }\nlet v = 2n;\nv = 3n;\nif (kind(7n) !== "bigint" || v !== 3n) throw 1;',
      ["v !== 3n", "v !== 2n"],
    ],
  ]);
});
