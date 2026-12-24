// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9083: a prototype that start-up code sets for certain is known, in a helper too, and so are the methods that instances
 * find on it. A method, a prototype or an instance that can be another one keeps its generic call.
 */
import { describe, expect, it } from "vitest";
import { prototypeProgram } from "./helpers/prototype-programs.js";
import { checkStructs } from "./helpers/sealed-claims.js";
import { engineAnswerOf, run } from "./helpers/sealed-programs.js";

const CLASSES = `
function A(v) { this.v = v; }
A.prototype.get = function () { return this.v; };
A.prototype.name = function () { return "A" + this.v; };
function B(v) { A.call(this, v); this.w = v + 1; }
`;
/** Sets the methods of B and calls them on both; `test()` gives what they return. */
const USE = `
B.prototype.name = function () { return "B" + this.w; };
export function test() {
  var a = new A(1), b = new B(2);
  return [a.get(), a.name(), b.get(), b.name(), b instanceof A].join();
}`;
const ALL = ["a.get", "a.name", "b.get", "b.name"];
const INHERIT = `function inherit(child, parent) {
  function F() {} F.prototype = parent.prototype; child.prototype = new F(); child.parent = parent; }`;

/** What sets the prototype of B, and the calls that are direct then. */
const FORMS: Record<string, [setup: string, direct: readonly string[]]> = {
  "a helper of two arguments": [`${INHERIT} inherit(B, A);`, ALL],
  "a method of every object": [
    `Object.prototype.inherits = function (p) { function F() {} F.prototype = p.prototype; this.prototype = new F(); };
    B.inherits(A);`,
    ALL,
  ],
  "a helper that gives the prototype": [
    `function make(p) { var F = function () {}; F.prototype = p; var made = new F(); return made; } B.prototype = make(A.prototype);`,
    ALL,
  ],
  "a helper called through call": [`${INHERIT} inherit.call(null, B, A);`, ALL],
  "Object.create": ["B.prototype = Object.create(A.prototype);", ALL],
  "Object.create in a helper": [
    `function inherit(c, p) { c.parent = p; c.prototype = Object.create(p.prototype, { constructor: { value: c } }); } inherit(B, A);`,
    ALL,
  ],
  "new of the parent": ["B.prototype = new A(9);", ALL],
  "new of the parent for two children": [
    "function C(v) { this.v = v; } C.prototype = new A(8); B.prototype = new A(9); C.prototype.name = B;",
    ALL,
  ],
  "a literal of a constructor that a helper makes": [
    `function create() { return function () { this.start.apply(this, arguments); }; }
    var C = create(), D = create(); C.prototype = { start: function (v) { this.v = v; }, get: function () { return "C"; } };
    D.prototype = { start: function (v) { this.v = new C(v).get() + v; }, get: function () { return this.v; } };
    B.prototype = new A(new D(3).get());`,
    ALL,
  ],
  "a literal": ["B.prototype = { get: function () { return -this.v; } };", ALL],
  "an object that a helper extends": [
    `function extend(to, from) { for (var k in from) to[k] = from[k]; return to; }
    B.prototype = extend(new A(0), { other: function () { return 0; } });`,
    // The keys of a copy are not spelled where they are stored, so \`name\` can come from it too.
    ALL,
  ],
};

