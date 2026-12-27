// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9115: programs whose arrays of numbers are Wasm arrays of f64 answer as they do in the JS engine. */
import { describe, expect, it } from "vitest";
import { checkArrays } from "./helpers/array-claims.js";
import { check } from "./helpers/sealed-programs.js";

/** Describes each value with its type, and what is thrown. */
const LOG = `
var log = [];
function t(f) {
  var r;
  try { r = f(); } catch (e) { r = e instanceof TypeError ? "TypeError" : e instanceof RangeError ? "RangeError" : "other"; }
  log.push(typeof r + ":" + r + (r === 0 ? 1 / r : ""));
}
function V(n) { this.a = new Array(n); this.b = [1, , -0, 2.5]; this.c = null; this.t = undefined; }
V.prototype.get = function (i) { return this.a[i]; };
V.prototype.put = function (i, v) { return this.a[i] = v; };
V.prototype.make = function (n) { this.a = new Array(n); return this.a.length; };
`;
const calls = (...expressions: string[]): string =>
  `${LOG} function test() { var v = new V(3); ${expressions
    .map((each) => `t(function () { ${/^return|;/.test(each) ? each : `return ${each};`} });`)
    .join("\n")} return log.join(" "); }`;

const same = async (source: string, sealed: string[] = ["V"]): Promise<void> => {
  expect(checkArrays(`${source}\ntest();`).makers).not.toEqual([]);
  await check(source, sealed);
};

