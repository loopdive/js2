// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9313: accesses with every kind of key, and ToInt32 of every kind of number, answer as in the JS engine. */
import { describe, expect, it } from "vitest";
import { checkArrays } from "./helpers/array-claims.js";
import { check } from "./helpers/sealed-programs.js";

const PROGRAM = `
var log = [];
function show(x) { return x === 0 && 1 / x < 0 ? "-0" : String(x); }
function V(n) { this.a = new Array(n); this.sum = 0; }
V.prototype.fill = function () { for (var i = 0; i < this.a.length; i++) this.a[i] = i + 0.5; };
V.prototype.up = function (i, n) { var s = ""; while (n-- > 0) { s += show(this.a[i]) + ","; i++; } return s + show(i); };
V.prototype.down = function (i, n) { var s = ""; while (n-- > 0) { s += show(this.a[i]) + ","; --i; } return s + show(i); };
V.prototype.stride = function (i, n) { var s = ""; while (n-- > 0) { s += show(this.a[i + 1]) + "," + show(this.a[i - 1]) + ","; i += 3; i -= 1; } return s + show(i); };
V.prototype.far = function (i, n) { var s = ""; while (n-- > 0) { s += show(this.a[i]) + ","; i += 1024; } return s + show(i); };
V.prototype.half = function (i, n) { var s = ""; while (n-- > 0) { s += show(this.a[i]) + ","; i += 0.5; } return s + show(i); };
V.prototype.put = function (i, n) { while (n-- > 0) { this.a[i++] = n; this.a[i] += 0.25; } var s = this.a.length + ":"; for (var k = 0; k < 9; k++) s += show(this.a[k]) + ","; return s; };
V.prototype.jump = function (i, n) { var s = ""; while (n-- > 0) { s += show(this.a[i]) + ","; if (n % 3 === 0) i = this.a[n] * 2; else i++; } return s + show(i); };
`;
const STARTS = ["0", "2", "-2", "-0", "0.5", "-1.5", "NaN", "Infinity", "-Infinity", "undefined", "5", "9", "1e9"];
/** Ends of int32 and of what f64 holds exactly: a loop goes over them, or comes to an index from them modulo 2^32. */
const FAR = ["2147483646", "-2147483650", "4294967294", "-4294967298", "9007199254740990", "4503599627370494", "1e300"];

const program = (methods: string[], starts: string[]): string => {
  const calls = methods.flatMap((method) =>
    starts.map((start) => `v = new V(6); v.fill(); log.push(v.${method}(${start}, 5));`),
  );
  return `${PROGRAM} function test() { var v; ${calls.join("\n")} return log.join(" "); }`;
};
const same = async (source: string): Promise<void> => {
  expect(checkArrays(`${source}\ntest();`).makers).not.toEqual([]);
  await check(source, ["V"]);
};

describe("#9313 keys that a loop moves", { timeout: 240_000 }, () => {
  it.each(["up", "down", "stride", "far", "half", "jump"])("reads in %s from every start", (method) =>
    same(program([method], [...STARTS, ...FAR])),
  );
  it("writes, and lets the array grow, from every start", () =>
    same(program(["put"], [...STARTS.filter((start) => start !== "1e9"), "-3", "-4.5"])));
});

describe("#9313 ToInt32", { timeout: 240_000 }, () => {
  it("answers for numbers of every size", () => {
    const powers = [30, 31, 32, 33, 50, 51, 52, 53, 62, 63, 64, 83, 84, 100, 1023].map((power) => 2 ** power);
    const near = powers.flatMap((power) => [power - 1, power - 0.5, power, power + 0.5, power + 1, power * 1.5 + 1]);
    const numbers = [0, 0.5, 1, 1.9999999999999998, 5e-324, ...near].flatMap((each) => [each, -each]);
    const list = [
      ...numbers.map((each) => (Object.is(each, -0) ? "-0" : String(each))),
      "NaN",
      "Infinity",
      "-Infinity",
    ];
    return check(
      `function V() { this.x = 0; }
      V.prototype.set = function (x) { this.x = x; };
      V.prototype.word = function () { return (this.x | 0) + "," + (this.x >>> 0) + "," + (~this.x) + "," + (this.x << 3) + "," + (this.x >> 14) + "," + (this.x & 16383); };
      function test() { var v = new V(), s = ""; ${list.map((each) => `v.set(${each}); s += v.word() + " ";`).join("\n")} return s; }`,
      ["V"],
    );
  });

  it("keeps the sign of a zero that a product gives, wherever something asks for it", () =>
    check(
      `function V() { this.x = 0; }
      function show(x) { return x === 0 && 1 / x < 0 ? "-0" : String(x); }
      V.prototype.parts = function (x, y) {
        var xl = x & 0x3fff, xh = x >> 14, yl = y & 0x3fff, yh = y >> 14;
        var m = xh * yl + yh * xl, p = xh * yl, q = -(yh * xl), d = xh * yl - yl;
        return [m & 0x3fff, m >> 14, m >>> 3, show(p), p | 0, show(q), q ^ 1, d << 14, show(d), show(m), 1 / p].join();
      };
      function test() {
        var v = new V(), s = "", list = [0, -1, 1, 16383, 16384, -16384, 123456789, -123456789, 2147483647, -2147483648, 0.5, -0.5];
        for (var i = 0; i < list.length; i++) for (var j = 0; j < list.length; j++) s += v.parts(list[i], list[j]) + " ";
        return s;
      }`,
      ["V"],
    ));
});
