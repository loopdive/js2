// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9674: built-ins that run no accessors of their arguments, constructors that return arrays, and code that never runs. */
import { describe, expect, it } from "vitest";
import { engineAnswerOf, hadArrays, run } from "./helpers/sealed-programs.js";
import { checkClaims } from "./helpers/type-claims.js";

const TIMEOUT = { timeout: 120_000 };
const POINT = `function P(x) { this.x = x; } P.prototype.plus = function (o) { return new P(this.x + o.x); };`;
const VECTOR = `function V(n) { if (n === undefined) n = 0; for (var made = Array(n || 0), i = 0; i < n; ++i) made[i] = 0; return made; }`;

const agrees = async (source: string): Promise<void> => {
  expect((await run(source)).answer).toBe(engineAnswerOf(source));
  expect((await checkClaims(`${source} test();`)).wrong).toEqual([]);
};

describe("#9674 accessors that no built-in runs", TIMEOUT, () => {
  const KEY = `Object.defineProperty(K.prototype, "key", { set: function (k) { this.k = k; seen.push(typeof k); }, get: function () { return this.k; } });`;
  const program = (use: string): string =>
    `${POINT} var seen = [], a = [1, 2, 3]; function K() { this.k = 1; } ${KEY} function test() { var k = new K(); k.key = 2; ${use} return a[k.key] + new P(1).plus(new P(2)).x + seen.join(); }`;

  it.each([
    ["apply", `(function (n) { this.k += n; }).apply(k, [-1]);`],
    ["call", `(function (n) { this.k += n; }).call(k, -1);`],
    ["push", `var all = []; all.push(k); all[0].key = 0;`],
    ["defineProperty", `Object.defineProperty(k, "other", { value: 1 });`],
  ])("proves the array beside %s", async (_, use) => {
    await agrees(program(use));
    expect(hadArrays()).toBe(true);
  });

  it.each([
    ["Object.assign, which sets", `Object.assign(k, { key: "1" });`],
    ["push on an object like an array", `k.length = "0"; Array.prototype.push.call(k, 1);`],
    ["Reflect.set", `Reflect.set(k, "key", "1");`],
  ])("keeps the values of %s", (_, use) => agrees(program(use)));

  it("runs the getters of a descriptor and of a list of arguments", async () => {
    await agrees(
      `${POINT} var out = []; var d = Object.defineProperty({}, "value", { get: function () { out.push("value"); return 4; } });
      var list = { length: 1, get 0() { out.push("list"); return 5; } };
      function test() { var o = Object.defineProperty({}, "x", d); (function (n) { out.push(n); }).apply(null, list); return o.x + out.join() + new P(1).x; }`,
    );
  });
});

describe("#9674 arrays from a constructor of the program", TIMEOUT, () => {
  it("proves what `new` gives where the constructor returns an array", async () => {
    await agrees(
      `${POINT} ${VECTOR} function test() { var a = new V(3), b = new V; a[1] = 5; b[0] = 1; return a[1] + a.length + b.length + a[7] + new P(1).x; }`,
    );
    expect(hadArrays()).toBe(true);
  });

  it.each([
    ["sometimes returns none", `function V(n) { if (n) return [n]; }`, `new V(0) instanceof V`],
    ["returns a number", `function V(n) { return n; }`, `new V(2) instanceof V`],
    ["keeps `this`", `var last; function V(n) { last = this; return [n]; }`, `new V(2)[0] + (last instanceof V)`],
    [
      "keeps `this` in an arrow",
      `var last; function V(n) { last = () => this; return [n]; }`,
      `new V(2)[0] + (last() instanceof V)`,
    ],
    [
      "keeps `this` in the key of a getter",
      `var last; function V(n) { ({ get [(last = this)]() { return 1; } }); return [n]; } V.prototype.w = 7;`,
      `new V(2)[0] + last.w`,
    ],
    [
      "keeps `this` in the key of a class member",
      `var last; function keep(t) { t.y = 5; last = t; } function V(n) { class C { [keep(this)]() {} } return [n]; }`,
      `new V(2)[0] + last.y`,
    ],
    [
      "never comes to its end",
      `function V(n) { throw n; }`,
      `(function () { try { return new V(2); } catch (e) { return e; } })()`,
    ],
    ["calls itself", `function V(n) { return n ? new V(n - 1) : [n, 7]; }`, `new V(2)[1]`],
  ])("knows a constructor that %s", (_, made, use) =>
    agrees(`${POINT} ${made} function test() { return String(${use}) + new P(1).x; }`),
  );

  it("makes an array of several arguments", async () => {
    await agrees(
      `${POINT} function test() { var a = new Array(1, true), b = Array(1, 2, 3), c = new Array(undefined, null); a[0] = new P(4); b[3] = b.length;
        return a[0].x + a.length + String(a[1]) + b[3] + b[2] + c.length + c[1]; }`,
    );
    expect(hadArrays()).toBe(true);
  });
});

describe("#9674 code that never runs", TIMEOUT, () => {
  it.each([
    [
      "a number for an instance",
      `function f(a, b) { var t = b.none, s = t.x * 2; a = s * 3; return a; } try { f(new P(1), new P(2)); } catch (e) { out = "caught"; }`,
    ],
    [
      "a parameter that nothing gives a value",
      `function K() {} Object.defineProperty(K.prototype, "r", { set: function (y) { if (y === undefined) y = 0; this.s = y; } }); out = typeof new K().r;`,
    ],
    [
      "a call after a throw",
      `function g(y) { if (y === undefined) y = 0; return y; } function f(b) { var t = b.none.x; return g(t); } try { f(new P(1)); } catch (e) { out = "caught"; }`,
    ],
  ])("compiles %s", (_, code) =>
    agrees(`${POINT} var out = "", a = [1, 2]; ${code} function test() { return out + a[1] + new P(1).x; }`),
  );
});