describe("#9115 arrays of numbers as Wasm arrays", { timeout: 240_000 }, () => {
  it("reads holes and indices past the end as undefined", () =>
    same(calls("v.get(0)", "v.get(3)", "v.get(1e9)", "v.b[1]", "v.b[2]", "v.b[3]", "v.b.length", "v.a.length")));

  it("keeps values under keys that are no index", () =>
    same(
      calls(
        ...["v.get(-1)", "v.put(-1, 4)", "v.get(-1)", "v.a.length", "v.put(2.5, 4.5)", "v.get(2.5)", "v.get(2)"],
        ...["v.put(NaN, 1)", "v.get(NaN)", "v.get(0 / 0)", "v.put(Infinity, 3)", "v.get(Infinity)", "v.get(-Infinity)"],
        ...[
          "v.get(undefined)",
          "v.put(undefined, 5)",
          "v.get(undefined)",
          "v.get(NaN)",
          "v.put(NaN, 6)",
          "v.get(undefined)",
        ],
        ...["v.put(-0, 8)", "v.get(0)", "v.get(-0)"],
      ),
    ));

  it("keeps values far beyond the end, and the length they give", () =>
    same(
      calls(
        ...["v.put(8388607, 1)", "v.a.length", "v.get(8388606)", "v.put(8388608, 2)", "v.a.length", "v.get(8388608)"],
        ...["v.put(3000000000, 6)", "v.get(3000000000)", "v.a.length", "v.put(4294967295, 6)", "v.a.length"],
        ...["v.get(4294967295)", "v.get(4294967294)", "v.put(1, 7)", "v.a.length", "v.get(1)"],
      ),
    ));

  it("makes arrays of every length and throws for one that is none", () =>
    same(
      calls(
        ...["v.make(0)", "v.put(0, 1) + v.a.length", "v.make(-0)", "v.make(-1)", "v.make(1.5)", "v.make(NaN)"],
        ...["v.make(4294967296)", "v.make(4294967295)", "v.put(1, 2) + v.a[1] + v.a.length", "v.make(8388608)"],
        ...["v.put(8388607, 3) + v.a.length", "v.make(8388609)", "v.get(8388608)", "v.put(8388609, 3) + v.a.length"],
      ),
    ));

  it("keeps an array one object under all its names", () =>
    same(
      calls(
        "var x = v.b, y = x; y[1] = 5; v.a = x; x[6] = 7; return v.a.length + ',' + v.a[5] + ',' + v.a[6] + ',' + v.b[1];",
        ...[
          "v.a === v.b",
          "v.a == v.b",
          "v.a === v.c",
          "typeof v.b",
          "v.b ? 1 : 2",
          "!v.b",
          "(v.c || 3) === 3",
          "v.c = v.a; return v.c === v.b;",
        ],
        "v.c[-1] = 9; return v.a[-1];",
      ),
    ));

  it("throws for null and undefined", () =>
    same(
      calls(
        ...["v.c[0]", "v.c[0] = 1; return 1;", "v.c.length", "v.c[-1]", "v.c[0]++", "v.c[0] += 1"],
        "var order = ''; try { v.c[order += 'k', 0] = (order += 'v', 1); } catch (e) { order += e instanceof TypeError; } return order;",
        "v.c = [1]; return v.c[0];",
      ),
    ));

  it("tells undefined, NaN and minus zero apart", () =>
    same(
      calls(
        ...[
          "v.c = [NaN, -0]; return v.c[0];",
          "v.c[0] === undefined",
          "v.c[7] === undefined",
          "v.c[1]",
          "Object.is(v.c[1], -0)",
        ],
        ...[
          "v.c[7] + 1",
          "v.c[7] + 'x'",
          "'x' + v.c[7]",
          "v.c[7] == null",
          "null == v.c[0]",
          "typeof v.c[7]",
          "typeof v.c[0]",
        ],
        ...[
          "!v.c[7]",
          "v.c[7] ? 1 : 2",
          "v.c[7] || 7",
          "v.c[7] ?? 8",
          "v.c[0] ?? 8",
          "v.c[7] && 1",
          "v.c[7] | 0",
          "v.c[7] < 1",
        ],
        ...[
          "v.c[7] < '1'",
          "-v.c[7]",
          "+v.c[7]",
          "~v.c[7]",
          "v.c[7] === v.c[8]",
          "v.c[0] === v.c[0]",
          "v.c[7] == v.c[0]",
        ],
        ...["v.c[3] = v.c[7]; return v.c[3];", "v.c[3] = +v.c[7]; return v.c[3];", "v.c[3] = -v.c[7]; return v.c[3];"],
        ...[
          "v.c[3] = v.c[7] * 1; return v.c[3];",
          "v.c[3] = undefined; return v.c[3];",
          "String(v.c[7])",
          "[v.c[7], v.c[0]].join()",
        ],
        ...[
          "v.t",
          "v.t === undefined",
          "v.t = 3; return v.t + 1;",
          "v.t = v.c[7]; return v.t;",
          "v.t = NaN; return v.t === undefined;",
        ],
      ),
    ));

  it("updates elements", () =>
    same(
      calls(
        ...["v.b[1]++", "v.b[1]", "v.b[3]++ + ++v.b[3]", "v.b[3] += 2", "v.b[9] += 2", "v.b[3] -= 1", "v.b[3] <<= 2"],
        ...["v.b[12] ||= 3", "v.b[12] &&= 4", "v.b[13] ??= 5", "v.b[13] ??= 6", "v.b[-2]--", "v.b[-2]", "v.b.length"],
        "var i = 0; v.b[i++] = v.b[i++] = i; return i + ',' + v.b[0] + ',' + v.b[1];",
        "var i = 0; v.b[i++] += i; return i + ',' + v.b[0];",
      ),
    ));

  it("takes a NaN with any payload for a number", () =>
    same(
      calls(
        ...["0x7ff00000]).buffer)[0]; v.b[0] = +n", "0xfff00000]).buffer)[0]; v.b[0] = -+n"].map(
          (rest) => `var n = new Float64Array(new Uint32Array([0xdeadc01e, ${rest}; return v.b[0] === undefined;`,
        ),
        "v.b[0] === undefined",
        "typeof v.b[0]",
      ),
    ));

  it("carries arrays and numbers through captured variables, parameters and results", () =>
    same(
      `function Box(n) {
        var data, spare, size, unset, last = -1;
        function fill(x, v) { for (var i = 0; i < size; i++) x[i] = v * i; }
        function sum(x, from) { var s = 0; for (var i = from; i < size; i++) s += x[i]; for (var i = 0; i < 2; i++) s += x[i]; return s; }
        function swap(x, y) { var temp = x; x = y; y = temp; var first = x[0], temp = y; x[0] = y[0]; temp[0] = first; return x; }
        function reset() { size = n; data = new Array(size); spare = [3]; fill(data, 1.5); fill(spare, 2); }
        this.sum = function () { last = sum(data, 1); return last; };
        this.last = function () { return last; };
        this.unset = function () { return unset; };
        this.set = function (v) { unset = v; return unset; };
        this.swap = function () { return swap(data, spare)[0] + "," + data[0] + "," + (swap(data, spare) === spare); };
        this.before = function () { return data; };
        this.none = this.before() === undefined && size === undefined;
        reset();
      }
      function test() { var b = new Box(9); spareless = b.sum();
        return [spareless, b.last(), b.unset(), b.set(3), b.unset() + 1, b.set(NaN), b.set(undefined), b.swap(), b.sum(), b.none, b.before()[20]].join("|"); }
      var spareless;`,
      ["Box"],
    ));

  it("takes undefined for an element where `Array` gets one", () =>
    same(
      `function V(n) { this.a = new Array(n); this.b = Array(n); this.a[2] = 1; this.b[0] = 2; }
      function make(n) { var v = new V(n); return [v.a.length, v.b.length, v.a[0], v.b[0], v.a[2], v.b[1]].join(); }
      function test() { var r = make(undefined) + "|" + make(5) + "|" + make(0);
        try { make(NaN); } catch (e) { r += e.name; } return r; }`,
    ));

  it("keeps the typed variables of a loop's head in the cells of its iterations", () =>
    same(
      `function V() { this.b = [1, 2, 3, 4]; }
      function numbers(v) { var r = [];
        for (let i = v.b[0]; i < 3; i += 0.5) { r.push(function () { return i; }); (function () { i += 0.25; })(); }
        return r.map(function (f) { return f(); }).join(); }
      function arrays(v) { var out = "";
        for (let a = v.b, i = 0; i < 2; i++) { (function () { a[i] = a[i] + 10; a = v.b; })(); out += a[i] + ","; }
        return out; }
      function keys(v) { var out = "", q = v.b[0]; for (q in { z: 1 }) (function () { out += q; q += ""; })(); return out + typeof q; }
      function test() { var v = new V(); return [numbers(v), arrays(v), keys(v)].join("|"); }`,
    ));

  it("leaves arrays alone that are more than numbers", async () => {
    const source = `function V(a) { this.a = a; } V.prototype.at = function (i) { return this.a[i]; };
      function test() { var v = new V([1, "x"]), w = new V([1, 2]); w.a.push(3); return v.at(1) + "," + w.at(2) + "," + v.at(5); }`;
    expect(checkArrays(`${source}\ntest();`).makers).toEqual([]);
    await check(source, ["V"]);
  });
});