/** Programs in which something can be another one, and what is direct all the same. */
const CHANGES: Record<string, [setup: string, direct: readonly string[], after?: string]> = {
  "a method stored by a function later": [
    `${INHERIT} inherit(B, A);`,
    ["a.name", "b.name"],
    "var early = new B(5).get(); (function () { return change(); })(); function change() { A.prototype.get = function () { return 'new'; }; }",
  ],
  "a method stored conditionally": [
    `${INHERIT} inherit(B, A); if (new A(1).v > 0) B.prototype.get = function () { return "b"; };`,
    ["a.get", "a.name", "b.name"],
  ],
  "a prototype set conditionally": [`${INHERIT} if (A.length === 1) inherit(B, A);`, ["a.get", "a.name"]],
  "a prototype set in a callback": [`${INHERIT} [B].forEach(function (c) { inherit(c, A); });`, ["a.get", "a.name"]],
  "a method stored through an alias": [
    `${INHERIT} inherit(B, A); var p = A.prototype;`,
    ["a.name", "b.name"],
    "function swap() { p.get = function () { return 'alias'; }; } new B(1).get(); swap();",
  ],
  "a computed key": [
    `${INHERIT} inherit(B, A); var k = "g" + "et";`,
    [],
    "new B(1).get(); A.prototype[k] = function () { return 'key'; };",
  ],
  "a getter": [
    `${INHERIT} inherit(B, A); Object.defineProperty(B.prototype, "get", { get: function () { return function () { return "got"; }; } });`,
    ["a.get", "a.name"],
  ],
  "a second call of the helper": [
    `${INHERIT} function C() {} C.prototype.get = function () { return "C"; }; inherit(B, A); var b0 = new B(1); inherit(B, C);`,
    ["a.get", "a.name"],
    "b0.get();",
  ],
  "a prototype that the helper makes one more of at the same place": [
    `var first = null; function inherit(c, p) { function F() {} F.prototype = p.prototype; function heir() { return new F(); }
      first = heir(); c.prototype = heir(); } inherit(B, A); first.get = function () { return "the first"; };`,
    ["a.get", "a.name"],
  ],
  "a method stored before the helper runs": [
    `${INHERIT} B.prototype.get = function () { return "lost"; }; inherit(B, A);`,
    ALL,
  ],
  "an instance made before the helper runs": [
    `${INHERIT} var b0 = new B(1); inherit(B, A);`,
    ["a.get", "a.name"],
    "b0.v;",
  ],
  "a helper that can return first": [
    `function inherit(c, p) { if (c.length > 5) return; c.prototype = Object.create(p.prototype); } inherit(B, A);`,
    ["a.get", "a.name"],
  ],
  "a helper that runs in a loop": [
    `${INHERIT} var i = 0; while (i < 2) { inherit(B, A); i = i + 1; }`,
    ["a.get", "a.name"],
  ],
  "a call of one of two helpers": [
    `${INHERIT} function other(c, p) { c.prototype = p.prototype; } (A.length > 1 ? other : inherit)(B, A);`,
    ["a.get"],
  ],
  "a call of a helper or of another function": [
    `${INHERIT} function other() {} (A.length > 1 ? inherit : other)(B, A); B.prototype.get = function () { return "own"; };`,
    ["a.get", "a.name"],
  ],
  "a prototype that a function makes again": [
    `function renew() { B.prototype = new A(0); } function again() { renew(); } again();`,
    ["a.get", "a.name"],
    "new B(1).get(); again();",
  ],
  "a helper that throws": [
    `function inherit(c, p) { c.none.none = 1; c.prototype = Object.create(p.prototype); } try { inherit(B, A); } catch (e) {} B.prototype.get = function () { return "own"; };`,
    ["a.get", "a.name"],
  ],
  "two helpers in one statement": [
    `${INHERIT} function C() {} C.prototype.get = function () { return "C"; }; inherit(B, C), inherit(B, A);`,
    ["a.get", "a.name"],
  ],
  "a helper that is given its result": [
    `function set(c, p) { c.prototype = Object.create(p); return { get: function () { return "last"; } }; } B.prototype = set(B, A.prototype);`,
    // The function is made in a helper, so it has no typed body.
    ["a.get", "a.name", "b.name"],
  ],
  "Object.create called as a callback": [
    `var made = [A.prototype, {}].map(Object.create); B.prototype = made[0]; made[1].get = function () { return "one of two"; };`,
    ["a.get", "a.name"],
  ],
  "Object.setPrototypeOf": [
    `${INHERIT} inherit(B, A); Object.setPrototypeOf(B.prototype, { get: function () { return "set"; } });`,
    ["a.get", "a.name"],
  ],
  "a function that is called where it stands": [
    `(function (c) { c.prototype = Object.create(A.prototype); })(B);`,
    ["a.get", "a.name"],
  ],
  "a deleted method": [
    `${INHERIT} inherit(B, A); B.prototype.get = function () { return "own"; }; delete B.prototype.get;`,
    ["a.get", "a.name"],
  ],
  "a method stored where it is missing": [
    `${INHERIT} inherit(B, A); if (!B.prototype.get) B.prototype.get = function () { return "never"; };`,
    ALL,
  ],
  "a prototype set where it is missing": [
    `if (!B.prototype) B.prototype = Object.create(A.prototype); B.prototype.get = function () { return "own"; };`,
    ALL,
  ],
  "a frozen prototype": [
    `${INHERIT} inherit(B, A);`,
    ["a.get", "a.name"],
    `Object.freeze(B.prototype); try { B.prototype.get = function () { return "refused"; }; } catch (e) {}`,
  ],
};

const programOf = (setup: string, after = ""): string =>
  `${CLASSES}${setup}${USE.replace("export function", `${after}\nexport function`)}`;

async function check(source: string, direct?: readonly string[]) {
  const checked = checkStructs(source, "test();");
  expect(checked.wrong).toEqual([]);
  expect(checked.thrown).toBeUndefined();
  if (direct) expect(checked.direct.filter((call) => /^[ab]\./.test(call))).toEqual(direct);
  const script = source.replace("export function", "function");
  expect((await run(script)).answer).toBe(engineAnswerOf(script));
}

describe("#9083 prototypes that start-up code sets", { timeout: 120_000 }, () => {
  it.each(Object.entries(FORMS))("are known: %s", (_, [setup, direct]) => check(programOf(setup), direct));

  it.each(Object.entries(CHANGES))("are not taken for granted: %s", (_, [setup, direct, after]) =>
    check(programOf(setup, after), direct),
  );

  it("throws where some receivers lack the method, after the arguments", () =>
    check(
      `${CLASSES}${INHERIT} inherit(B, A); B.prototype.only = function (v) { return this.w + v; };
      var log = "";
      export function test() { var all = [new A(1), new B(2)], n = 0;
        for (var i = 1; i >= 0; i--) try { log += all[i].only(n++) + " "; } catch (e) { log += e instanceof TypeError; }
        return log + n; }`,
    ));

  it("knows what a constructor runs on a prototype that only later gets a method of that name", () =>
    check(`function P(v) { this.v = v; } var last = new P(1);
      function extend(to, from) { for (var k in from) to[k] = from[k]; return to; }
      function Base() {} Base.prototype = extend(new Base(), { init: function () { last = new P("text"); } });
      function Middle() { this.init(); } function inherit() { Middle.prototype = new Base(); } inherit();
      function Top() {} Top.prototype = new Middle(); Top.prototype.init = function () {};
      export function test() { return last.v + 1; }`));

  it("holds in random programs", () => {
    let kept = 0;
    for (let seed = 0; seed < 60; seed++) {
      const checked = checkStructs(prototypeProgram(seed), "test();");
      expect(checked.wrong, `seed ${seed}`).toEqual([]);
      kept += checked.keptKeys;
    }
    expect(kept).toBeGreaterThan(40);
  });
});
