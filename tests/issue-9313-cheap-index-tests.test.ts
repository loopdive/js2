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

it("finds the index that a start which is none comes to by steps", { timeout: 240_000 }, () =>
  same(`function V(n) { this.a = new Array(n); for (var i = 0; i < n; i++) this.a[i] = i + 1; }
    V.prototype.move = function (i, n) { var a = this.a, s = 0; while (--n >= 0) { if (a[i] !== undefined) s += a[i] * 10 + 1; i += 1024; } return s; };
    V.prototype.back = function (i, n) { var a = this.a, s = 0; while (--n >= 0) { if (a[i] !== undefined) s += a[i] * 10 + 1; i -= 1024; } return s; };
    V.prototype.set = function (i) { var a = this.a; while (i >= 0) { if (i < 4096) a[i] = 7; i -= 1024; } return a[0] + "," + a[1] + "," + a[1024]; };
    V.prototype.near = function (i) { var a = this.a, s = ""; for (var n = 0; n < 4; n++) { s += a[i] + "," + a[i + 1] + "," + a[i - 1] + ","; i++; } return s + i; };
    function test() {
      var s = "", v = new V(3000), near = [1e-20, -1e-20, 0.9999999999999999, -0.9999999999999999, 5e-324, 0.1 + 0.2 - 0.3];
      for (var at = 0; at < near.length; at++) s += v.near(near[at]) + " ";
      s += v.back(2147483648, 2100000) + " " + v.back(2147483649, 2100000) + " " + v.move(-2147484672, 2100000);
      return s + " " + v.set(2147483648);
    }`),
);

it(
  "takes the array of the moment where the loop replaces it, or a written value lets it grow",
  { timeout: 240_000 },
  () =>
    same(`${PROGRAM}
    V.prototype.replace = function (i, n) { var s = ""; while (n-- > 0) { s += show(this.a[i]) + ","; if (n === 3) this.a = new Array(2); if (n === 2) { this.a = new Array(9); this.a[i] = 7; } i++; } return s + show(i); };
    V.prototype.grow = function (i) { if (i >= 0 && i < 50) this.a[i + 3] = 100 + i; if (i === 4) this.a = new Array(1); return i; };
    V.prototype.write = function (i, n) { while (n-- > 0) { this.a[i] = this.grow(i); i++; } var s = this.a.length + ":"; for (var k = 0; k < 12; k++) s += show(this.a[k]) + ","; return s + show(this.a[i - 1]); };
    V.prototype.swap = function (i, n) { var j = i + 1, s = ""; while (n-- > 0) { var t = n & 2 ? j : i; i = j + 1; j = t - 1; s += show(this.a[i]) + show(this.a[j]) + ","; } return s + show(i) + show(j); };
    function test() { var v; ${["replace", "write", "swap"]
      .flatMap((method) =>
        [...STARTS, ...FAR].map((start) => `v = new V(6); v.fill(); log.push(v.${method}(${start}, 7));`),
      )
      .join("\n")} return log.join(" "); }`),
);

it("keeps the index beside its number through generators, exceptions, jumps and closures", { timeout: 240_000 }, () =>
  same(`function V(n) { this.a = new Array(n); for (var i = 0; i < n; i++) this.a[i] = i + 0.5; }
    function* give(v, i, n) { while (n-- > 0) { yield v.a[i]; i++; v.a[i] += 1; } return i; }
    function caught(v, i, n) { var s = ""; for (; n > 0; n--) { try { s += v.a[i] + ","; i++; if (n % 2) throw i; s += "x"; } catch (e) { i += 1; s += v.a[i] + ";"; } finally { s += v.a[i - 1]; } } return s; }
    function jumps(v, i, n) { var s = ""; next: for (; n > 0; n--) { switch (n % 3) { case 0: i++; break; case 1: i += 2; continue next; default: i--; } s += v.a[i] + ","; } return s; }
    function shared(v, i, n) { var s = "", step = function () { i++; }; for (; n > 0; n--) { s += v.a[i] + ","; step(); i -= 0; } return s; }
    function others(v, i) { var s = ""; for (var x of [1, 2, 3]) { s += v.a[i] + x; i++; } for (var k in { a: 1, b: 2 }) { s += v.a[i] + k; i--; } do { s += v.a[i--]; } while (i > -3); return s; }
    function test() {
      var s = "", v, starts = [0, 1, -2, 0.5, 9, 4294967295];
      for (var at = 0; at < starts.length; at++) {
        var i = starts[at], x;
        v = new V(6);
        for (var it = give(v, i, 4); !(x = it.next()).done; ) s += x.value + ",";
        s += x.value + "|" + caught(v, i, 5) + "|" + jumps(v, i, 9) + "|" + shared(v, i, 5) + "|" + others(v, i > 9 ? 9 : i) + " ";
      }
      return s;
    }`),
);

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
