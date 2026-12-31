// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10702: a call of an unchanged Math method beside namespaces and computed stores, and one record for `undefined`. */
import { describe, expect, it } from "vitest";
import { answerAndTextOf, engineAnswerOf, run } from "./helpers/sealed-programs.js";

const TIMEOUT = { timeout: 120_000 };

async function answerWithText(source: string): Promise<string> {
  const { answer, text } = await answerAndTextOf(source, "g");
  expect(answer).toBe(engineAnswerOf(source));
  return text;
}

describe("#10702 calls of Math methods", TIMEOUT, () => {
  /** `setup` stands beside a namespace of the name `Math` and a store under a computed key. */
  const program = (setup: string): string => `
    function P(x) { this.x = x; }
    var N = { Math: {} };
    N.Math.V = function () {};
    function put(o, k, v) { o[k] = v; }
    put(N, "ab".charAt(1), 1);
    ${setup}
    function g(p) { return Math.cos(p.x); }
    function test() { var out = [g(new P(0)), g(new P(1)).toFixed(6)]; if (typeof later === "function") { later(); out.push(g(new P(0))); } return out.join(); }`;

  it("calls the method directly where no store reaches Math", async () => {
    const text = await answerWithText(program(""));
    expect(text).not.toContain("__same_read_builtin");
    expect(text).not.toContain("__member_get");
  });

  it.each([
    ["the namespace's own `cos`", "N.Math.cos = function () { return 5; };"],
    ["a computed store in Math", 'function later() { put(Math, "co" + "s", function () { return 7; }); }'],
    ["an alias", "function later() { var M = Math; M.cos = function () { return 7; }; }"],
    [
      "Object.defineProperty",
      'function later() { Object.defineProperty(Math, "cos", { value: function () { return 7; } }); }',
    ],
    ["Object.assign", "function later() { Object.assign(Math, { cos: function () { return 7; } }); }"],
    ["delete", "function later() { var k = 'cos', M = Math; var c = M.cos; delete M[k]; M.cos = c; }"],
    ["another method", "function later() { put(Math, 'sin', function () { return 7; }); }"],
    [
      "a `this` of a method",
      "Math.k = function () { this.cos = function () { return 7; }; }; function later() { Math.k(); }",
    ],
    ["another Math", "function later() { Math = { cos: function () { return 7; } }; }"],
    ["code in a text", `function later() { eval("Math.cos = function () { return 7; }"); }`],
  ])("answers as the engine beside %s", async (_, setup) => {
    await answerWithText(program(setup));
  });

  it("searches where another realm deletes the method", async () => {
    const source = program(
      'var $262 = { createRealm: function () { return { global: __js2wasm_create_realm() }; } }; var other = $262.createRealm().global; function later() { other.Reflect.deleteProperty(Math, "cos"); }',
    ).replace("out.push(g(new P(0)));", "try { g(new P(0)); } catch (e) { out.push(e.name); }");
    expect((await run(source)).answer).toBe("1,0.540302,TypeError");
  });
});

describe("#10702 `undefined` out of numbers", TIMEOUT, () => {
  const program = (body: string): string => `
    function P(x) { this.x = x; }
    function say(v) { return [v === undefined, v == null, v === null, typeof v, String(v), v ? 1 : 0, v === v].join("/"); }
    function g(v) { return v; }
    function test() { var out = [new P(1).x]; ${body} return out.join(); }`;

  it.each([
    ["an element that is missing", "var a = [1.5, 2.5]; for (var i = 0; i < 4; i++) out.push(say(g(a[i])));"],
    ["a hole", "var a = [1.5, , 2.5]; for (var i = 0; i < 4; i++) out.push(say(g(a[i])));"],
    ["an element that is set to undefined", "var a = [1.5, 2.5]; a[1] = undefined; out.push(say(g(a[1])), a.join());"],
    ["a field", "var p = new P(1.5); out.push(say(g(p.x))); p.x = undefined; out.push(say(g(p.x)));"],
    ["NaN and zeros", "out.push(say(g(0 / 0)), say(g(-0)), 1 / g(-0), say(g(1e300)), say(null));"],
    ["the end of a typed array", "var f = new Float64Array(2); for (var i = 0; i < 3; i++) out.push(say(g(f[i])));"],
    [
      "one value in a collection",
      "var a = [1.5]; var m = new Map(); m.set(g(a[3]), 4); out.push(m.get(undefined), new Set([a[3], undefined, a[7]]).size);",
    ],
    [
      "an argument with a default",
      "var a = [1.5]; var d = function (v = 9) { return v; }; out.push(d(a[0]), d(a[4]));",
    ],
    [
      "bytes that spell the marker of a missing number",
      `var u = new Uint32Array([0xdeadc0de, 0x7ff00000]), f = new Float64Array(u.buffer), w = new DataView(u.buffer);
       out.push(say(g(f[0])), say(g(w.getFloat64(0, true))), [f[0]].indexOf(undefined), new Map([[g(f[0]), 1]]).has(NaN), JSON.stringify({ k: g(f[0]) }));`,
    ],
    ["JSON", "var a = [1.5]; out.push(JSON.stringify([a[0], a[2]]), JSON.stringify({ k: a[2], l: a[0] }));"],
  ])("answers as the engine for %s", async (_, body) => {
    await answerWithText(program(body));
  });
});
