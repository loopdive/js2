// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9115: arrays of numbers in the code around them: suspended functions, method calls, comparisons, global names. */
import { describe, expect, it } from "vitest";
import { checkArrays } from "./helpers/array-claims.js";
import { check, engineAnswerOf, run } from "./helpers/sealed-programs.js";

const V = `var log = []; function S(v) { log.push(typeof v + ":" + v + (v === 0 ? 1 / v : "")); }
function V(n) { this.a = new Array(n); this.a[0] = 1; }`;

const same = async (body: string): Promise<void> => {
  const source = `${V}\n${body}\nfunction test() { main(new V(2)); return log.join(" "); }`;
  expect(checkArrays(`${source}\ntest();`).makers).not.toEqual([]);
  await check(source, ["V"]);
};

describe("#9115 the code around arrays of numbers", { timeout: 240_000 }, () => {
  it("keeps instances and arrays over the suspensions of a generator and an async function", async () => {
    await same(`function* g(v, k) { var x; S(x); x = v.a[0]; yield x; var q = v.a; q[1] = k; yield q[1];
        (function () { x = k * 2; k = x; })(); yield x + k; try { x = v.a[9]; yield x; } finally { q[2] = 7; } }
      async function h(v, k) { var q = v.a, x = q[0]; await 0; q[1] = k + x; }
      function main(v) { for (var s of g(v, 4)) S(s); S(v.a[2]); var it = g(v, 1); it.next(); it.next(); it.return(); S(v.a[1]); h(v, 1); }`);
    await check(
      `function P(n) { this.x = n; } function R(p) { this.p = p; }
      function* g(v) { var q = v.p; yield 1; q.x = 3; yield v.p.x; }
      function test() { return [...g(new R(new P(1)))].join(); }`,
      ["P", "R"],
    );
  });

  it("shares captured variables with a generator, an async function and methods", () =>
    same(`function main(v) { var x, y = v.a, z;
        function* g() { S(x); x = v.a[1]; S(x); yield 1; x = 3; S(y[0]); y = [7]; yield 2; }
        var it = g(); it.next(); S(x); x = NaN; it.next(); S(x); S(y[0]); x = undefined; it.next(); S(x);
        async function h() { S(z); z = v.a[0]; await 0; z = v.a[1]; } S(z); h(); S(z);
        var o = { get p() { return z; }, set p(n) { z = n; }, m: () => z++ }; o.p = 4; o.m(); S(o.p); o.p = v.a[1]; S(o.p); S(z); }`));

  it("calls the methods of numbers", () =>
    same(`function text(q) { return q.toString(); }
      function main(v) { v.a[1] = 1.25; S(v.a[1].toFixed(1)); S(v.a[1].toString(2)); S(text(v.a[1])); S(v.a[0].toPrecision(3)); S(v.a[1].valueOf());
        try { v.a[5].toFixed(1); } catch (e) { S(e instanceof TypeError); } }`));

  it("compares elements and lengths with undefined", () =>
    same(`function id(a) { return a; }
      function main(v) { var p = [1, , 2]; S(v.a[1] === undefined); S(p[1] !== void 0); S(undefined === id(p)[0]);
        S([1, , 3][1] === undefined); S((p[1] = v.a[0]) === undefined); S(v.a.length === undefined); }`));

  it("tells a function from the number whose name it hides", async () => {
    const inner =
      "(function () { list.push(1); function n() { return new V(2).x; } out = typeof n + n(); }).call(undefined);";
    const source = `var n = 5, list = [], out; function V(x) { this.x = x; } (function () { ${inner} })();`;
    await check(`${source} function test() { return out + n + list[0]; }`, ["V"]);
  });

  it.each([
    ["an object above the global one", 'Object.prototype.missing = "x";'],
    [
      "a new prototype",
      'var above = Object.getPrototypeOf(globalThis); Object.setPrototypeOf(above === Object.prototype ? globalThis : above, { missing: "x" });',
    ],
    ["a getter", 'globalThis.__defineGetter__("missing", function () { return "x"; });'],
    ["a definition", 'Object.defineProperties(globalThis, { missing: { value: "x", configurable: true } });'],
    ["a computed key", 'var key = "miss" + "ing"; globalThis[key] = "x";'],
  ])("an undeclared name has the value that %s gives it", async (_, before) => {
    const source = `${before}\n${V}\nfunction test() { var v = new V(2); try { v.a[0] = missing; } catch (e) { S(e.name); } S(v.a[0]); return log.join(" "); }`;
    expect(checkArrays(`${source}\ntest();`).ofNumbers).toEqual([]);
    // Where the store reaches the global object, code outside the file can get V (#9045).
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });
});
